import { stripLatexComments, latexCommentSpans } from "./comment";
export type DisplayMacros=Readonly<Record<string,string>>;
interface Known {definition:string;display:string;math?:string;robust?:true}
const KNOWN:Readonly<Record<string,Known>>=Object.freeze({
 soft:{definition:"\\textup{Soft}",display:"Soft",math:"\\mathrm{Soft}"},
 edf:{definition:"\\textup{EDF}",display:"EDF",math:"\\mathrm{EDF}"},
 fixed:{definition:"\\textup{Fixed}",display:"Fixed",math:"\\mathrm{Fixed}"},
 zero:{definition:"\\textup{Zero}",display:"Zero",math:"\\mathrm{Zero}"},
 debt:{definition:"\\textup{Debt}",display:"Debt",math:"\\mathrm{Debt}"},
 guard:{definition:"\\textup{Guard}",display:"Guard",math:"\\mathrm{Guard}"},
 ms:{definition:"\\,\\mathrm{ms}",display:"\\,\\mathrm{ms}"},
 ind:{definition:"\\mathbf{1}",display:"\\mathbf{1}"},
 PredP:{definition:"\\BeginAccSupp{method=hex,unicode,ActualText=00500302}\\widehat{P}\\EndAccSupp{}",display:"\\widehat{P}",robust:true},
 PredD:{definition:"\\BeginAccSupp{method=hex,unicode,ActualText=00440302}\\widehat{D}\\EndAccSupp{}",display:"\\widehat{D}",robust:true},
 NotEqual:{definition:"\\mathrel{\\BeginAccSupp{method=hex,unicode,ActualText=2260}\\ne\\EndAccSupp{}}",display:"\\ne",robust:true},
 QueueGrowth:{definition:"\\BeginAccSupp{method=hex,unicode,ActualText=03940051}\\Delta Q\\EndAccSupp{}",display:"\\Delta Q",robust:true},
 BestPlan:{definition:"\\BeginAccSupp{method=hex,unicode,ActualText=03C022C6}\\pi^\\star\\EndAccSupp{}",display:"\\pi^\\star",robust:true},
});
const PLAIN=/^[A-Za-z0-9][A-Za-z0-9 .,:;()\/+\-]{0,79}$/u;
const safeLabel=(s:string)=>PLAIN.test(s)&&!/[:][/][/]|\bwww\./iu.test(s);
const RESERVED=new Set(["begin","end","input","include","write","read","openout","openin","catcode","def","let","csname","label","ref","cite","section","subsection","title","author","caption","newcommand","renewcommand","usepackage","documentclass","item","textbf","textup","textit","emph","frac","sum","mathrm","text","verb","url","href"]);
// Static math aliases are a display-only grammar, not a TeX interpreter. A
// braced registry value distinguishes safe mathematical content from prose
// labels. The original macro name, source ranges and protected tokens remain
// in the document and in the editor.
const MATH_SYMBOL=new Set("alpha beta gamma delta epsilon varepsilon zeta eta theta vartheta iota kappa varkappa lambda mu nu xi omicron pi varpi rho varrho sigma varsigma tau upsilon phi varphi chi psi omega Gamma Delta Theta Lambda Xi Pi Sigma Upsilon Phi Psi Omega infty partial nabla ell hbar imath jmath aleph cdot times pm mp ast star circ bullet otimes oplus le leq ge geq ne neq equiv approx sim in notin subset subseteq superset supseteq forall exists emptyset varnothing leftarrow rightarrow to gets top bot perp ldots cdots dots prime".split(" "));
const MATH_FONT=new Set("mathbf mathbb mathcal mathrm mathit mathsf mathtt mathfrak mathnormal boldsymbol bm hat widehat bar overline underline tilde widetilde vec dot ddot check breve acute grave mathring mathord mathrel mathbin".split(" "));
for(const name of [...MATH_SYMBOL,...MATH_FONT,"sqrt","lim","int","prod","min","max","sin","cos","log","exp","left","right","middle","operatorname","textnormal","textsf","texttt","textsl","ensuremath","makeatletter","makeatother","pagestyle","thispagestyle","baselinestretch","arraystretch","footnotesize","small","large","Large","normalsize","maketitle","thanks","address","affiliation","bibliography","bibliographystyle","appendix","abstract","proof","tag","nonumber","notag","hspace","vspace","includegraphics","setlength","setcounter","thepage","newenvironment","renewenvironment","color","textcolor","html","require","style"])RESERVED.add(name);
for(const name of ["topfraction","bottomfraction","textfraction","floatpagefraction","dbltopfraction","dblfloatpagefraction","topnumber","bottomnumber","totalnumber","dbltopnumber","textwidth","textheight","columnwidth","linewidth","columnsep","parindent","parskip","tabcolsep","arraycolsep","fboxsep","fboxrule","headheight","headsep","footskip"])RESERVED.add(name);
function staticMathExpression(raw:string):string|undefined{
 const text=raw.trim();if(!text||text.length>160||/[\r\n%#$&`]/u.test(text))return undefined;
 let i=0,depth=0,items=0;
 const ws=()=>{while(/[ \t]/u.test(text[i]??""))i++;};
 const item=():string|undefined=>{
  ws();if(++items>96||i>=text.length)return undefined;
  const ch=text[i++];
  if(ch==="{"){if(++depth>6)return undefined;const body=expression(true);if(body===undefined||text[i++]!=="}")return undefined;depth--;return "{"+body+"}";}
  if(ch==="\\"){
   const command=/^[A-Za-z]+/u.exec(text.slice(i));if(!command)return undefined;i+=command[0].length;
   const name=command[0];
   if(MATH_SYMBOL.has(name))return "\\"+name;
   if(!MATH_FONT.has(name))return undefined;
   const argument=item();if(argument===undefined)return undefined;
   return "\\"+(name==="bm"?"boldsymbol":name)+(argument.startsWith("{")?argument:"{"+argument+"}");
  }
  return /^[A-Za-z0-9+\-=().,/:;|!?*\[\]]$/u.test(ch)?ch:undefined;
 };
 const expression=(group=false):string|undefined=>{
  let out="";ws();
  while(i<text.length&&text[i]!=="}"){
   if(text[i]==="_"||text[i]==="^"){
    if(!out)return undefined;const mark=text[i++],arg=item();if(arg===undefined)return undefined;out+=mark+(arg.startsWith("{")?arg:"{"+arg+"}");
   }else{
    const next=item();if(next===undefined)return undefined;
    if(/\\[A-Za-z]+$/u.test(out)&&/^[A-Za-z]/u.test(next))out+=" ";out+=next;
   }
   ws();
  }
  if(!out||!group&&i!==text.length)return undefined;return out;
 };
 return expression();
}
function staticMathAlias(raw:string):string|undefined{
 const text=raw.trim();if(text.length>240||/:\/\/|\bwww\./iu.test(text))return undefined;
 const matrix=/^\\begin\{(matrix|pmatrix|bmatrix|Bmatrix|vmatrix|Vmatrix|smallmatrix)\}([\s\S]+)\\end\{\1\}$/u.exec(text);
 if(matrix){
  const rows=matrix[2].trim().split(/\\\\/u);if(rows.length>6)return undefined;
  const parsed=rows.map(row=>row.split("&").map(cell=>staticMathExpression(cell)));
  if(!parsed.length||!parsed[0].length||parsed[0].length>6||parsed.some(row=>row.length!==parsed[0].length||row.some(cell=>cell===undefined)))return undefined;
  return "{\\begin{"+matrix[1]+"}"+parsed.map(row=>row.join("&")).join("\\\\")+"\\end{"+matrix[1]+"}}";
 }
 const expression=staticMathExpression(text);return expression===undefined?undefined:"{"+expression+"}";
}
function validMathProjection(value:string):boolean{return value.startsWith("{")&&value.endsWith("}")&&staticMathAlias(value.slice(1,-1))===value;}
function esc(s:string){return s.replace(/[.*+?^{}()|[\]\\]/gu,"\\$&");}
function groupEnd(t:string,start:number):number|undefined{
 if(t[start]!=="{")return undefined;let depth=1;
 for(let i=start+1;i<t.length;i++){
  if(t[i]==="\\"){if(i+1<t.length&&!/[A-Za-z@]/u.test(t[i+1]))i++;continue;}
  if(t[i]==="{")depth++;if(t[i]==="}"&&--depth===0)return i+1;
 }
 return undefined;
}
export function topLevel(t:string,index:number):boolean{
 let depth=0;
 for(let i=0;i<index;){
  if(t[i]==="\\"){const c=/^\\(?:[A-Za-z@]+|.)/u.exec(t.slice(i));i+=c?.[0].length??1;continue;}
  if(t[i]==="{")depth++;if(t[i]==="}")depth--;
  if(depth<0)return false;i++;
 }
 return depth===0;
}
/** A narrowly enumerated static display projection; no arbitrary TeX execution
 * or recursive expansion. Only exact literal local definitions of approved
 * zero-argument aliases, uniquely defined in a plain preamble, qualify. */
export function documentMacros(text:string):DisplayMacros{
 const clean=stripLatexComments(text),result:Record<string,string>=Object.create(null);
 const doc=/^[ \t]*\\begin[ \t]*\{document\}/mu.exec(clean);
 if(!doc)return result;
 const preamble=clean.slice(0,doc.index);
 // Avoid pretending to evaluate a conditional, catcode or generated name.
 if(/\\(?:catcode|csname)(?![A-Za-z@])/u.test(clean))return result;
 // A conditional embedded in an unrelated command definition is not itself
 // evaluated in the preamble. Reject top-level condition/group control; nested
 // declarations of an alias are separately rejected by the uniqueness check.
 if([...preamble.matchAll(/\\(?:begingroup|endgroup|bgroup|egroup)(?![A-Za-z@])/gu)].some(m=>topLevel(preamble,m.index!)))return result;
 if([...preamble.matchAll(/\\(?:catcode|csname|if[A-Za-z@]*|else|fi)(?![A-Za-z@])/gu)].some(m=>topLevel(preamble,m.index!))
   ||/\\(?:verb\*?|begin[ \t]*\{(?:verbatim\*?|minted|lstlisting)\})/u.test(preamble))return result;
 for(const [name,known] of Object.entries(KNOWN)){
  const alias=esc(name);
  // Reject any explicit redeclaration, local or later. This is deliberately
  // conservative, including unknown definition syntax and extra occurrences.
  const definitions=[...clean.matchAll(new RegExp("\\\\(?:newcommand|renewcommand|providecommand|DeclareRobustCommand|DeclareMathOperator|newrobustcmd|renewrobustcmd|def|gdef|edef|xdef|let)\\*?\\s*(?:\\{\\s*)?\\\\"+alias+"(?![A-Za-z@])","gu"))];
  if(definitions.length!==1)continue;
  const m=definitions[0],i=m.index!;
  if(i>=preamble.length||!topLevel(preamble,i)||!/^[ \t]*$/u.test(preamble.slice(Math.max(preamble.lastIndexOf("\n",i-1),preamble.lastIndexOf("\r",i-1))+1,i)))continue;
  const decl=known.robust?"DeclareRobustCommand":"newcommand";
  const prefix=new RegExp("^\\\\"+decl+"\\s*\\{\\s*\\\\"+alias+"\\s*\\}\\s*(?:\\[0\\]\\s*)?","u").exec(preamble.slice(i));
  if(!prefix)continue;
  const start=i+prefix[0].length,end=groupEnd(preamble,start);
  if(end===undefined||preamble.slice(start+1,end-1)!==known.definition)continue;
  result[name]=known.display;
 }
 // Generic aliases may be added only when the complete body is a safe literal,
 // a single textup/mathrm wrapper or an audited static math expression. No
 // arbitrary nested macros, expansion, IO, arguments, URL or repeat qualifies.
 const candidates=new Map<string,string>();
 for(const m of preamble.matchAll(/^[ \t]*\\(?:newcommand|renewcommand)\*?\s*\{\s*\\([A-Za-z]{1,64})\s*\}\s*(?:\[0\]\s*)?/gmu)){
  if(candidates.size>=256)break;
  const name=m[1],i=m.index!+m[0].indexOf("\\");
  if(Object.hasOwn(KNOWN,name)||RESERVED.has(name)||!topLevel(preamble,i))continue;
  const defs=[...clean.matchAll(new RegExp("\\\\(?:newcommand|renewcommand|providecommand|DeclareRobustCommand|DeclareMathOperator|newrobustcmd|renewrobustcmd|def|gdef|edef|xdef|let)\\*?\\s*(?:\\{\\s*)?\\\\"+esc(name)+"(?![A-Za-z@])","gu"))];
  if(defs.length!==1)continue;
  const start=m.index!+m[0].length,end=groupEnd(preamble,start);if(end===undefined)continue;
  if(end-start<=241)candidates.set(name,preamble.slice(start+1,end-1));
 }
 // Static references may point to other uniquely declared zero-argument math
 // aliases only. Resolve a short acyclic graph in memory once; never register
 // user definitions with the renderer. Expansion length and depth are bounded.
 function resolve(name:string,seen:ReadonlySet<string>,depth:number):string|undefined{
  if(seen.has(name)||depth>4)return undefined;
  if(!candidates.has(name)&&Object.hasOwn(result,name))return result[name];
  const body=candidates.get(name);if(body===undefined)return undefined;
  const wrapped=/^\\(?:textup|mathrm)\{([^{}]*)\}$/u.exec(body),label=wrapped?.[1]??body;
  if(safeLabel(label)&&(!/^[A-Za-z]$|^\d+(?:\.\d+)?$/u.test(label)||wrapped))return label;
  const next=new Set(seen);next.add(name);
  let invalid=false;
  const expanded=body.replace(/\\([A-Za-z@]+|[^A-Za-z@])/gu,(full,command:string)=>{
   if(!candidates.has(command))return full;
   const value=resolve(command,next,depth+1);
   if(!value||!validMathProjection(value)){invalid=true;return full;}
   return value;
  });
  if(invalid||expanded.length>240)return undefined;
  return staticMathAlias(expanded);
 }
 for(const name of candidates.keys()){const value=resolve(name,new Set(),0);if(value!==undefined)result[name]=value;}
 return Object.freeze(result);
}
/** Remove only genuine paired accessibility metadata from display, not source. */
export function projectAccessibilityMath(text:string):string{
 const comments=latexCommentSpans(text);let ci=0,depth=0;
 type Pair={start:number;end:number;depth:number;valid:boolean;nested:boolean};
 const stack:Pair[]=[],remove:{start:number;end:number}[]=[];
 for(let i=0;i<text.length;){
  while(ci<comments.length&&comments[ci].end<=i)ci++;
  if(ci<comments.length&&comments[ci].start===i){i=comments[ci++].end;continue;}
  if(text[i]!=="\\"){if(text[i]==="{")depth++;else if(text[i]==="}")depth--;i++;continue;}
  const m=/^\\([A-Za-z@]+|[\s\S])/u.exec(text.slice(i));if(!m){i++;continue;}
  const name=m[1],start=i;i+=m[0].length;
  if(name==="verb"){
   let j=i;if(text[j]==="*")j++;
   const d=text[j],end=d?text.indexOf(d,j+1):-1;
   if(end>=0&&!/[\r\n]/u.test(text.slice(j+1,end))){i=end+1;continue;}
  }
  if(name==="begin"){
   const literal=/^[ \t]*\{(verbatim\*?|Verbatim|BVerbatim|LVerbatim|lstlisting|minted)\}/u.exec(text.slice(i));
   if(literal){const marker="\\end{"+literal[1]+"}",end=text.indexOf(marker,i+literal[0].length);i=end<0?text.length:end+marker.length;continue;}
  }
  if(name==="BeginAccSupp"){
   const arg=/^[ \t\r\n]*\{[ \t]*method[ \t]*=[ \t]*hex[ \t]*,[ \t]*unicode[ \t]*,[ \t]*ActualText[ \t]*=[ \t]*([0-9A-Fa-f]{4,8192})[ \t]*\}/u.exec(text.slice(i));
   if(stack.length)for(const p of stack)p.nested=true;
   const valid=!!arg&&arg[1].length%4===0;
   const end=arg?i+arg[0].length:i;
   stack.push({start,end,depth,valid,nested:stack.length>0});i=end;continue;
  }
  if(name==="EndAccSupp"){
   const arg=/^[ \t\r\n]*\{[ \t]*\}/u.exec(text.slice(i));
   const p=stack.pop();
   if(p&&p.valid&&!p.nested&&arg&&p.depth===depth){
    remove.push({start:p.start,end:p.end},{start,end:i+arg[0].length});
   }
   if(arg)i+=arg[0].length;
  }
 }
 let out="",pos=0;
 for(const span of remove.sort((a,b)=>a.start-b.start)){
  out+=text.slice(pos,span.start);pos=span.end;
  if(/\\[A-Za-z@]+$/u.test(out)&&/[A-Za-z@]/u.test(text[pos]??""))out+=" ";
 }
 return out+text.slice(pos);
}
/** Display only. Replace exact unescaped control words; never alter stored
 * source, validator targets, protected atom IDs, or translation cache keys. */
export function projectDisplayMacros(text:string,macros:DisplayMacros|undefined,math=false):string{
 text=projectAccessibilityMath(text);
 if(!macros||Object.keys(macros).length===0)return text;
 let out="";
 for(let i=0;i<text.length;){
  if(text[i]!=="\\"){out+=text[i++];continue;}
  const m=/^\\([A-Za-z@]+|.)/u.exec(text.slice(i));
  if(!m){out+=text[i++];continue;}
  const name=m[1];i+=m[0].length;
  if(name==="verb"){
   const start=i;let j=i;if(text[j]==="*")j++;
   const end=text.indexOf(text[j],j+1);
   if(end>=0){out+=m[0]+text.slice(start,end+1);i=end+1;continue;}
  }
  const known=Object.hasOwn(KNOWN,name)?KNOWN[name]:undefined;
  const mathAlias=typeof macros[name]==="string"&&validMathProjection(macros[name]);
  if(!Object.hasOwn(macros,name)||(known?macros[name]!==known.display:(!safeLabel(macros[name])&&!mathAlias)||RESERVED.has(name))){out+=m[0];continue;}
  const replacement=math?(known?.math??(known||mathAlias?macros[name]:"\\mathrm{"+macros[name]+"}")):macros[name];
  out+=replacement;
  if(text.startsWith("{}",i))i+=2;
  // Prevent \ne followed by a control-word letter from becoming a new name.
  if(/\\[A-Za-z@]+$/u.test(replacement)&&/[A-Za-z@]/u.test(text[i]??""))out+=" ";
 }
 return out;
}

