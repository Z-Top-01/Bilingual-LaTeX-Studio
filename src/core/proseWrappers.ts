import { getParser } from '@unified-latex/unified-latex-util-parse';
import { wrapperDiscovery } from './wrapperDiscovery';
import { analyzeMacroHazards,staticGroup,type StaticDeclaration } from './macroHazards';
import { topLevel } from './macros';

// Explicit argument semantics. Never infer that an arbitrary string in a
// macro (e.g. an author's note, path, key or PDF metadata) is public prose.
const signatures: Record<string,string> = {
  textcolor:'omm', colorbox:'omm', fcolorbox:'omomm',
  href:'omm', hl:'m', uline:'m', sout:'m', uwave:'m', mbox:'m',
  makebox:'oom', texorpdfstring:'mm'
};
const definitions=/\\(?:newcommand|renewcommand|providecommand|DeclareRobustCommand|DeclareMathOperator|DeclarePairedDelimiter|newrobustcmd|renewrobustcmd|(?:New|Renew|Provide|Declare)DocumentCommand|(?:New|Renew|Declare)CommandCopy|def|gdef|edef|xdef|let|futurelet|chardef|mathchardef|countdef|dimendef|skipdef|muskipdef|toksdef)\*?\s*(?:\{\s*)?\\([A-Za-z@]+)/gu;
const singleWrapper=/^[ \t]*\\(?:newcommand|DeclareRobustCommand)\*?[ \t]*\{\\([A-Za-z]{2,48})\}[ \t]*\[1\][ \t]*\{\\(textcolor|colorbox|textbf|textit|emph|underline|hl|uline|sout|uwave)(?:\{([A-Za-z][A-Za-z0-9!.-]{0,48})\})?\{#1\}\}[ \t]*$/gmu;
const reserved=/^(?:begin|end|if.*|else|fi|def|let|write|openin|openout|input|include|read|catcode|csname|verb|label|cite|ref|url|section|title|author|caption|footnote|thanks|todo|comment|newcommand|renewcommand|documentclass|usepackage|constructor|prototype)$/u;
const LIMIT=8192;
type Parser=ReturnType<typeof getParser>;
type Range={start:number;end:number}; // start after opening brace, end after closing brace

type IslandParam={kind:"m"|"s"|"o"|"O"|"d"|"D"|"delim";open?:string;close?:string};
type IslandRule={declarationEnd:number;params:IslandParam[];prose:Set<number>;finiteKeys?:Set<string>};
type Island={end:number;prose:Range[]};
const skipSpace=(t:string,i:number,end=t.length)=>{while(i<end&&/[ \t\r\n]/u.test(t[i]))i++;return i;};
function islandParams(d:StaticDeclaration):IslandParam[]|undefined{
 if(/DocumentCommand$/u.test(d.form)){
  const out:IslandParam[]=[],s=d.parameterSpec??"";let i=0;
  while((i=skipSpace(s,i))<s.length){
   const kind=s[i++] as IslandParam["kind"];if(!["m","s","o","O","d","D"].includes(kind)||out.length>=4)return;
   const a:IslandParam={kind};if(kind==="d"||kind==="D"){a.open=s[i++];a.close=s[i++];if(!["()","[]","<>","||"].includes(a.open+a.close))return;}
   if(kind==="O"||kind==="D"){const g=staticGroup(s,skipSpace(s,i));if(!g)return;i=g.end;}
   out.push(a);
  }return out;
 }
 if(d.form==="def"&&d.required<0){const m=/^#1([|/:;,])#2([|/:;,])$/u.exec(d.parameterSpec??"");return m?[{kind:"delim",close:m[1]},{kind:"delim",close:m[2]}]:undefined;}
 if(d.required<0||d.required>4)return;
 return [...(d.optionalDefault!==undefined?[{kind:"O" as const}]:[]),...Array.from({length:d.required},()=>({kind:"m" as const}))];
}
/** Independently recognized literal text-only template. Parameter selection
 * is derived from declarations, never from display rules or model output. */
function proseTemplate(body:string,params:IslandParam[],depth=0):Set<number>|undefined{
 if(depth>8||body.length>1024)return;
 const result=new Set<number>();let i=0;
 while(i<body.length){
  const tail=body.slice(i);
  const format=/^\\(?:textbf|textit|textup|emph|underline)\{#([1-4])\}/u.exec(tail);
  if(format){const n=Number(format[1])-1;if(n>=params.length||params[n].kind==="s")return;result.add(n);i+=format[0].length;continue;}
  const condition=/^\\(IfBooleanTF|IfValueT|IfValueTF)\{#([1-4])\}/u.exec(tail);
  if(condition){
   const n=Number(condition[2])-1,p=params[n];if(!p||(condition[1]==="IfBooleanTF"?p.kind!=="s":!["o","O","d","D"].includes(p.kind)))return;
   let at=i+condition[0].length;const a=staticGroup(body,skipSpace(body,at));if(!a)return;at=a.end;
   const left=proseTemplate(a.inner,params,depth+1);if(!left)return;
   if(condition[1]!=="IfValueT"){const b=staticGroup(body,skipSpace(body,at));if(!b)return;const right=proseTemplate(b.inner,params,depth+1);if(!right)return;left.forEach(x=>{if(right.has(x))result.add(x);});at=b.end;}else if(left.has(n))result.add(n);
   i=at;continue;
  }
  const arg=/^#([1-4])/u.exec(tail);if(arg){const n=Number(arg[1])-1;if(n>=params.length||params[n].kind==="s")return;result.add(n);i+=arg[0].length;continue;}
  const literal=/^[\p{L}\p{N}\s.,:;!?()~+\-]+/u.exec(tail);if(!literal)return;i+=literal[0].length;
 }
 return result;
}
function safeOpaqueBody(body:string):boolean{
 return /^\\(?:texttt|ref|eqref|pageref|cite)\{#[1-4]\}$/u.test(body)||
  /^[\p{L}\p{N} .,:;!?~\-]*\\(?:ref|eqref|pageref|cite)\{#[1-4]\}$/u.test(body)||
  /^\\if[A-Za-z@]+\s+[\p{L}\p{N} .,:;!?\-]+\\else\s+[\p{L}\p{N} .,:;!?\-]+\\fi$/u.test(body);
}
export class ProseWrappers {
  private readonly rules=new Map(Object.entries(signatures));
  private readonly proseIndices=new Map<string,number>();
  private readonly opaque=new Map<string,{required:number;optional:boolean}>();
  private readonly islands=new Map<string,IslandRule>();
  private readonly environments=new Set(["quote","quotation","verse"]);
  private parser?:Parser;
  // One budget per outer text scan, shared by its nested wrappers only.
  private budget=0;
  beginBlock():void {this.budget=256*1024;}
  constructor(text:string,private readonly bodyStart:number) {
    if(!text.includes('\\'))return;
    const discovery=wrapperDiscovery(text),hazards=analyzeMacroHazards(text),clean=hazards.clean;
    const disable=()=>{this.rules.clear();this.environments.clear();this.opaque.clear();};
    if(discovery.uncertain||hazards.globalUnsafe){disable();return;}
    // Generated control sequences cannot be attributed to any specific
    // name without executing TeX. Keep the optional wrapper layer opaque.
    for(const name of hazards.tainted){this.rules.delete(name);this.environments.delete(name);if(name.startsWith("end"))this.environments.delete(name.slice(3));}
    for(const m of clean.matchAll(/\\(?:(?:re)?newenvironment|(?:New|Renew|Declare|Provide)DocumentEnvironment|newtheorem)\*?\s*\{\s*([A-Za-z]+)/gu))this.environments.delete(m[1]);
    for(const m of clean.matchAll(/\\(?:AtBeginEnvironment|AtEndEnvironment|BeforeBeginEnvironment|AfterEndEnvironment)\s*\{\s*([A-Za-z]+)\s*\}/gu))this.environments.delete(m[1]);
    for(const m of clean.matchAll(/\\AddToHook(?:Next)?\s*\{\s*env\/([A-Za-z]+)\/(?:before|begin|end|after)\s*\}/gu))this.environments.delete(m[1]);
    // A literal region is only a lexical proof under its ordinary meaning.
    // Do not trust it when listing options/hooks can execute TeX or when
    // a relevant environment or delimiter is itself redefined.
    const literalNames=new Set([...discovery.literals].flatMap(n=>[n.replace(/\*$/u,''),'end'+n.replace(/\*$/u,'')]));
    if(literalNames.size&&/\\(?:lstset|lstdefinestyle|lstdefinelanguage|setminted|setmintedinline|fvset|DefineVerbatimEnvironment|RecustomVerbatimEnvironment|AtBeginEnvironment|AtEndEnvironment|BeforeBeginEnvironment|AfterEndEnvironment|AddToHook|AddToHookNext|includecomment|excludecomment)(?![A-Za-z@])/u.test(clean)){disable();return;}
    for(const m of clean.matchAll(/\\(?:(?:re)?newenvironment|(?:New|Renew|Declare|Provide)DocumentEnvironment)\*?\s*\{\s*([A-Za-z]+)\*?/gu)){
      if(literalNames.has(m[1])){disable();return;}
    }
    const counts=new Map<string,number>();
    for(const m of clean.matchAll(definitions)){
      counts.set(m[1],(counts.get(m[1])??0)+1);
      this.rules.delete(m[1]);
      this.environments.delete(m[1]);
      if(m[1].startsWith('end'))this.environments.delete(m[1].slice(3));
      if(literalNames.size&&(literalNames.has(m[1])||m[1]==='begin'||m[1]==='end')){disable();return;}
    }
    if(!bodyStart||bodyStart>256*1024||!counts.size&&!hazards.finiteTextKeys.size)return;
    const pre=clean.slice(0,bodyStart);
    const conditional=[...pre.matchAll(/\\(?:if[A-Za-z@]*|else|fi|begingroup|endgroup|bgroup|egroup|begin|verb)(?![A-Za-z@])/gu)].filter(m=>topLevel(pre,m.index!));
    if(conditional.some(m=>!/^\\if[A-Za-z]{2,}$/u.test(m[0])||! /\\newif[ \t]*$/u.test(pre.slice(0,m.index))))return;
    let inspected=0;
    for(const m of pre.matchAll(singleWrapper)){
      if(++inspected>64)break;
      const [,name,style,color]=m;
      if(counts.get(name)!==1||hazards.tainted.has(name)||reserved.test(name)||Object.hasOwn(signatures,name)||
        counts.has(style)||hazards.tainted.has(style)||
        !!color!==(style==='textcolor'||style==='colorbox')||!topLevel(pre,m.index!))continue;
      this.rules.set(name,'m');
    }
    // Bounded literal additional forms. Reuse AST+lexical verification for
    // transparent parameters; otherwise lock the complete known invocation.
    const byName=new Map<string,typeof hazards.declarations>();
    for(const d of hazards.declarations){const list=byName.get(d.name)??[];list.push(d);byName.set(d.name,list);}
    const literal=/^[\p{L}\p{N} \t.,:;()!?\-]+$/u;
    for(const [name,ds] of byName){
      if(this.rules.has(name)||reserved.test(name)||hazards.tainted.has(name)||Object.hasOwn(signatures,name)||counts.get(name)!==ds.length)continue;
      const d=ds[0],global=d.start<bodyStart&&topLevel(pre,d.start);
      if(!global||!["newcommand","renewcommand","DeclareRobustCommand"].includes(d.form))continue;
      if(ds.every(x=>x.required===0&&x.optionalDefault===undefined&&literal.test(x.body))&&(ds.length===1||ds.slice(1).every(x=>x.form==="renewcommand"&&x.start>=bodyStart&&!topLevel(clean,x.start)))){
        this.opaque.set(name,{required:0,optional:false});continue;
      }
      if(ds.length!==1||d.optionalDefault!==undefined)continue;
      if(d.required===1&&d.body.trim()==="#1"){this.rules.set(name,"m");this.proseIndices.set(name,0);continue;}
      if(d.required===2&&/^\\(?:textbf|textit|textup|emph|underline|texttt)\{#1\}[ \t]*\(\$#2\$\)$/u.test(d.body)&&
         ![...d.body.matchAll(/\\([A-Za-z@]+)/gu)].some(m=>counts.has(m[1])||hazards.tainted.has(m[1]))){
        this.rules.set(name,"mm");this.proseIndices.set(name,0);continue;
      }
      if(d.required===1&&/^\\raisebox\{[+-]?(?:\d+(?:\.\d+)?|\.\d+)(?:pt|mm|cm|in|em|ex)\}\{#1\}$/u.test(d.body)&&!counts.has("raisebox")){
        this.opaque.set(name,{required:1,optional:false});
      }
    }
    for(const [name,ds] of byName){
      if(reserved.test(name)||Object.hasOwn(signatures,name)||(hazards.finiteTextKeys.has(name)?counts.has(name):counts.get(name)!==ds.length))continue;
      const d=ds[0];if(d.start>=bodyStart||!topLevel(pre,d.start)||/^(?:edef|xdef)$/u.test(d.form))continue;
      const params=islandParams(d);if(!params)continue;
      const localLiteral=ds.every(x=>x.required===0&&x.optionalDefault===undefined&&literal.test(x.body))&&
        (ds.length===1||ds.slice(1).every(x=>x.form==="renewcommand"&&x.start>=bodyStart&&!topLevel(clean,x.start)));
      if(ds.length!==1&&!localLiteral)continue;
      const body=d.body.trim(),deps=[...body.matchAll(/\\([A-Za-z@]+)/gu)].map(m=>m[1]);
      const finite=hazards.tainted.has(name)&&(/^\\csname\s*[A-Za-z@:_-]+#1\s*\\endcsname$/u.test(body)||body.startsWith("\\group_begin:")&&body.endsWith("\\group_end:"));
      if(hazards.tainted.has(name)&&!finite)continue;
      const textProof=!finite&&deps.every(dep=>!counts.has(dep)&&!hazards.tainted.has(dep))?proseTemplate(body,params):undefined;
            const branch=/^\\(if[A-Za-z@]+)\s/u.exec(body);
      const literalFlag=!branch||[...pre.matchAll(/\\newif[ \t]*\\(if[A-Za-z@]+)(?![A-Za-z@])/gu)].filter(m=>m[1]===branch[1]&&topLevel(pre,m.index!)).length===1;
      const knownOpaque=localLiteral||finite||literalFlag&&safeOpaqueBody(body)&&deps.every(dep=>!counts.has(dep)&&!hazards.tainted.has(dep));
      if(!textProof&&!knownOpaque)continue;
      this.islands.set(name,{declarationEnd:d.end,params,prose:textProof??new Set(),...(hazards.finiteTextKeys.has(name)?{finiteKeys:new Set(hazards.finiteTextKeys.get(name)!)}:{})});
    }
  }

  protectedIsland(text:string,name:string,start:number,commandEnd:number,end:number):Island|undefined{
   const r=this.islands.get(name);if(!r||start<r.declarationEnd)return;
   if(text[commandEnd-1]==="*"&&!r.params.some(p=>p.kind==="s"))return;
   let i=commandEnd,prose:Range[]=[];
   for(const [n,p] of r.params.entries()){
    const at=skipSpace(text,i,end);
    if(p.kind==="s"){if(text[at]==="*"){if(text[commandEnd-1]==="*")return;i=at+1;}continue;}
    if(p.kind==="delim"){const stop=text.indexOf(p.close!,at);if(stop<0||stop>=end||stop-at>LIMIT||/[\\{}%\r\n]/u.test(text.slice(at,stop)))return;if(r.prose.has(n))prose.push({start:at,end:stop});i=stop+1;continue;}
    const open=p.kind==="m"?"{":p.open??"[",close=p.kind==="m"?"}":p.close??"]";
    if(text[at]!==open){if(p.kind==="m")return;continue;}
    const g=staticGroup(text,at,open,close);if(!g||g.end>end||g.end-at>LIMIT||/%/u.test(g.inner))return;
        if(r.finiteKeys&&n===0){
      let pos=at+1;const used=new Set<string>();
      while((pos=skipSpace(text,pos,g.end-1))<g.end-1){
        const key=/^([A-Za-z][A-Za-z0-9 _-]*)\s*=\s*/u.exec(text.slice(pos,g.end-1));if(!key||used.has(key[1].trim()))return;
        used.add(key[1].trim());pos+=key[0].length;const value=staticGroup(text,pos);if(!value||value.end>g.end-1||!/^[\p{L}\p{N} \t\r\n{}.,:;!?~+\-_/()=]*$/u.test(value.inner))return;
        if(r.finiteKeys.has(key[1].trim()))prose.push({start:pos+1,end:value.end-1});
        pos=skipSpace(text,value.end,g.end-1);if(pos===g.end-1)break;
        if(text[pos]!==",")return;pos++;
      }
    }else if(r.prose.has(n))prose.push({start:at+1,end:g.end-1});
    i=g.end;
   }
   if(r.params.length===0&&text.startsWith("{}",i))i+=2;
   return {end:i,prose};
  }
  opaqueSignature(name:string,at:number){return at>=this.bodyStart?this.opaque.get(name):undefined;}

  textEnvironment(name:string):boolean {return this.environments.has(name);}

  arity(name:string,at:number):number|undefined {
    const rule=this.rules.get(name);
    if(!rule||at<this.bodyStart&&!Object.hasOwn(signatures,name))return;
    return rule.match(/m/g)?.length;
  }

  // Only parse a bounded, already balanced invocation. Match the AST's actual
  // braced argument to the independent lexical range. AST printing can change
  // whitespace, so all positions used for patches come from the original text.
  prose(text:string,name:string,at:number,end:number,groups:Range[]):Range|undefined {
    const size=end-at;
    if(size>LIMIT||size>this.budget)return;
    this.budget-=size;
    const input=text.slice(at,end);
    if(/\\(?:begin|end|verb|csname|catcode|def|input|write|include|openout|openin|read|let|if[A-Za-z@]*)(?![A-Za-z@])|%/u.test(input))return;
    try {
      this.parser??=getParser({macros:Object.fromEntries([...this.rules].map(([key,signature])=>[key,{signature}]))});
      const nodes=this.parser.parse(input).content,macro=nodes[0];
      if(nodes.length!==1||macro.type!=='macro'||macro.content!==name||!macro.args)return;
      const required=macro.args.filter(a=>a.openMark==='{');
      if(required.length!==groups.length)return;
      for(let j=0;j<groups.length;j++){
        const g=groups[j],arg=required[j];
        if(arg.closeMark!=='}'||arg.content[0]?.position?.start.offset!==g.start-at)return;
        if(arg.content.some(n=>!n.position||n.position.start.offset<g.start-at||n.position.end.offset>g.end-1-at))return;
      }
      const idx=this.proseIndices.get(name)??(name==='texorpdfstring'?0:groups.length-1);
      return groups[idx];
    }catch{
      // A parser rejection must not interrupt other paragraphs or leak source.
      return;
    }
  }
}
