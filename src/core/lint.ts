import { latexCommentSpans } from "./comment";
export interface LatexFinding {severity:"error"|"warning"|"info";code:string;message:string;start:number;end:number;related?:{start:number;end:number}[]}
type Marker={name:string;start:number;end:number};
const LITERALS=new Set(["verbatim","verbatim*","Verbatim","BVerbatim","LVerbatim","lstlisting","minted","comment"]);
/** Lexical diagnostics only. No execution, compilation, macro expansion or IO. */
export function lintLatex(text:string,_uri:string):LatexFinding[]{
 const findings:LatexFinding[]=[],braces:Marker[]=[],envs:Marker[]=[],math:Marker[]=[],labels=new Map<string,Marker>(),refs:Marker[]=[];
 const comments=latexCommentSpans(text);let ci=0;
 const emit=(severity:LatexFinding["severity"],code:string,message:string,start:number,end:number,related?:{start:number;end:number}[])=>{if(findings.length<500)findings.push({severity,code,message,start,end,...(related?{related}:{})});};
 function toggle(name:string,close:string,start:number,end:number){
  const prev=math.at(-1);
  if(prev?.name===name){math.pop();return;}
  if(prev){emit("error","math-delimiter","数学定界符不匹配；请核对公式边界。",start,end,[{start:prev.start,end:prev.end}]);return;}
  if(name!==close){emit("error","math-close","未找到对应的数学起始定界符。",start,end);return;}
  math.push({name,start,end});
 }
 for(let i=0;i<text.length;){
  while(ci<comments.length&&comments[ci].end<=i)ci++;
  if(ci<comments.length&&comments[ci].start===i){i=comments[ci++].end;continue;}
  const ch=text[i];
  if(ch==="\\"){
   const m=/^\\([A-Za-z@]+|[\s\S])/u.exec(text.slice(i));
   if(!m){emit("error","incomplete-command","末尾反斜杠缺少命令。",i,i+1);i++;continue;}
   const name=m[1],start=i;i+=m[0].length;
   if(name==="verb"){
    let j=i;if(text[j]==="*")j++;
    const d=text[j],end=d&&!/\s/u.test(d)?text.indexOf(d,j+1):-1;
    if(end>=0&&!/[\r\n]/u.test(text.slice(j+1,end))){i=end+1;continue;}
    emit("error","verb-delimiter","verb 字面量缺少匹配定界符。",start,i);while(i<text.length&&!/[\r\n]/u.test(text[i]))i++;continue;
   }
   if(name==="("||name==="["){
    const expected=name==="("?")":"]";if(math.length)emit("error","nested-math","数学定界符嵌套或不匹配。",start,i);else math.push({name:expected,start,end:i});continue;
   }
   if(name===")"||name==="]"){toggle(name,"",start,i);continue;}
   if(name==="begin"||name==="end"){
    const g=/^[ \t\r\n]*\{([@A-Za-z][A-Za-z0-9@*_-]*)\}/u.exec(text.slice(i));
    if(!g){emit("warning","environment-argument","环境名称不是可静态识别的字面量。",start,i);continue;}
    i+=g[0].length;const e={name:g[1],start,end:i};
    if(name==="begin"){
     if(LITERALS.has(e.name)){
      const marker="\\end{"+e.name+"}",close=text.indexOf(marker,i);
      if(close<0){emit("error","unclosed-literal","字面代码环境未闭合。",start,i);break;}
      i=close+marker.length;continue;
     }
     envs.push(e);
    }else{
     const prev=envs.at(-1);
     if(!prev||prev.name!==e.name){emit("error","environment-mismatch","环境结束名称与最近开启的环境不匹配。",start,i,prev?[{start:prev.start,end:prev.end}]:undefined);}
     else envs.pop();
    }
    continue;
   }
   if(["label","ref","eqref","pageref","autoref","cref","Cref"].includes(name)){
    const g=/^[ \t\r\n]*\{([A-Za-z0-9_.:/+\-]+)\}/u.exec(text.slice(i));
    if(g){i+=g[0].length;const marker={name:g[1],start,end:i};
     if(name==="label"){const prev=labels.get(g[1]);if(prev)emit("warning","duplicate-label","当前文件存在重复 label；请核对引用唯一性。",start,i,[{start:prev.start,end:prev.end}]);else labels.set(g[1],marker);}
     else refs.push(marker);
     continue;
    }
   }
   if(["catcode","csname","write","openout","read","input"].includes(name)&&name!=="input")emit("info","dynamic-command","动态或外部操作命令无法由静态检查验证；需在受控环境中人工核对。",start,i);
   continue;
  }
  if(ch==="$"){
   const name=text.startsWith("$$",i)?"$$":"$";toggle(name,name,i,i+name.length);i+=name.length;continue;
  }
  if(ch==="{")braces.push({name:"{",start:i,end:i+1});
  else if(ch==="}"){if(!braces.pop())emit("error","unmatched-brace","右花括号没有对应的左花括号。",i,i+1);}
  i++;
 }
 for(const b of braces)emit("error","unclosed-brace","左花括号未闭合。",b.start,b.end);
 for(const b of envs)emit("error","unclosed-environment","LaTeX 环境未闭合。",b.start,b.end);
 for(const b of math)emit("error","unclosed-math","数学定界符未闭合。",b.start,b.end);
 for(const r of refs)if(!labels.has(r.name))emit("info","reference-not-local","当前文件未找到该引用标签；它可能位于其他输入文件，需结合项目核对。",r.start,r.end);
 return findings;
}
