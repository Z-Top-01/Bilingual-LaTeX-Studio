import { stripLatexComments, latexCommentSpans } from "./comment";
import {analyzeMacroHazards,staticGroup,type StaticDeclaration} from "./macroHazards";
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
const MATH_SYMBOL=new Set("alpha beta gamma delta epsilon varepsilon zeta eta theta vartheta iota kappa varkappa lambda mu nu xi omicron pi varpi rho varrho sigma varsigma tau upsilon phi varphi chi psi omega Gamma Delta Theta Lambda Xi Pi Sigma Upsilon Phi Psi Omega infty partial nabla ell hbar imath jmath aleph cdot times pm mp mid parallel vert Vert langle rangle lvert rvert lVert rVert lceil rceil lfloor rfloor ast star circ bullet otimes oplus le leq ge geq ne neq equiv approx sim in notin subset subseteq superset supseteq forall exists emptyset varnothing leftarrow rightarrow to gets top bot perp ldots cdots dots prime".split(" "));
const MATH_FONT=new Set("mathbf mathbb mathcal mathrm mathit mathsf mathtt mathfrak mathnormal boldsymbol bm hat widehat bar overline underline tilde widetilde vec dot ddot check breve acute grave mathring mathord mathrel mathbin".split(" "));
for(const name of [...MATH_SYMBOL,...MATH_FONT,"sqrt","lim","int","prod","min","max","sin","cos","log","exp","left","right","middle","operatorname","textnormal","textsf","texttt","textsl","ensuremath","makeatletter","makeatother","pagestyle","thispagestyle","baselinestretch","arraystretch","footnotesize","small","large","Large","normalsize","maketitle","thanks","address","affiliation","bibliography","bibliographystyle","appendix","abstract","proof","tag","nonumber","notag","hspace","vspace","includegraphics","setlength","setcounter","thepage","newenvironment","renewenvironment","color","textcolor","html","require","style"])RESERVED.add(name);
for(const name of ["topfraction","bottomfraction","textfraction","floatpagefraction","dbltopfraction","dblfloatpagefraction","topnumber","bottomnumber","totalnumber","dbltopnumber","textwidth","textheight","columnwidth","linewidth","columnsep","parindent","parskip","tabcolsep","arraycolsep","fboxsep","fboxrule","headheight","headsep","footskip"])RESERVED.add(name);
function staticMathExpression(raw:string,parameter=false,maxDepth=6):string|undefined{
 const text=raw.trim();if(!text||text.length>160||/<\/?[A-Za-z][^>]*>/u.test(text)||/[\r\n%$&\x60]/u.test(text)||(!parameter&&text.includes("#"))||(parameter&&(text.match(/#1/g)?.length!==1||text.replace("#1","").includes("#"))))return undefined;
 let i=0,depth=0,items=0;const lefts:number[]=[];
 const ws=()=>{while(/[ \t]/u.test(text[i]??""))i++;};
 const item=():string|undefined=>{
  ws();if(++items>96||i>=text.length)return undefined;
  if(parameter&&text.startsWith("#1",i)){i+=2;return "#1";}
  const ch=text[i++];
  if(ch==="{"){if(++depth>maxDepth)return undefined;const body=expression(true);if(body===undefined||text[i++]!=="}"||lefts.at(-1)===depth)return undefined;depth--;return "{"+body+"}";}
  if(ch==="\\"){
   if(/^[,;!: ]/u.test(text[i]??""))return "\\"+text[i++];
   const command=/^[A-Za-z]+/u.exec(text.slice(i));if(!command)return undefined;i+=command[0].length;
   const name=command[0];
   if(name==="left"||name==="right"||name==="middle"){
    ws();const delimiter=/^(?:\\(?:lvert|rvert|lVert|rVert|vert|Vert|langle|rangle|lceil|rceil|lfloor|rfloor)(?![A-Za-z@])|\\[{}|\[\]]|[()[\]|.])/u.exec(text.slice(i));
    if(!delimiter)return undefined;i+=delimiter[0].length;
    if(name==="left"){lefts.push(depth);if(lefts.length>maxDepth)return undefined;}
    else if(name==="right"){if(lefts.pop()!==depth)return undefined;}
    else if(lefts.at(-1)!==depth)return undefined;
    return "\\"+name+delimiter[0];
   }
   if(MATH_SYMBOL.has(name))return "\\"+name;
   if(!MATH_FONT.has(name))return undefined;
   const argument=item();if(argument===undefined)return undefined;
   return "\\"+(name==="bm"?"boldsymbol":name)+(argument.startsWith("{")?argument:"{"+argument+"}");
  }
  return /^[A-Za-z0-9+\-=().,/:;|!?*<>\[\]]$/u.test(ch)?ch:undefined;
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
  if(!out||!group&&(i!==text.length||lefts.length))return undefined;return out;
 };
 return expression();
}
function staticMathAlias(raw:string,maxDepth=6):string|undefined{
 const text=raw.trim();if(text.length>240||/:\/\/|\bwww\./iu.test(text))return undefined;
 const matrix=/^\\begin\{(matrix|pmatrix|bmatrix|Bmatrix|vmatrix|Vmatrix|smallmatrix)\}([\s\S]+)\\end\{\1\}$/u.exec(text);
 if(matrix){
  const rows=matrix[2].trim().split(/\\\\/u);if(rows.length>6)return undefined;
  const parsed=rows.map(row=>row.split("&").map(cell=>staticMathExpression(cell,false,maxDepth)));
  if(!parsed.length||!parsed[0].length||parsed[0].length>6||parsed.some(row=>row.length!==parsed[0].length||row.some(cell=>cell===undefined)))return undefined;
  return "{\\begin{"+matrix[1]+"}"+parsed.map(row=>row.join("&")).join("\\\\")+"\\end{"+matrix[1]+"}}";
 }
 const expression=staticMathExpression(text,false,maxDepth);return expression===undefined?undefined:"{"+expression+"}";
}
function validMathProjection(value:string,maxDepth=6):boolean{return value.startsWith("{")&&value.endsWith("}")&&staticMathAlias(value.slice(1,-1),maxDepth)===value;}
/** Parameterized aliases occupy a non-control-word registry key. Never expose
 * them as a zero-argument prose atom or change the source-map classification. */
export function oneArgMathTemplate(macros:DisplayMacros|undefined,name:string):string|undefined{
 if(!macros||!/^[A-Za-z]{1,64}$/u.test(name)||RESERVED.has(name)||Object.hasOwn(KNOWN,name)||!Object.hasOwn(macros,name+"#1"))return undefined;
 const value=macros[name+"#1"];
 if(typeof value!=="string"||!value.startsWith("{")||!value.endsWith("}")||!value.includes("{#1}"))return undefined;
 const body=value.slice(1,-1);
 return staticMathExpression(body,true,12)===body?value:undefined;
}
function operatorMathProjection(macros:DisplayMacros|undefined,name:string):string|undefined{
 if(!macros||!/^[A-Za-z]{1,64}$/u.test(name)||RESERVED.has(name)||Object.hasOwn(KNOWN,name)||!Object.hasOwn(macros,name+"#0"))return undefined;
 const value=macros[name+"#0"];
 return typeof value==="string"&&(/^\{\\operatorname\*?\{[A-Za-z][A-Za-z0-9 -]*(?:\\,[A-Za-z][A-Za-z0-9 -]*)*\}\}$/u.test(value)&&value.length<=64||validMathProjection(value,12))?value:undefined;
}
function mathArgument(t:string,at:number):{inner:string;end:number}|undefined{
 let i=at;while(/[ \t\r\n]/u.test(t[i]??""))i++;
 if(t[i]==="{"){const end=groupEnd(t,i);if(end===undefined||end-i>8192)return undefined;return {inner:t.slice(i+1,end-1),end};}
 const m=/^\\([A-Za-z]+)/u.exec(t.slice(i));
 if(m&&MATH_SYMBOL.has(m[1]))return {inner:m[0],end:i+m[0].length};
 if(/[A-Za-z0-9]/u.test(t[i]??""))return {inner:t[i],end:i+1};
 return undefined;
}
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
type AdvancedArg={k:"m"|"s"|"o"|"O"|"d"|"D"|"delim";d?:string;a?:string;b?:string};
type AdvancedMath={args:AdvancedArg[];body:string;paired?:[string,string]};
const ADVANCED_SAFE=new Set([...MATH_SYMBOL,...MATH_FONT,"frac","dfrac","tfrac","sqrt","sum","prod","int","lim","min","max","sin","cos","tan","log","exp","left","right","middle","big","Big","bigg","Bigg","bigl","bigr","Bigl","Bigr","biggl","biggr","Biggl","Biggr","displaystyle","textstyle","scriptstyle","scriptscriptstyle","operatorname","quad","qquad"]);
function advancedArgs(d:StaticDeclaration):AdvancedArg[]|undefined{
 if(d.form==="DeclarePairedDelimiter")return [{k:"m"}];
 if(/DocumentCommand$/u.test(d.form)){
  const t=d.parameterSpec??"",args:AdvancedArg[]=[];let i=0;
  while(i<t.length){if(/\s/u.test(t[i])){i++;continue;}const k=t[i++] as AdvancedArg["k"];if(!["m","s","o","O","d","D"].includes(k))return;
   const a:AdvancedArg={k};
   if(k==="d"||k==="D"){a.a=t[i++];a.b=t[i++];if(!a.a||!a.b||!["()","[]","<>","||"].includes(a.a+a.b))return;}
   if(k==="O"||k==="D"){while(/\s/u.test(t[i]??""))i++;const g=staticGroup(t,i);if(!g)return;a.d=g.inner;i=g.end;}
   args.push(a);if(args.length>4)return;
  }return args;
 }
 if(d.form==="def"&&d.required<0){const m=/^#1([/|,:;])#2([/|,:;])$/u.exec(d.parameterSpec??"");return m?[{k:"delim",b:m[1]},{k:"delim",b:m[2]}]:undefined;}
 if(d.required<0||d.required>4)return;
 return [...(d.optionalDefault!==undefined?[{k:"O" as const,d:d.optionalDefault}]:[]),...Array.from({length:d.required},()=>({k:"m" as const}))];
}
function advancedTokenCheck(t:string,registry:DisplayMacros,parameters:number,controls=false):boolean{
 if(t.length>4096||(t.match(/\\\\[A-Za-z@]+/gu)?.length??0)>64||/[\x00-\x1f%$&`]/u.test(t.replace(/[\t\r\n]/gu," "))||/<\/?[A-Za-z][^>]*>/u.test(t)||!/^[A-Za-z0-9\s{}[\]()+\-^_=.,:;!?|*/<>#\\]*$/u.test(t))return false;
 let depth=0;for(let i=0;i<t.length;){if(t[i]==="\\"){const m=/^\\([A-Za-z@]+|.)/u.exec(t.slice(i));if(!m)return false;const n=m[1];if(!ADVANCED_SAFE.has(n)&&!["{","}","|",",",";",":","!"," "].includes(n)&&!(controls&&["IfBooleanTF","IfValueT","IfValueTF"].includes(n))&&!(Object.hasOwn(registry,n+"#spec")||oneArgMathTemplate(registry,n)||operatorMathProjection(registry,n)||typeof registry[n]==="string"&&validMathProjection(registry[n])))return false;i+=m[0].length;continue;}
 if(t[i]==="{"){if(++depth>24)return false;}else if(t[i]==="}"&&--depth<0)return false;
 else if(t[i]==="#"&&(!parameters||!/^[1-4]$/u.test(t[i+1]??"")||Number(t[i+1])>parameters))return false;i++;}
 return depth===0;
}
function decodeAdvanced(raw:string|undefined):AdvancedMath|undefined{
 if(typeof raw!=="string"||raw.length>8192)return;
 try{const d=JSON.parse(raw) as AdvancedMath;if(!d||!Array.isArray(d.args)||d.args.length>4||typeof d.body!=="string"||d.body.length>1024)return;
 if(d.args.some(x=>!x||!["m","s","o","O","d","D","delim"].includes(x.k)||x.d!==undefined&&typeof x.d!=="string"||["d","D"].includes(x.k)&&!["()","[]","<>","||"].includes((x.a??"")+(x.b??""))||x.k==="delim"&&!/^[\/|,:;]$/u.test(x.b??"")))return;
 if(d.paired&&(!Array.isArray(d.paired)||d.paired.length!==2||d.paired.some(x=>typeof x!=="string"||!/^(?:\\(?:lvert|rvert|lVert|rVert|langle|rangle|lceil|rceil|lfloor|rfloor)|\\[{}|]|[()[\]|])$/u.test(x))))return;
 return d;}catch{return;}
}
function advancedBranch(body:string,values:Array<string|undefined>,depth=0):string|undefined{
 if(depth>8)return;
 let out="";for(let i=0;i<body.length;){
  const m=/^\\(IfBooleanTF|IfValueT|IfValueTF)(?![A-Za-z@])/u.exec(body.slice(i));
  if(m){let at=i+m[0].length;while(/\s/u.test(body[at]??""))at++;const g=staticGroup(body,at);if(!g||!/^#[1-4]$/u.test(g.inner))return;at=g.end;while(/\s/u.test(body[at]??""))at++;const a=staticGroup(body,at);if(!a)return;at=a.end;let b="";if(m[1]!=="IfValueT"){while(/\s/u.test(body[at]??""))at++;const next=staticGroup(body,at);if(!next)return;b=next.inner;at=next.end;}
   const val=values[Number(g.inner[1])-1],chosen=m[1]==="IfBooleanTF"?val==="*":val!==undefined;
   const sub=advancedBranch(chosen?a.inner:b,values,depth+1);if(sub===undefined)return;out+=sub;i=at;continue;
  }
  if(body[i]==="#"){const n=Number(body[i+1]);if(!Number.isInteger(n)||n<1||n>values.length||values[n-1]===undefined||values[n-1]==="*")return;out+="{"+values[n-1]+"}";i+=2;continue;}
  out+=body[i++];if(out.length>8192)return;
 }return out;
}
function advancedInvocation(text:string,at:number,d:AdvancedMath,registry:DisplayMacros,depth:number):{end:number;text:string}|undefined{
 if(depth>6)return;
 let i=at;const values:Array<string|undefined>=[];
 const skip=()=>{while(/[ \t\r\n]/u.test(text[i]??""))i++;};
 if(d.paired){skip();const star=text[i]==="*";if(star)i++;skip();let size="";
  if(text[i]==="["){const g=staticGroup(text,i,"[","]");if(!g||star||!/^\\(?:big|Big|bigg|Bigg)$/u.test(g.inner))return;size=g.inner;i=g.end;skip();}
  const a=mathArgument(text,i);if(!a)return;const v=projectDisplayMacros(a.inner,registry,true,depth+1);if(!advancedTokenCheck(v,{},0))return;
  const [l,r]=d.paired;return {end:a.end,text:"{"+(star?"\\left":size?size+"l":"")+l+"{"+v+"}"+(star?"\\right":size?size+"r":"")+r+"}"};
 }
 for(const a of d.args){skip();let val:string|undefined;
  if(a.k==="s"){if(text[i]==="*"){val="*";i++;}values.push(val);continue;}
  if(a.k==="m"){const g=mathArgument(text,i);if(!g)return;val=g.inner;i=g.end;}
  else if(a.k==="delim"){const end=text.indexOf(a.b!,i);if(end<0||end-i>256)return;val=text.slice(i,end);if(/[{}\\]/u.test(val))return;i=end+1;}
  else {const open=a.k==="o"||a.k==="O"?"[":a.a!,close=a.k==="o"||a.k==="O"?"]":a.b!;
   if(text[i]===open){const g=staticGroup(text,i,open,close);if(!g)return;val=g.inner;i=g.end;}else val=a.d;
  }
  if(val!==undefined){val=projectDisplayMacros(val,registry,true,depth+1);if(!advancedTokenCheck(val,{},0))return;}values.push(val);
 }
 if(d.body==="\\tag{#1}"&&d.args.length===1&&d.args[0].k==="m"){
  const label=values[0];if(typeof label==="string"&&/^[A-Za-z0-9][A-Za-z0-9 .,:()\-]{0,39}$/u.test(label))return {end:i,text:"\\tag{"+label+"}"};return;
 }
 if(!advancedTokenCheck(d.body,registry,d.args.length,true))return;
 const branch=advancedBranch(d.body,values);if(branch===undefined)return;
 const projected=projectDisplayMacros(branch,registry,true,depth+1);if(!advancedTokenCheck(projected,{},0))return;
 return {end:i,text:"{"+projected.replace(/\\bm(?![A-Za-z@])/gu,"\\boldsymbol")+"}"};
}
export function documentMacros(text:string):DisplayMacros{
 const hazards=analyzeMacroHazards(text),clean=hazards.masked?hazards.clean:stripLatexComments(text),result:Record<string,string>=Object.create(null);
 if(hazards.globalUnsafe)return result;
 const doc=/^[ \t]*\\begin[ \t]*\{document\}/mu.exec(clean);
 if(!doc)return result;
 const preamble=clean.slice(0,doc.index);
 // Avoid pretending to evaluate a conditional, catcode or generated name.

 // A conditional embedded in an unrelated command definition is not itself
 // evaluated in the preamble. Reject top-level condition/group control; nested
 // declarations of an alias are separately rejected by the uniqueness check.
 if([...preamble.matchAll(/\\(?:begingroup|endgroup|bgroup|egroup)(?![A-Za-z@])/gu)].some(m=>topLevel(preamble,m.index!)))return result;
 // A literal newif declaration introduces exactly one conditional and its
 // two generated setter names. Only that specific conditional token is
 // exempt from the top-level guard; any actual use remains ambiguous.
 const conditionTokens=[...preamble.matchAll(/\\(?:catcode|csname|if[A-Za-z@]*|else|fi)(?![A-Za-z@])/gu)].filter(m=>topLevel(preamble,m.index!));
 const allowedCondition=new Set<number>(),generated=new Set<string>();
 const primitiveIf=/^(?:if|iftrue|iffalse|ifx|ifcat|ifnum|ifdim|ifodd|ifvmode|ifhmode|ifmmode|ifinner|ifvoid|ifhbox|ifvbox|ifeof|ifcase|ifdefined|ifcsname|iffontchar|ifincsname|ifprimitive|ifabsnum|ifabsdim|ifcondition|ifpdfabsnum|ifpdfabsdim)$/u;
 const newifWords=[...clean.matchAll(/\\newif(?![A-Za-z@])/gu)];
 if(newifWords.length){
  // A redefined declaration command or one hidden in another definition
  // is not proof of ordinary newif semantics.
  if(/\\(?:newcommand|renewcommand|providecommand|DeclareRobustCommand|(?:New|Renew|Provide|Declare)DocumentCommand|(?:New|Renew|Declare)CommandCopy|def|gdef|edef|xdef|let|futurelet)\*?\s*(?:\{\s*)?\\newif(?![A-Za-z@])/u.test(clean))return result;
  const found=new Set<number>();
  for(const m of preamble.matchAll(/^[ \t]*\\newif[ \t]*\\if([A-Za-z]{2,64})(?![A-Za-z@])/gmu)){
   const start=m.index!+m[0].indexOf("\\newif"),index=m.index!+m[0].lastIndexOf("\\if"),condition="if"+m[1];
   if(!topLevel(preamble,start)||primitiveIf.test(condition)||generated.has(condition))return result;
   const names=[condition,m[1]+"true",m[1]+"false"];
   if(names.some(n=>generated.has(n)||RESERVED.has(n)||Object.hasOwn(KNOWN,n)))return result;
   names.forEach(n=>generated.add(n));found.add(start);allowedCondition.add(index);
  }
  if(newifWords.some(m=>!found.has(m.index!)))return result;
 }
 // Preserve legacy raw-prose alias behavior when newif is the only reason
 // a document used to have no aliases. Newly verified math goes in #0/#1.
 const legacyBlocked=conditionTokens.length>0;
 if(conditionTokens.some(m=>!allowedCondition.has(m.index!))||/\\(?:verb\*?|begin[ \t]*\{(?:verbatim\*?|minted|lstlisting)\})/u.test(preamble))return result;
 for(const [name,known] of Object.entries(KNOWN)){
  if(hazards.tainted.has(name))continue;
  const alias=esc(name);
  // Reject any explicit redeclaration, local or later. This is deliberately
  // conservative, including unknown definition syntax and extra occurrences.
  const definitions=[...clean.matchAll(new RegExp("\\\\(?:newcommand|renewcommand|providecommand|DeclareRobustCommand|DeclareMathOperator|DeclarePairedDelimiter|newrobustcmd|renewrobustcmd|def|gdef|edef|xdef|let)\\*?\\s*(?:\\{\\s*)?\\\\"+alias+"(?![A-Za-z@])","gu"))];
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
  if(Object.hasOwn(KNOWN,name)||RESERVED.has(name)||hazards.tainted.has(name)||!topLevel(preamble,i))continue;
  const defs=[...clean.matchAll(new RegExp("\\\\(?:newcommand|renewcommand|providecommand|DeclareRobustCommand|DeclareMathOperator|DeclarePairedDelimiter|newrobustcmd|renewrobustcmd|def|gdef|edef|xdef|let)\\*?\\s*(?:\\{\\s*)?\\\\"+esc(name)+"(?![A-Za-z@])","gu"))];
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
 if(legacyBlocked)for(const name of Object.keys(result))delete result[name];
 // Unary math templates are a separate, display-only layer. Reject dynamic
 // declarations and any redefinition of their aliases or built-in dependencies.
 const unaryDefs=/\\(?:newcommand|renewcommand|providecommand|DeclareRobustCommand|DeclareMathOperator|DeclarePairedDelimiter|newrobustcmd|renewrobustcmd|(?:New|Renew|Provide|Declare)DocumentCommand|(?:New|Renew|Declare)CommandCopy|def|gdef|edef|xdef|let|futurelet|chardef|mathchardef)\*?\s*(?:\{\s*)?\\([A-Za-z@]+)/gu;
 if(!hazards.globalUnsafe){
  const definitions=new Map<string,number>();
  for(const m of clean.matchAll(unaryDefs))definitions.set(m[1],(definitions.get(m[1])??0)+1);
  if([...generated].some(name=>definitions.has(name)))return Object.freeze(result);
  // Explicit literal named operators are math-only, not prose aliases.
  if(!definitions.has("operatorname"))for(const m of preamble.matchAll(/^[ \t]*\\(DeclareMathOperator\*?|newcommand)[ \t]*\{\\([A-Za-z]{1,64})\}[ \t]*(?:\[0\][ \t]*)?\{/gmu)){
   const [,decl,name]=m,i=m.index!+m[0].indexOf("\\"),start=m.index!+m[0].length-1,end=groupEnd(preamble,start);
   if(RESERVED.has(name)||Object.hasOwn(KNOWN,name)||generated.has(name)||hazards.tainted.has(name)||definitions.get(name)!==1||!topLevel(preamble,i)||end===undefined||end-start>100)continue;
   const raw=preamble.slice(start+1,end-1);
   const operator=/^\\operatorname(\*?)\{([^{}]+)\}$/u.exec(raw),label=decl.startsWith("DeclareMathOperator")?raw:operator?.[2];
   if(label&&label.length<=40&&/^[A-Za-z][A-Za-z0-9 -]*(?:\\,[A-Za-z][A-Za-z0-9 -]*)*$/u.test(label))result[name+"#0"]="{\\operatorname"+(decl.endsWith("*")||operator?.[1]?"*":"")+"{"+label+"}}";
  }
  // Build a separate audited graph. Legacy raw aliases are not trusted
  // transitively: their older recognition grammar remains unchanged for
  // source-map/cache compatibility, but every new dependency is re-proved.
  const graph=new Map<string,{arity:0|1;body:string}>();
  const normalize=(body:string):string=>{
   if(body.startsWith("\\ensuremath{")&&!definitions.has("ensuremath")){
    const k="\\ensuremath".length,close=groupEnd(body,k);
    if(close===body.length)return body.slice(k+1,close-1);
   }
   return body;
  };
  const admissible=(name:string)=>!RESERVED.has(name)&&!Object.hasOwn(KNOWN,name)&&!generated.has(name)&&!hazards.tainted.has(name)&&definitions.get(name)===1;
  const safeBody=(body:string)=>!/\\(?:BeginAccSupp|EndAccSupp)(?![A-Za-z@])/u.test(body);
  for(const [name,raw] of candidates){
   const body=normalize(raw);
   if(graph.size>=256)break;
   if(admissible(name)&&!body.includes("#")&&safeBody(body))graph.set(name,{arity:0,body});
  }
  // Avoid accepting optional or delimited parameters. These declarations
  // require a literal braced body immediately after the explicit arity.
  for(const m of preamble.matchAll(/^[ \t]*\\(?:(?:newcommand|renewcommand|DeclareRobustCommand)\*?[ \t]*(?:\{[ \t]*\\([A-Za-z]{1,64})[ \t]*\}|\\([A-Za-z]{1,64})(?![A-Za-z@]))[ \t]*\[1\][ \t]*|def(?![A-Za-z@])[ \t]*\\([A-Za-z]{1,64})[ \t]*#1(?=\{))/gmu)){
   if(graph.size>=384)break;
   const name=m[1]??m[2]??m[3],i=m.index!+m[0].indexOf("\\"),start=m.index!+m[0].length,end=groupEnd(preamble,start);
   if(!admissible(name)||!topLevel(preamble,i)||end===undefined||end-start>161)continue;
   const body=normalize(preamble.slice(start+1,end-1));
   if(body.match(/#1/g)?.length!==1||body.replace("#1","").includes("#")||!safeBody(body))continue;
   graph.set(name,{arity:1,body});
  }
  // Advanced read-only signatures live on a separate registry key. Never
  // promote them to the legacy single-argument source-writeback contract.
  const advanced=new Map<string,AdvancedMath>();
  // MacroHazards offsets refer to the length-preserving lexical projection.
  // The historical legacy scanner removes comment text; do not compare
  // those shortened offsets with exact declaration ranges.
  const advancedDoc=/^[ \t]*\\begin[ \t]*\{document\}/mu.exec(hazards.clean);
  const advancedPreamble=hazards.clean.slice(0,advancedDoc?.index??0);
  for(const d of hazards.declarations){
   if(/^(?:edef|xdef)$/u.test(d.form)||!admissible(d.name)||d.start>=advancedPreamble.length||!topLevel(advancedPreamble,d.start)||d.body.length>1024)continue;
   const args=advancedArgs(d);if(!args||!args.length)continue;
   let body=d.body.trim(),paired:AdvancedMath["paired"];
   if(d.form==="DeclarePairedDelimiter"){const m=/^(.*)#1(.*)$/u.exec(body);if(!m)continue;paired=[m[1],m[2]];}
   else if(args.length===1&&args[0].k==="m"&&/^\\colorbox\{[A-Za-z]+(?:!\d{1,3})?\}\{\$\\displaystyle\s*#1\$\}$/u.test(body))body="\\displaystyle{#1}";
   if(!paired&&(!args.some(a=>a.k==="m"||a.k==="delim")||args.some((a,i)=>!body.includes("#"+(i+1)))||args.length===1&&(body.match(/#1/g)?.length!==1)))continue;
   if(!paired&&[...body.matchAll(/\\([A-Za-z@]+)/gu)].some(m=>generated.has(m[1])||hazards.tainted.has(m[1])||ADVANCED_SAFE.has(m[1])&&definitions.has(m[1])))continue;
   if(args.some(a=>a.d!==undefined&&!advancedTokenCheck(a.d,{},0)))continue;

   advanced.set(d.name,{args,body,...(paired?{paired}:{})});
  }
  // Acyclic fixed-point resolution: a declaration sees only previously
  // validated dependencies from the prior pass. No recursive renderer macros.
  const working:Record<string,string>=Object.create(null);
  for(const [key,value] of Object.entries(result))if(key.endsWith("#0"))working[key]=value;
  for(let pass=0;pass<5;pass++){
   const previous={...working};
   for(const [name,{arity,body}] of graph){
    const key=name+"#"+arity;
    if(Object.hasOwn(working,key))continue;
    // Reject redefined built-ins, generated names, duplicate declarations
    // and unresolved custom dependencies before projection.
    if([...body.matchAll(/\\([A-Za-z@]+)/gu)].some(m=>generated.has(m[1])||hazards.tainted.has(m[1])||definitions.has(m[1])&&(definitions.get(m[1])!==1||!Object.hasOwn(previous,m[1]+"#0")&&!Object.hasOwn(previous,m[1]+"#1"))))continue;
    const expanded=projectDisplayMacros(body,previous,true);
    if(expanded.length>(arity?160:240))continue;
    if([...expanded.matchAll(/\\([A-Za-z@]+)/gu)].some(m=>definitions.has(m[1])||generated.has(m[1])))continue;
    let canonical=arity?staticMathExpression(expanded,true,12):staticMathAlias(expanded,12);
    if(arity&&canonical&&!canonical.includes("{#1}")&&/^\\left(?:\\(?:lvert|rvert|lVert|rVert|vert|Vert|langle|rangle|lceil|rceil|lfloor|rfloor)|\\[{}|\[\]]|[()[\]|.])#1\\right(?:\\(?:lvert|rvert|lVert|rVert|vert|Vert|langle|rangle|lceil|rceil|lfloor|rfloor)|\\[{}|\[\]]|[()[\]|.])$/u.test(canonical))canonical=staticMathExpression(canonical.replace("#1","{#1}"),true,12);
    if(canonical===undefined||arity&&!canonical.includes("{#1}"))continue;
    const value=arity?"{"+canonical+"}":canonical;
    working[key]=value;
    // Existing bare zero-arg aliases retain their historical values/keys.
    if(arity||!Object.hasOwn(result,name))result[key]=value;
   }
  }

  for(let pass=0;pass<6;pass++){
   for(const [name,d] of advanced){if(Object.hasOwn(result,name+"#spec")||Object.hasOwn(result,name+"#1")||Object.hasOwn(result,name+"#0"))continue;
    if(!d.paired&&!(d.body==="\\tag{#1}"&&d.args.length===1&&d.args[0].k==="m"&&!definitions.has("tag"))&&!advancedTokenCheck(d.body,result,d.args.length,true))continue;
    const value=JSON.stringify(d);if(decodeAdvanced(value))result[name+"#spec"]=value;
   }
  }
  for(const m of advancedPreamble.matchAll(/^[ \t]*\\let[ \t]*\\([A-Za-z]{1,64})[ \t]*=?[ \t]*\\([A-Za-z]{1,64})(?![A-Za-z@])/gmu)){
   const [,name,target]=m;if(!admissible(name)||!topLevel(advancedPreamble,m.index!)||definitions.get(target)!==1||!hazards.declarations.some(d=>d.name===target&&d.start<m.index!))continue;
   for(const suffix of ["#0","#1","#spec"]){if(Object.hasOwn(result,target+suffix))result[name+suffix]=result[target+suffix];}
  }
 }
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
export function projectDisplayMacros(text:string,macros:DisplayMacros|undefined,math=false,depth=0):string{
 if(depth>12||text.length>50000)return text;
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
  const advanced=math&&!RESERVED.has(name)?decodeAdvanced(macros[name+"#spec"]):undefined;
  if(advanced){const call=advancedInvocation(text,i,advanced,macros,depth);if(call){out+=call.text;i=call.end;if(out.length>50000)return text;continue;}}
  const operator=math?operatorMathProjection(macros,name):undefined;
  if(operator){out+=operator;if(text.startsWith("{}",i))i+=2;continue;}
  const template=math?oneArgMathTemplate(macros,name):undefined;
  if(template){
   const arg=mathArgument(text,i);
   if(arg){
    const value=projectDisplayMacros(arg.inner,macros,true,depth+1);
    out+=template.replace("#1",()=>value);i=arg.end;
    if(out.length>50000)return text;
    continue;
   }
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

