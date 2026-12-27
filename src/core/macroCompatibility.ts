import {createHash} from "node:crypto";
import {wrapperDiscovery} from "./wrapperDiscovery";
import {analyzeMacroHazards,type StaticDeclaration} from "./macroHazards";
import {parseSource} from "./sourcemap";
export type MacroCategory="math"|"text-format"|"text"|"layout"|"structure";
export interface MacroCandidate {
 name:string; fingerprint:string; defined:boolean; ambiguous:boolean; reason?:string;
 requiredArgs:number; optionalDefault?:string; declaration?:string; suggestedMathTemplate?:string; starMathTemplate?:string; occurrenceCount:number;
 suggestedCategory?:MacroCategory; suggestedTextArgs?:number[]; provenTextArgs?:number[]; suggestedLabel?:string; observedOptional?:boolean;
}
export interface MacroRuleSpec {category:MacroCategory;requiredArgs:number;optionalDefault?:string;mathTemplate?:string;textArgs?:number[];label?:string}
export interface MacroRule extends MacroRuleSpec {name:string;fingerprint:string}
export interface MacroOccurrence {name:string;start:number;end:number;source:string;args:string[];fingerprint:string;complete:boolean;starred?:boolean;starMathTemplate?:string;defaultMathTemplate?:string;argRanges?:Array<{start:number;end:number;explicit:boolean}>}
export interface MacroScan {text:string;candidates:MacroCandidate[];occurrences:MacroOccurrence[]}
export interface MacroSegment {kind:"text"|"math"|"literal"|"reference";text:string;argumentIndex?:number;sourceStart?:number;sourceEnd?:number;format?:"bold"|"italic"|"code"|"underline"}
export interface MacroPreview {kind:"math"|"text"|"hidden"|"structure"|"raw";text:string;textArgs?:string[];segments?:MacroSegment[]}
export interface MacroEditableTarget {id:string;name:string;fingerprint:string;occurrenceStart:number;occurrenceEnd:number;argumentIndex:number;start:number;end:number;text:string;kind:"text"|"math";sourceHash:string}
const scanState=new WeakMap<MacroScan,{clean:string;sourceHash:string;byName:Map<string,MacroCandidate>;occurrenceKeys:Set<string>;mathRanges?:CanonicalMathRange[];plans?:Map<string,SegmentPlan[]>;displayOnlyPlans?:Set<string>;labels?:Map<string,string>;autoMathRules?:MacroRule[];untrusted:Set<string>;special?:Map<string,{occ:MacroOccurrence;preview:MacroPreview}>}>();
const occurrenceKey=(name:string,start:number)=>name+":"+start;
const MAX_SOURCE=2_000_000,MAX_CANDIDATES=256,MAX_OCCURRENCES=8192,MAX_ARG=4096,MAX_TEMPLATE=512,MAX_PROJECTION=24000;
const NAME=/^[A-Za-z]{1,64}$/u;
const SYMBOL=new Set("alpha beta gamma delta epsilon varepsilon zeta eta theta vartheta iota kappa lambda mu nu xi omicron pi varpi rho varrho sigma varsigma tau upsilon phi varphi chi psi omega Gamma Delta Theta Lambda Xi Pi Sigma Upsilon Phi Psi Omega infty partial nabla ell hbar imath jmath aleph cdot times pm mp mid parallel vert Vert langle rangle lvert rvert lVert rVert lceil rceil lfloor rfloor ast star circ bullet otimes oplus le leq ge geq ne neq equiv approx sim in notin subset subseteq superset supseteq forall exists emptyset varnothing leftarrow rightarrow to gets top bot perp ldots cdots dots prime sum prod int oint lim min max sin cos tan log ln exp det gcd mod bmod".split(" "));
const ONE=new Set("mathbf mathbb mathcal mathrm mathit mathsf mathtt mathfrak mathnormal boldsymbol bm hat widehat bar overline underline tilde widetilde vec dot ddot check breve acute grave mathring mathord mathrel mathbin mathop sqrt operatorname text".split(" "));
const TWO=new Set(["frac","dfrac","tfrac","binom"]);
const standard=new Set([...SYMBOL,...ONE,...TWO,..."documentclass usepackage RequirePackage begin end title author date maketitle section subsection subsubsection paragraph subparagraph chapter part appendix abstract keywords caption label ref eqref autoref cref Cref cite citep citet url href includegraphics include input subfile bibliographystyle bibliography item newcommand renewcommand providecommand DeclareRobustCommand DeclareMathOperator DeclarePairedDelimiter NewDocumentCommand RenewDocumentCommand ProvideDocumentCommand DeclareDocumentCommand def gdef edef xdef let futurelet newif if else fi begingroup endgroup bgroup egroup centering indent noindent par newline linebreak textbf textit textup emph underline textcolor colorbox fcolorbox footnote hspace vspace setlength setcounter small footnotesize large Large normalsize texttt ensuremath left right middle not nonumber tag quad qquad mathstrut phantom hphantom vphantom hline cline toprule midrule bottomrule multicolumn multirow verb lstinline noexpand protect relax makeatletter makeatother thanks affil affiliation address email corres authormark titlemark shorttitle shortauthors tnoteref fnref corref inst IEEEauthorblockN IEEEauthorblockA IEEEauthorrefmark IEEEkeywords IEEEtitleabstractindextext IEEEdisplaynontitleabstractindextext IEEEpeerreviewmaketitle ccsdesc keywords frontmatter backmatter sep graphicalabstract highlights theoremstyle newtheorem newenvironment renewenvironment NewDocumentEnvironment RenewDocumentEnvironment ProvideDocumentEnvironment DeclareDocumentEnvironment tableofcontents listoffigures listoftables lstset setminted fvset captionsetup hypersetup pagestyle thispagestyle twocolumn onecolumn clearpage newpage raggedright raggedleft hfill vfill rule makebox mbox parbox raisebox textwidth linewidth columnwidth textheight qedsymbol proof endproof".split(" ")]);
const dangerous=/^(?:input|include|subfile|write|read|openout|openin|closeout|closein|special|directlua|latelua|pdf.*|html.*|href|url|style|require|class|color|textcolor|def|gdef|edef|xdef|let|futurelet|catcode|csname|endcsname|expandafter|scantokens|newcommand|renewcommand|providecommand|newif|if.*|else|fi|end|begin|documentclass|usepackage|RequirePackage|label|ref|cite|verb|lstinline|includegraphics|loop|repeat|ExplSyntaxOn)$/u;
const unsafeControl=(name:string)=>dangerous.test(name)||standard.has(name)||!NAME.test(name);
const hash=(x:unknown)=>createHash("sha256").update(JSON.stringify(x)).digest("hex");
function fail(msg:string):never{throw new Error(msg);}
function space(t:string,i:number):number{while(/[ \t]/u.test(t[i]??""))i++;return i;}
function ws(t:string,i:number):number{while(/[ \t\r\n]/u.test(t[i]??""))i++;return i;}
function command(t:string,i:number):{name:string;end:number}|undefined{
 const m=/^\\([A-Za-z@]+|[\s\S])/u.exec(t.slice(i));return m?{name:m[1],end:i+m[0].length}:undefined;
}
function group(t:string,start:number,opening="{" ,closing="}"): {inner:string;end:number}|undefined{
 if(t[start]!==opening)return undefined;let depth=1,braces=0;
 for(let i=start+1;i<t.length&&i-start<=MAX_ARG;i++){
  if(t[i]==="\\"){const c=command(t,i);if(!c)return undefined;i=c.end-1;continue;}
  if(opening==="["){if(t[i]==="{")braces++;else if(t[i]==="}"&&--braces<0)return undefined;if(braces||t[i]==="}")continue;}
  if(t[i]===opening)depth++;if(t[i]===closing&&--depth===0)return {inner:t.slice(start+1,i),end:i+1};
 }
 return undefined;
}
function readMacroName(t:string,at:number):{name:string;end:number}|undefined{
 at=ws(t,at);
 if(t[at]==="{"){const g=group(t,at);if(!g)return;const s=g.inner.trim();if(!/^\\[A-Za-z]{1,64}$/u.test(s))return;return {name:s.slice(1),end:g.end};}
 const c=command(t,at);return c&&NAME.test(c.name)?c:undefined;
}
function plain(t:string,max=MAX_ARG):boolean{return t.length<=max&&/^[\p{L}\p{N}\p{P}\p{Zs}+\-=\/×÷\r\n\t]*$/u.test(t)&&!/[\\{}%#&$<>\[\]]/u.test(t)&&!/(?:https?:|ftp:|javascript:|data:|www\.)/iu.test(t);}
function arity(s:MacroRuleSpec):number{return s.requiredArgs+(s.optionalDefault===undefined?0:1);}
function mathSafe(tex:string,paramCount=0,requireAll=false,recursion=0):boolean{
 if(recursion>12||!tex||tex.length>MAX_PROJECTION||/[&%$\x60]/u.test(tex)||/<\/?[A-Za-z][^>]*>/u.test(tex)||/(?:https?:|ftp:|javascript:|data:|www\.)/iu.test(tex)||/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/u.test(tex))return false;
 let i=0,depth=0,steps=0,nparams=0;const seen=new Set<number>(),lefts:number[]=[];
 function argument():boolean{i=ws(tex,i);if(tex[i]!=="{")return false;i++;if(++depth>16)return false;const ok=expr(true)&&tex[i]==="}"&&lefts.at(-1)!==depth;i++;depth--;return ok;}
 function expr(nested=false):boolean{
  while(i<tex.length&&tex[i]!=="}"){
   if(++steps>8192)return false;
   const ch=tex[i];
   if(ch==="{"){if(!argument())return false;continue;}
   if(ch==="^"||ch==="_"){const at=ws(tex,i+1);if(at>=tex.length||/[}^_]/u.test(tex[at]))return false;i++;continue;}
   if(ch==="#"){const n=Number(tex[i+1]);if(!Number.isInteger(n)||n<1||n>paramCount||/[0-9]/u.test(tex[i+2]??"")||++nparams>16)return false;seen.add(n);i+=2;continue;}
   if(ch==="\\"){
    const c=command(tex,i);if(!c)return false;i=c.end;
    if(c.name==="left"||c.name==="right"||c.name==="middle"){
     i=ws(tex,i);const delim=command(tex,i);
     if(delim&&["lvert","rvert","lVert","rVert","vert","Vert","langle","rangle","lceil","rceil","lfloor","rfloor","{","}","|","[","]"].includes(delim.name))i=delim.end;
     else if(/[()[\]|.]/u.test(tex[i]??""))i++;else return false;
     if(c.name==="left"){lefts.push(depth);if(lefts.length>16)return false;}
     else if(c.name==="right"){if(lefts.pop()!==depth)return false;}
     else if(lefts.at(-1)!==depth)return false;
     continue;
    }
    if(SYMBOL.has(c.name)||[",",";","!"," ",":","quad","qquad","{","}","|"].includes(c.name))continue;
    if(ONE.has(c.name)){
      if(c.name==="operatorname"&&tex[i]==="*")i++;
      if(c.name==="sqrt"&&tex[ws(tex,i)]==="["){const opt=group(tex,ws(tex,i),"[","]");if(!opt||!mathSafe(opt.inner,0,false,recursion+1))return false;i=opt.end;}
      if(!argument())return false;continue;
    }
    if(TWO.has(c.name)){if(!argument()||!argument())return false;continue;}
    return false;
   }
   if(!/^[\p{L}\p{N}\p{Zs}\r\n\t+\-*/=.,:;!?()[\]_|^~'×÷≤≥±∞∂<>]$/u.test(ch))return false;
   i++;
  }
  return nested||i===tex.length;
 }
 return expr()&&i===tex.length&&lefts.length===0&&(!requireAll||seen.size===paramCount);
}
function templateSafe(t:string,n:number):boolean{return t.length<=MAX_TEMPLATE&&mathSafe(t,n,true);}
function normalize(t:string):string{return t.replace(/\\bm(?![A-Za-z@])/gu,"\\boldsymbol");}
interface Decl {name:string;start:number;end:number;raw:string;requiredArgs:number;optionalDefault?:string;body?:string;starBody?:string;ambiguous:boolean;safeScope?:boolean;displaySig?:string;localScope?:{start:number;end:number}}
const ordinaryDecl=new Set(["newcommand","renewcommand","providecommand","DeclareRobustCommand","DeclareMathOperator","DeclarePairedDelimiter"]);
const primitiveDecl=new Set(["def","gdef","edef","xdef"]);
const otherDecl=new Set(["let","futurelet","NewDocumentCommand","RenewDocumentCommand","ProvideDocumentCommand","DeclareDocumentCommand","NewCommandCopy","RenewCommandCopy","DeclareCommandCopy","chardef","mathchardef","newrobustcmd","renewrobustcmd"]);
function declaration(clean:string,raw:string,start:number,c:{name:string;end:number},safeScope:boolean):Decl|undefined{
 let i=ws(clean,c.end),requiredArgs=0,optionalDefault:string|undefined,body:string|undefined,starBody:string|undefined,displaySig:string|undefined,ambiguous=!safeScope;
 if(clean[i]==="*")i++;
 const n=readMacroName(clean,i);if(!n)return;
 i=ws(clean,n.end);
 if(c.name==="DeclarePairedDelimiter"){
  const left=group(clean,i),right=left&&group(clean,ws(clean,left.end));
  const delimiter=/^(?:\\(?:lvert|rvert|lVert|rVert|langle|rangle|lceil|rceil|lfloor|rfloor)|\\[{}|]|[()[\]|])$/u;
  if(!left||!right||!delimiter.test(left.inner)||!delimiter.test(right.inner))ambiguous=true;
  else{requiredArgs=1;body=left.inner+"#1"+right.inner;starBody="\\left"+left.inner+"#1\\right"+right.inner;i=right.end;}
 }else if(ordinaryDecl.has(c.name)){
  if(clean[i]==="["){
   const count=group(clean,i,"[","]");if(!count||!/^[0-4]$/u.test(count.inner.trim()))ambiguous=true;
   if(count){requiredArgs=Number(count.inner.trim())||0;i=ws(clean,count.end);}
   if(clean[i]==="["){const g=group(clean,i,"[","]");if(!g)ambiguous=true;else{optionalDefault=g.inner;requiredArgs--;i=ws(clean,g.end);}}
  }
  const g=group(clean,i);if(!g)ambiguous=true;else{body=g.inner;i=g.end;}
  if(c.name==="DeclareMathOperator"){if(body&&/^[A-Za-z][A-Za-z0-9 -]*(?:\\,[A-Za-z][A-Za-z0-9 -]*)*$/u.test(body)&&body.length<=40)body="\\operatorname"+(clean[c.end]==="*"?"*":"")+"{"+body+"}";else ambiguous=true;}
  if(c.name==="providecommand")ambiguous=true;
 }else if(/DocumentCommand$/u.test(c.name)){
  const spec=group(clean,i);if(!spec)ambiguous=true;
  else{
   const value=spec.inner.trim();displaySig=value;const opt=/^O\s*\{([^{}]*)\}\s*/u.exec(value),rest=opt?value.slice(opt[0].length):value;
   if(/^(?:m\s*){0,4}$/u.test(rest)){requiredArgs=(rest.match(/m/g)??[]).length;if(opt)optionalDefault=opt[1];}else ambiguous=true;
   i=ws(clean,spec.end);
  }
  const g=group(clean,i);if(!g)ambiguous=true;else{body=g.inner;i=g.end;}
  if(c.name==="ProvideDocumentCommand")ambiguous=true;
 }else if(primitiveDecl.has(c.name)){
  const special=/^#1[|/]#2;/u.exec(clean.slice(i));
  const p=special?.[0]??/^(?:#[1-4])*/u.exec(clean.slice(i))![0];i+=p.length;
  if(special){displaySig=p;ambiguous=true;}
  requiredArgs=special?2:p.length/2;for(let j=0;j<requiredArgs;j++)if(p[j*2+1]!==String(j+1))ambiguous=true;
  const g=group(clean,i);if(!g)ambiguous=true;else{body=g.inner;i=g.end;}
  if(c.name!=="def")ambiguous=true;
 }else{
  ambiguous=true;
  const g=group(clean,i);if(g)i=g.end;else{const token=command(clean,i);if(token)i=token.end;}
 }
 if(requiredArgs<0||requiredArgs+(optionalDefault===undefined?0:1)>4)ambiguous=true;
 if(clean.slice(start,i)!==raw.slice(start,i))ambiguous=true;
 return {name:n.name,start,end:i,raw:raw.slice(start,i),requiredArgs,optionalDefault,body,starBody,ambiguous,safeScope,displaySig};
}
function invocation(t:string,clean:string,start:number,name:string,fingerprint:string,sig:Pick<MacroRuleSpec,"requiredArgs"|"optionalDefault">&{starMathTemplate?:string;suggestedMathTemplate?:string},explicitOnly=false):MacroOccurrence{
 const c=command(clean,start);let i=c?.end??start;const args:string[]=[],argRanges:NonNullable<MacroOccurrence["argRanges"]>=[];
 const fallback=()=>({name,start,end:c?.end??start,source:t.slice(start,c?.end??start),args:[],fingerprint,complete:false});
 if(!c||c.name!==name)return fallback();
 const starred=!!sig.starMathTemplate&&clean[i]==="*";if(starred)i++;
 if(sig.optionalDefault!==undefined){const at=explicitOnly?space(clean,i):ws(clean,i);if(clean[at]==="["){const g=group(clean,at,"[","]");if(!g||clean.slice(i,g.end)!==t.slice(i,g.end))return fallback();args.push(t.slice(at+1,g.end-1));argRanges.push({start:at+1,end:g.end-1,explicit:true});i=g.end;}else{if(explicitOnly)return fallback();args.push(sig.optionalDefault);argRanges.push({start:i,end:i,explicit:false});}}
 for(let n=0;n<sig.requiredArgs;n++){
  const at=explicitOnly?space(clean,i):ws(clean,i);if(clean[at]==="{"){const g=group(clean,at);if(!g||clean.slice(i,g.end)!==t.slice(i,g.end))return fallback();args.push(t.slice(at+1,g.end-1));argRanges.push({start:at+1,end:g.end-1,explicit:true});i=g.end;}
  else if(explicitOnly)return fallback();
  else if(/[A-Za-z0-9]/u.test(clean[at]??"")){if(clean.slice(i,at+1)!==t.slice(i,at+1))return fallback();args.push(t[at]);argRanges.push({start:at,end:at+1,explicit:false});i=at+1;}
  else{const tok=command(clean,at);if(!tok||!SYMBOL.has(tok.name)||clean.slice(i,tok.end)!==t.slice(i,tok.end))return fallback();args.push(t.slice(at,tok.end));argRanges.push({start:at,end:tok.end,explicit:false});i=tok.end;}
 }
 if(explicitOnly&&/[{[]/u.test(clean[space(clean,i)]??""))return fallback();
 if(!explicitOnly&&sig.requiredArgs===0&&sig.optionalDefault===undefined&&clean.startsWith("{}",i)&&t.startsWith("{}",i))i+=2;
 return {name,start,end:i,source:t.slice(start,i),args,fingerprint,complete:true,argRanges,...(starred?{starred:true,starMathTemplate:sig.starMathTemplate,defaultMathTemplate:sig.suggestedMathTemplate}:{})};
}
/** Read-only lookup after the global hazard pass proves finite dispatch.
 * Recheck the exact literal declaration, mapping and concrete argument. */
function finiteNamedTextView(t:string,clean:string,call:number,c:MacroCandidate,d:Decl):{occ:MacroOccurrence;preview:MacroPreview}|undefined{
 if(!d.safeScope||d.requiredArgs!==1||d.optionalDefault!==undefined||!d.body||!/^\\newcommand(?![A-Za-z@])/u.test(d.raw))return;
 const direct=/^\\csname\s*([A-Za-z@][A-Za-z0-9@:_-]{0,60})#1\s*\\endcsname$/u.exec(d.body.trim());if(!direct)return;
 const cmd=command(clean,call),at=cmd&&space(clean,cmd.end);if(at===undefined)return;
 const arg=group(clean,at);if(!arg||!/^[A-Za-z0-9_-]{1,40}$/u.test(arg.inner)||clean.slice(call,arg.end)!==t.slice(call,arg.end))return;
 const target=direct[1]+arg.inner,raw=wrapperDiscovery(t);if(raw.uncertain)return;const source=raw.text;
 const doc=source.indexOf("\\begin{document}");if(doc<0||call<doc||d.start>=doc||source.slice(d.start,d.end)!==d.raw)return;
 const named=/\\expandafter\s*\\def\s*\\csname\s*([A-Za-z@][A-Za-z0-9@:_-]{0,63})\s*\\endcsname\s*/gu;
 const matches=[...source.matchAll(named)].filter(m=>m[1]===target);
 if(matches.length!==1||matches[0].index!>=doc)return;
 const m=matches[0],value=group(source,m.index!+m[0].length);
 if(!value||!value.inner.trim()||!plain(value.inner,256)||value.end>doc||source.slice(m.index!,value.end)!==t.slice(m.index!,value.end))return;
 if(new RegExp("\\\\(?:let|futurelet|def|gdef|edef|xdef|newcommand|renewcommand|providecommand|chardef|mathchardef|(?:New|Renew|Declare)CommandCopy)\\s*(?:\\{\\s*)?\\\\"+target+"(?![A-Za-z@])","u").test(source))return;
 const occ:MacroOccurrence={name:c.name,start:call,end:arg.end,source:t.slice(call,arg.end),args:[arg.inner],fingerprint:c.fingerprint,complete:true,argRanges:[{start:at+1,end:arg.end-1,explicit:true}]};
 const text=value.inner;return {occ,preview:{kind:"text",text,segments:[{kind:"literal",text}]}};
}

/** Read key/value arguments only for a narrowly recognized expl3 panel.
 * This is a labelled source-value fallback, not evaluation of key handlers,
 * defaults or token lists. Both explicit keys required; no model or edits. */
function literalKeyPanelView(t:string,clean:string,call:number,c:MacroCandidate,d:Decl):{occ:MacroOccurrence;preview:MacroPreview}|undefined{
 if(!d.body||!/^\\NewDocumentCommand\s*\{\\[A-Za-z]+\}\s*\{m\}/u.test(d.raw)||
 !/^\\group_begin:\\keys_set:nn\{[A-Za-z]+\/[A-Za-z]+\}\{#1\}\\textbf\{\\tl_use:N\\l_tmpa_tl\}:~\\tl_use:N\\l_tmpb_tl\\group_end:$/u.test(d.body.replace(/\s+/gu,'')))return;
 const cmd=command(clean,call),at=cmd&&space(clean,cmd.end);if(at===undefined)return;
 const g=group(clean,at);if(!g||clean.slice(call,g.end)!==t.slice(call,g.end))return;
 const values=new Map<string,{raw:string;start:number;end:number}>();let i=0;
 while(i<g.inner.length){const m=/^\s*(title|note)\s*=\s*/u.exec(g.inner.slice(i));if(!m||values.has(m[1]))return;i+=m[0].length;
  const v=group(g.inner,i);if(!v||/[\\%#$&<>]/u.test(v.inner))return;
  const text=v.inner.replace(/[{}]/gu,'');if(!plain(text))return;values.set(m[1],{raw:v.inner,start:at+1+i+1,end:at+1+v.end-1});i=space(g.inner,v.end);if(i<g.inner.length){if(g.inner[i++]!==',')return;}
 }
 if(values.size!==2)return;
 const valueSegments=(key:string,format?:MacroSegment['format']):MacroSegment[]|undefined=>{
  const v=values.get(key)!,out:MacroSegment[]=[];let p=0;
  while(p<v.raw.length){
   const start=p;let shown:string;
   if(v.raw[p]==='{'){const g=group(v.raw,p);if(!g)return;shown=g.inner.replace(/[{}]/gu,'');p=g.end;}
   else{while(p<v.raw.length&&v.raw[p]!=='{'&&v.raw[p]!=='}')p++;if(p===start)return;shown=v.raw.slice(start,p);}
   if(!plain(shown)||out.length>=128)return;
   if(shown)out.push({kind:'text',text:shown,sourceStart:v.start+start,sourceEnd:v.start+p,...(format?{format}:{})});
  }return out;
 };
 const titles=valueSegments('title','bold'),notes=valueSegments('note');if(!titles||!notes)return;
 const segments:MacroSegment[]=[{kind:'literal',text:'title: '},...titles,{kind:'literal',text:'; note: '},...notes];
 const occ:MacroOccurrence={name:c.name,start:call,end:g.end,source:t.slice(call,g.end),args:[g.inner],fingerprint:c.fingerprint,complete:true,argRanges:[{start:at+1,end:g.end-1,explicit:true}]};
 return {occ,preview:{kind:'structure',text:segments.map(x=>x.text).join(''),segments}};
}
/** Exact literal display-only compatibility forms. No arbitrary execution,
 * no rule activation or editable parameter authority. */
function specialTextView(t:string,clean:string,call:number,c:MacroCandidate,d:Decl,untrusted:Set<string>):{occ:MacroOccurrence;preview:MacroPreview}|undefined{
 if(!d.safeScope||!d.body||!c.defined||untrusted.has(c.name))return;
 const cmd=command(clean,call);if(!cmd)return;let i=cmd.end;
 const segments:MacroSegment[]=[],args:string[]=[],argRanges:NonNullable<MacroOccurrence['argRanges']>=[];
 const add=(text:string,format?:MacroSegment['format'],range?:{start:number;end:number})=>{if(text)segments.push({kind:'text',text,...(format?{format}:{}),...(range?{sourceStart:range.start,sourceEnd:range.end}:{})});};
 const lastRange=()=>argRanges.at(-1);
 const read=(open='{',close='}',optional=false):string|undefined=>{
  const at=space(clean,i);if(clean[at]!==open)return optional?undefined:undefined;
  const g=group(clean,at,open,close);if(!g||clean.slice(i,g.end)!==t.slice(i,g.end)||!plain(g.inner))return;
  i=g.end;args.push(g.inner);argRanges.push({start:at+1,end:g.end-1,explicit:true});return g.inner;
 };
 const safeControls=(...names:string[])=>names.every(n=>!untrusted.has(n));
 if(d.displaySig?.replace(/\s+/gu,'')==='sm'&&/^\\IfBooleanTF\{#1\}\{\\textbf\{#2\}\}\{\\emph\{#2\}\}$/u.test(d.body)&&safeControls('IfBooleanTF','textbf','emph')){
  const star=clean[i]==='*';if(star)i++;const v=read();if(v===undefined)return;add(v,star?'bold':'italic',lastRange());
 }else if(d.displaySig&&/^O\{[^{}]*\}mo$/u.test(d.displaySig.replace(/\s+/gu,''))&&/^\\textbf\{#1\}: #2\\IfValueT\{#3\}\{ \(#3\)\}$/u.test(d.body)&&safeControls('textbf','IfValueT')){
  const def=/^O\s*\{([^{}]*)\}/u.exec(d.displaySig)?.[1];if(def===undefined||!plain(def))return;
  const has=clean[space(clean,i)]==='[',v=has?read('[',']'):def;if(v===undefined)return;add(v,'bold',has?lastRange():undefined);add(': ');const body=read();if(body===undefined)return;add(body,undefined,lastRange());
  if(clean[space(clean,i)]==='['){const opt=read('[',']');if(opt===undefined)return;add(' (');add(opt,undefined,lastRange());add(')');}
 }else if(d.displaySig?.replace(/\s+/gu,'')==='d()m'&&/^\\IfValueT\{#1\}\{\\textit\{#1\}: \}#2$/u.test(d.body)&&safeControls('IfValueT','textit')){
  if(clean[space(clean,i)]==='('){const v=read('(',')');if(v===undefined)return;add(v,'italic',lastRange());add(': ');}
  const body=read();if(body===undefined)return;add(body,undefined,lastRange());
 }else if(d.requiredArgs===1&&d.optionalDefault===undefined&&/^\\(?:newcommand|renewcommand|DeclareRobustCommand)(?![A-Za-z@])/u.test(d.raw)&&/^([\p{L}][\p{L} ]{0,40})~?\\ref\{#1\}$/u.test(d.body)&&safeControls('ref')){
  const prefix=/^([\p{L}][\p{L} ]{0,40})~?\\ref\{#1\}$/u.exec(d.body)![1].trim();
  const label=read();if(label===undefined||! /^(?:[A-Za-z0-9][A-Za-z0-9:._-]{0,127})$/u.test(label))return;
  add(prefix+' ');segments.push({kind:'reference',text:'\\ref{'+label+'}'});
 }else if(d.displaySig==='#1|#2;'&&d.body==='\\textbf{#1}: #2'&&safeControls('textbf')){
  i=space(clean,i); // whitespace terminating the control word is structural, not #1.
  const raw=/^([^|;{}\\%\r\n]+)\|([^|;{}\\%\r\n]+);/u.exec(clean.slice(i,i+MAX_ARG));
  if(!raw||!plain(raw[1])||!plain(raw[2])||clean.slice(i,i+raw[0].length)!==t.slice(i,i+raw[0].length))return;
  const first={start:i,end:i+raw[1].length},second={start:first.end+1,end:first.end+1+raw[2].length};
  // The control-word terminator may be separately locked whitespace; map
  // the exact source slice (including leading/trailing whitespace) only.
  add(raw[1],'bold',first);add(': ');add(raw[2],undefined,second);i+=raw[0].length;
 }else if(/^\\gdef(?![A-Za-z@])/u.test(d.raw)&&d.requiredArgs===0&&labelBody(d.body)){
  add(labelBody(d.body)!);if(clean.startsWith('{}',i))i+=2;
 }else if(d.requiredArgs===0){
  const branch=/^\\if([A-Za-z]{2,40})[ \t]+([^{}\\]+?)\\else[ \t]+([^{}\\]+?)\\fi$/u.exec(d.body);
  if(!branch||!plain(branch[2])||!plain(branch[3]))return;
  const flag=branch[1],before=clean.slice(0,d.start),newif=new RegExp('\\\\newif[ \t]*\\\\if'+flag+'(?![A-Za-z@])','gu'),set=new RegExp('\\\\'+flag+'(true|false)(?![A-Za-z@])','gu');
  const declarations=[...clean.matchAll(newif)],setters=[...clean.matchAll(set)];
  // The exact adjacent top-level lexical newif + setter pair is the only
  // accepted boolean state. No later setter, condition or assignment.
  if(declarations.length!==1||setters.length!==1||declarations[0].index!>=setters[0].index!||setters[0].index!>=d.start||before.slice(declarations[0].index!+declarations[0][0].length,setters[0].index!).trim()||!safeControls('newif'))return;
  add((setters[0][1]==='true'?branch[2]:branch[3]).trim());if(clean.startsWith('{}',i))i+=2;
 }else return;
 if(!segments.length||i<=call||i-call>MAX_ARG||clean.slice(call,i)!==t.slice(call,i))return;
 const occ:MacroOccurrence={name:c.name,start:call,end:i,source:t.slice(call,i),args,fingerprint:c.fingerprint,complete:true,argRanges};
 return {occ,preview:{kind:'text',text:segments.map(x=>x.text).join(''),segments}};
}
function observedShape(text:string,clean:string,start:number):{requiredArgs:number;optional:boolean;valid:boolean}{
 const c=command(clean,start);if(!c)return {requiredArgs:0,optional:false,valid:false};
 let i=c.end,requiredArgs=0,optional=false,valid=true;
 for(let n=0;n<6;n++){
  const k=space(clean,i),ch=clean[k];if(ch!=="{"&&ch!=="[")break;
  if(ch==="["&&(optional||requiredArgs>0)){valid=false;break;}
  const g=group(clean,k,ch,ch==="{"?"}":"]");
  if(!g||clean.slice(i,g.end)!==text.slice(i,g.end)){valid=false;break;}
  if(ch==="[")optional=true;else requiredArgs++;
  i=g.end;if(requiredArgs+(optional?1:0)>4){valid=false;break;}
 }
 return {requiredArgs,optional,valid};
}
type Lex={definitions:Map<string,Decl[]>;calls:{name:string;start:number}[];globalAmbiguous:boolean;generated:Set<string>;clean:string;tainted:Set<string>};
function lex(text:string):Lex{
 const discovery=wrapperDiscovery(text),hazards=analyzeMacroHazards(text),clean=hazards.clean;
 const definitions=new Map<string,Decl[]>(),calls:{name:string;start:number}[]=[],generated=new Set<string>();
 const groupStack:number[]=[];
 let globalAmbiguous=discovery.uncertain||hazards.globalUnsafe,depth=0,conditional=0,groups=0,body=false,overflow=false;
 const dynamic=/^(?:catcode|csname|endcsname|expandafter|scantokens|directlua|ExplSyntaxOn|@namedef|afterassignment|aftergroup|string|meaning|noexpand|unexpanded|detokenize|globaldefs)$/u;
 for(let i=0;i<clean.length;){
  const ch=clean[i];if(ch==="{"){depth++;groupStack.push(i);i++;continue;}if(ch==="}"){depth--;groupStack.pop();if(depth<0)globalAmbiguous=true;i++;continue;}
  if(ch!=="\\"){i++;continue;}
  const c=command(clean,i);if(!c){i++;continue;}const start=i;i=c.end;
  if(dynamic.test(c.name)){continue;}
  if(c.name==="begin"&&/^[ \t]*\{document\}/u.test(clean.slice(i,i+20)))body=true;
  if(c.name==="newif"){
   const n=command(clean,ws(clean,i));if(!n||!/^if[A-Za-z]{2,64}$/u.test(n.name)||/^(?:iftrue|iffalse|ifnum|ifdim|ifcase|ifdefined|ifcsname|ifodd|ifcat|ifvmode|ifhmode|ifmmode|ifinner|ifvoid|ifhbox|ifvbox|ifeof)$/u.test(n.name)||depth||conditional||groups||body){globalAmbiguous=true;continue;}
   const suffix=n.name.slice(2);for(const k of [n.name,suffix+"true",suffix+"false"]){if(generated.has(k))globalAmbiguous=true;generated.add(k);}i=n.end;continue;
  }
  if(/^if[A-Za-z@]*$/u.test(c.name)){conditional++;continue;}if(c.name==="fi"){if(--conditional<0)globalAmbiguous=true;continue;}
  if(c.name==="begingroup"||c.name==="bgroup"){groups++;continue;}if(c.name==="endgroup"||c.name==="egroup"){if(--groups<0)globalAmbiguous=true;continue;}
  if(["newtheorem","newenvironment","renewenvironment","NewDocumentEnvironment","RenewDocumentEnvironment","ProvideDocumentEnvironment","DeclareDocumentEnvironment"].includes(c.name)){
   let at=ws(clean,i);if(clean[at]==="*")at=ws(clean,at+1);const g=group(clean,at);
   if(g&&NAME.test(g.inner)){generated.add(g.inner);generated.add("end"+g.inner);i=g.end;}else globalAmbiguous=true;
   continue;
  }
  if(ordinaryDecl.has(c.name)||primitiveDecl.has(c.name)||otherDecl.has(c.name)){
   const d=declaration(clean,text,start,c,depth===0&&conditional===0&&groups===0&&!body);
   if(!d){globalAmbiguous=true;continue;}
   if(depth===1&&body&&!conditional&&!groups&&d.requiredArgs===0&&d.optionalDefault===undefined&&labelBody(d.body)){
    const at=groupStack[0],before=clean.slice(0,at);const g=group(clean,at);
    if(g&&/[.!?。！？][ \t\r\n]*$/u.test(before))d.localScope={start:at,end:g.end};
   }
   const list=definitions.get(d.name)??[];list.push(d);definitions.set(d.name,list);i=Math.max(i,d.end);
   if(definitions.size>MAX_CANDIDATES){overflow=true;break;}
   if(hazards.tainted.has(d.name))d.ambiguous=true;
   continue;
  }
  if(NAME.test(c.name)&&!unsafeControl(c.name)&&!generated.has(c.name)){
   if(calls.length>=MAX_OCCURRENCES){overflow=true;break;}
   calls.push({name:c.name,start});
  }
 }
 if(depth!==0||conditional!==0||groups!==0||overflow)globalAmbiguous=true;
 if(discovery.literals.size&&([...definitions.keys()].some(n=>["begin","end","verb","lstinline",...discovery.literals].includes(n)||n.startsWith("end")&&discovery.literals.has(n.slice(3)))||/\\(?:lstset|setminted|fvset|AddToHook|AtBeginEnvironment|AtEndEnvironment)(?![A-Za-z@])/u.test(clean)||[...discovery.literals].some(n=>generated.has(n))))globalAmbiguous=true;
 if([...generated].some(n=>definitions.has(n))||generated.size&&definitions.has("newif"))globalAmbiguous=true;
 for(const d of hazards.declarations)if(hazards.tainted.has(d.name)&&!definitions.has(d.name)){definitions.set(d.name,[{name:d.name,start:d.start,end:d.end,raw:text.slice(d.start,d.end),requiredArgs:Math.max(0,d.required),optionalDefault:d.optionalDefault,body:d.body,ambiguous:true}]);}
 return {definitions,calls,globalAmbiguous,generated,clean,tainted:hazards.tainted};
}
function textProof(body:string,n:number):number[]|undefined{
 // Only explicit literal typography calls. Ordinary prose, identity macros,
 // hidden arguments and custom nested macros cannot authorize text writeback.
 const args:number[]=[];
 const remaining=body.replace(/\\(?:(?:textbf|textit|textup|emph|underline|texttt)\{#([1-4])\}|(?:textcolor|colorbox)\{[A-Za-z][A-Za-z0-9!.-]{0,39}\}\{#([1-4])\})/gu,(_,i,j)=>{args.push(Number(i??j));return "";});
 if(!args.length||args.length!==new Set(args).size||args.length!==n||args.some(i=>i>n)||!plain(remaining)||remaining.includes("#"))return;
 return args;
}
/** Read-only lexical scan, bounded and conservative. Context is host-supplied
 * verified project declaration input, never a user rule or model output. */
export function scanMacroCompatibility(text:string,declarationContext?:string):MacroScan{
 if(typeof text!=="string"||text.length>MAX_SOURCE||declarationContext!==undefined&&declarationContext.length>MAX_SOURCE)return {text:"",candidates:[],occurrences:[]};
 const local=lex(text),ctx=declarationContext!==undefined&&declarationContext!==text?lex(declarationContext):undefined;
 const definitions=new Map(ctx?.definitions??local.definitions);
 // A conflicting local declaration cannot be silently overridden by context.
 if(ctx)for(const [name,ds] of local.definitions){
  const old=[...definitions.get(name)??[]],used=new Set<number>();
  for(const d of ds){
   const match=old.findIndex((other,i)=>!used.has(i)&&other.raw===d.raw&&other.body===d.body&&other.requiredArgs===d.requiredArgs&&other.optionalDefault===d.optionalDefault);
   if(match>=0){used.add(match);if(d.ambiguous)old[match]={...old[match],ambiguous:true};}
   else{used.add(old.length);old.push({...d,ambiguous:true});}
  }
  definitions.set(name,old);
 }
 const globalAmbiguous=local.globalAmbiguous||!!ctx?.globalAmbiguous;
 const generated=new Set([...local.generated,...ctx?.generated??[]]),tainted=new Set([...local.tainted,...ctx?.tainted??[]]);
 const names=new Set<string>();for(const n of definitions.keys())if(!unsafeControl(n)&&!generated.has(n))names.add(n);
 const nativeText=new Set(["LaTeX","TeX","LaTeXe","textbackslash","textasciitilde","textemdash","textendash","textellipsis","nolinkurl","path"]);
 for(const c of local.calls)if(names.size<MAX_CANDIDATES&&!generated.has(c.name)&&(!nativeText.has(c.name)||definitions.has(c.name)||tainted.has(c.name)))names.add(c.name);
 const candidates:MacroCandidate[]=[],occurrences:MacroOccurrence[]=[],byName=new Map<string,MacroCandidate>(),plans=new Map<string,SegmentPlan[]>(),displayOnlyPlans=new Set<string>(),labels=new Map<string,string>();
 for(const name of [...names].slice(0,MAX_CANDIDATES)){
  const ds=definitions.get(name)??[],d=ds[0];
  const dependencies=d?.body?[...d.body.matchAll(/\\([A-Za-z@]+)/gu)].map(m=>m[1]):[];
  const arityCount=d?d.requiredArgs+(d.optionalDefault===undefined?0:1):0;
  const plan=d?.body===undefined?undefined:literalPlan(d.body,arityCount);
  const proof=d?.body?textProof(d.body,arityCount):undefined;
  const shapes=d?[]:local.calls.filter(o=>o.name===name).map(o=>observedShape(text,local.clean,o.start));
  const distinct=[...new Set(shapes.map(x=>JSON.stringify(x)))].sort();
  const observed=shapes[0];
  const ambiguous=globalAmbiguous||tainted.has(name)||(!d&&(distinct.length!==1||!observed?.valid))||ds.length>1||!!d?.ambiguous||dependencies.some(n=>definitions.has(n)||generated.has(n)||tainted.has(n)||dangerous.test(n)&&!((proof||plan)&&["textcolor","colorbox"].includes(n)));
  const fingerprint=hash(["macro-compatibility-v1",name,ds.map(x=>[x.raw,x.requiredArgs,x.optionalDefault??null,x.ambiguous]),distinct,ambiguous]);
  const c:MacroCandidate={name,fingerprint,defined:!!d,ambiguous,requiredArgs:d?.requiredArgs??observed?.requiredArgs??0,occurrenceCount:0};
  if(!d)c.observedOptional=observed?.optional??false;
  if(d?.optionalDefault!==undefined)c.optionalDefault=d.optionalDefault;
  if(d)c.declaration=d.raw.slice(0,512);
  if(ambiguous)c.reason="Ambiguous, scoped, repeated, dynamic or dependent definition; raw preview only.";
  const n=c.requiredArgs+(c.optionalDefault===undefined?0:1);
  if(!ambiguous&&d?.body!==undefined){

   const pureMath=!!d.body&&templateSafe(d.body,n)&&/[+\-=^_*/]|\\(?:times|cdot|pm|mp|le|leq|ge|geq|ne|neq)(?![A-Za-z@])/u.test(d.body)&&!plan?.some(p=>p.wrapped||p.kind==="math");
   if(d.starBody&&templateSafe(d.body,n)&&templateSafe(d.starBody,n)){c.suggestedCategory="math";c.suggestedMathTemplate=normalize(d.body);c.starMathTemplate=normalize(d.starBody);}
   else if(plan&&n>0&&!pureMath){plans.set(name,plan);const args=plan.filter(p=>p.kind==="text"&&p.argumentIndex!==undefined).map(p=>p.argumentIndex!);
    const wrapped=plan.filter(p=>p.kind==="text"&&p.wrapped&&p.argumentIndex!==undefined).map(p=>p.argumentIndex!);
    if(args.length){c.suggestedCategory=wrapped.length?"text-format":"text";c.suggestedTextArgs=args;c.provenTextArgs=wrapped;}
   }else if(proof){c.suggestedCategory="text-format";c.suggestedTextArgs=proof;c.provenTextArgs=proof;}
   else if(n===0&&(d.body===""||d.body==="\\relax"))c.suggestedCategory="layout";
   else if(n===0&&labelBody(d.body)){c.suggestedCategory="text";c.suggestedLabel=labelBody(d.body);}
   else if(templateSafe(d.body,n)&&(c.optionalDefault===undefined||mathSafe(c.optionalDefault))){
    c.suggestedCategory="math";c.suggestedMathTemplate=normalize(d.body);
   }
  }
  if(!globalAmbiguous&&!tainted.has(name)&&ds.length===1&&d?.safeScope&&/^\\providecommand(?![A-Za-z@])/u.test(d.raw)&&d.requiredArgs===1&&d.optionalDefault===undefined&&plan?.length===1&&plan[0].kind==="text"&&plan[0].argumentIndex===1&&dependencies.every(n=>!definitions.has(n)&&!generated.has(n)&&!tainted.has(n))){plans.set(name,plan);displayOnlyPlans.add(name);}
  if(!globalAmbiguous&&!tainted.has(name)&&!generated.has(name)&&ds.length>1){
   const localDefs=local.definitions.get(name)??[];
   // Scope offsets must be from this exact local input, not a flattened project context.
   const scopeDefs=ctx?(localDefs.length===ds.length&&localDefs.every((x,i)=>x.raw===ds[i]?.raw)?localDefs:[]):ds;
   const globals=scopeDefs.filter(x=>!x.ambiguous),locals=scopeDefs.filter(x=>x.ambiguous);
   if(globals.length===1&&globals[0].requiredArgs===0&&globals[0].optionalDefault===undefined&&labelBody(globals[0].body)&&locals.every(x=>x.localScope&&x.requiredArgs===0&&x.optionalDefault===undefined&&labelBody(x.body))){
    for(const call of local.calls.filter(x=>x.name===name)){const scopes=locals.filter(x=>x.localScope!.start<call.start&&x.localScope!.end>call.start);const effective=scopes.length===1&&scopes[0].end<=call.start?scopes[0]:scopes.length===0?globals[0]:undefined;
     if(effective)labels.set(occurrenceKey(name,call.start),labelBody(effective.body)!);
    }
   }
  }
  candidates.push(c);byName.set(name,c);
 }
 const special=new Map<string,{occ:MacroOccurrence;preview:MacroPreview}>();
 for(const call of local.calls){const c=byName.get(call.name);if(!c)continue;c.occurrenceCount++;
  const ds=definitions.get(c.name)??[];
  if(!globalAmbiguous&&ds.length===1){const unsafe=new Set([...definitions.keys(),...generated,...tainted]);unsafe.delete(c.name);const v=(ds[0].safeScope&&!tainted.has(c.name)?specialTextView(text,local.clean,call.start,c,ds[0],unsafe):undefined)??literalKeyPanelView(text,local.clean,call.start,c,ds[0])??finiteNamedTextView(text,local.clean,call.start,c,ds[0]);if(v){special.set(occurrenceKey(c.name,call.start),v);occurrences.push(v.occ);continue;}}
  const shape=c.defined?undefined:observedShape(text,local.clean,call.start);
  const sig=shape?.valid?{requiredArgs:shape.requiredArgs,...(shape.optional?{optionalDefault:""}:{})}:c;
  occurrences.push(invocation(text,local.clean,call.start,c.name,c.fingerprint,sig,!c.defined));
 }
 const scan={text,candidates,occurrences};scanState.set(scan,{clean:local.clean,sourceHash:hash(text),byName,occurrenceKeys:new Set(occurrences.map(o=>occurrenceKey(o.name,o.start))),plans,displayOnlyPlans,labels,special,untrusted:new Set([...definitions.keys(),...generated,...tainted])});return scan;
}
export function validateMacroRule(candidate:MacroCandidate,spec:MacroRuleSpec):MacroRule{
 if(!candidate||unsafeControl(candidate.name)||!/^([a-f0-9]{64})$/u.test(candidate.fingerprint)||!spec||!["math","text-format","text","layout","structure"].includes(spec.category))fail("Invalid macro rule.");
 if(!Number.isInteger(spec.requiredArgs)||spec.requiredArgs<0||arity(spec)>4||spec.optionalDefault!==undefined&&(typeof spec.optionalDefault!=="string"||spec.optionalDefault.length>128))fail("Invalid macro signature.");
 if(candidate.defined&&(candidate.requiredArgs!==spec.requiredArgs||candidate.optionalDefault!==spec.optionalDefault))fail("Declared signature changed.");
 if(!candidate.defined&&(candidate.requiredArgs!==spec.requiredArgs||!!candidate.observedOptional!==(spec.optionalDefault!==undefined)))fail("Explicit observed signature changed.");
 if(candidate.ambiguous&&spec.category!=="structure")fail("Ambiguous macro can only use raw structure preview.");
 const n=arity(spec);
 if(spec.optionalDefault!==undefined&&(spec.category==="math"?!mathSafe(spec.optionalDefault):!plain(spec.optionalDefault,128)))fail("Unsafe optional default.");
 const result:MacroRule={name:candidate.name,fingerprint:candidate.fingerprint,category:spec.category,requiredArgs:spec.requiredArgs};
 if(spec.optionalDefault!==undefined)result.optionalDefault=spec.optionalDefault;
 if(spec.category==="math"){
  if(typeof spec.mathTemplate!=="string"||!templateSafe(spec.mathTemplate,n))fail("Unsafe or incomplete math template.");
  result.mathTemplate=normalize(spec.mathTemplate);
 }else if(spec.category==="text"||spec.category==="text-format"){
  const zeroText=n===0&&spec.category==="text"&&typeof spec.label==="string"&&spec.label.trim().length>0&&plain(spec.label,80);
  const args=spec.textArgs===undefined&&zeroText?[]:spec.textArgs;
  if(!Array.isArray(args)||(!args.length&&!zeroText)||args.length>4||new Set(args).size!==args.length||args.some(x=>!Number.isInteger(x)||x<1||x>n))fail("Select valid plain-text arguments.");
  result.textArgs=[...args];
 }
 if(spec.label!==undefined){if(typeof spec.label!=="string"||!plain(spec.label,80))fail("Unsafe label.");result.label=spec.label;}
 return Object.freeze(result);
}
export function matchingMacroRule(candidate:MacroCandidate,rule:MacroRule):boolean{
 if(candidate.name!==rule?.name||candidate.fingerprint!==rule?.fingerprint)return false;
 try{validateMacroRule(candidate,rule);return true;}catch{return false;}
}
export function occurrenceAt(scan:MacroScan,start:number,rule:MacroRule):MacroOccurrence|undefined{
 const state=scanState.get(scan);
 const c=state?state.byName.get(rule.name):scan.candidates.find(c=>c.name===rule.name);
 if(!c||!matchingMacroRule(c,rule)||!(state?state.occurrenceKeys.has(occurrenceKey(rule.name,start)):scan.occurrences.some(o=>o.start===start&&o.name===rule.name)))return undefined;
 return invocation(scan.text,state?.clean??wrapperDiscovery(scan.text).text,start,c.name,c.fingerprint,{...rule,starMathTemplate:c.starMathTemplate,suggestedMathTemplate:c.suggestedMathTemplate},!c.defined);
}
type SegmentPlan={kind:"text"|"math"|"literal";text?:string;argumentIndex?:number;format?:"bold"|"italic"|"code"|"underline";wrapped?:boolean};
function literalPlan(body:string,n:number):SegmentPlan[]|undefined{
 const out:SegmentPlan[]=[],seen:number[]=[];let i=0;
 const raised=/^\\raisebox\{[+-]?(?:\d+(?:\.\d+)?|\.\d+)(?:pt|mm|cm|in|em|ex)\}\{#1\}$/u.test(body);if(raised&&n===1)return [{kind:"text",argumentIndex:1}];
 const formats:Record<string,MacroSegment["format"]>={textbf:"bold",textit:"italic",emph:"italic",texttt:"code",underline:"underline"};
 while(i<body.length){
  const tail=body.slice(i);
  let m=/^\\(textbf|textit|textup|emph|underline|texttt)\{#([1-4])\}/u.exec(tail);
  if(m){const arg=Number(m[2]);seen.push(arg);out.push({kind:"text",argumentIndex:arg,format:formats[m[1]],wrapped:true});i+=m[0].length;continue;}
  m=/^\\(?:textcolor|colorbox)\{[A-Za-z][A-Za-z0-9!.-]{0,39}\}\{#([1-4])\}/u.exec(tail);
  if(m){const arg=Number(m[1]);seen.push(arg);out.push({kind:"text",argumentIndex:arg,wrapped:true});i+=m[0].length;continue;}
  m=/^(?:\$#([1-4])\$|\\\(#([1-4])\\\))/u.exec(tail);
  if(m){const arg=Number(m[1]??m[2]);seen.push(arg);out.push({kind:"math",argumentIndex:arg});i+=m[0].length;continue;}
  m=/^#([1-4])/u.exec(tail);
  if(m){const arg=Number(m[1]);seen.push(arg);out.push({kind:"text",argumentIndex:arg});i+=m[0].length;continue;}
  const literal=/^[^\\#$]+/u.exec(tail)?.[0];
  if(!literal||!plain(literal,512))return;
  out.push({kind:"literal",text:literal});i+=literal.length;
 }
 if(seen.length!==n||new Set(seen).size!==n||seen.some(x=>x<1||x>n)||!out.length)return;
 return out;
}
function labelBody(body:string|undefined):string|undefined{
 if(body&&plain(body,80)&&/^[\p{L}][\p{L} \-]{1,79}$/u.test(body))return body;
 const wrapped=body&&/^\\(?:textbf|textit|textup|emph)\{([^{}]+)\}$/u.exec(body);
 return wrapped&&plain(wrapped[1],80)?wrapped[1]:undefined;
}
/** Exact read-only inline projection of independently proven static syntax.
 * No rule activation, API, source mapping/write authority or guessed names. */
function automaticMathRules(scan:MacroScan):MacroRule[]{
 const state=scanState.get(scan);if(!state)return [];
 return state.autoMathRules??(state.autoMathRules=scan.candidates.flatMap(c=>{
  if(c.ambiguous||c.suggestedCategory!=="math"||!c.suggestedMathTemplate)return [];
  try{return [validateMacroRule(c,{category:"math",requiredArgs:c.requiredArgs,optionalDefault:c.optionalDefault,mathTemplate:c.suggestedMathTemplate})];}catch{return [];}
 }));
}
/** Display-only split of an already proven text argument. The slices are
 * exact source-relative ranges, and deliberately carry no whole-argument
 * edit/translation identity. Unsupported syntax aborts the entire preview. */
function richTextSegments(scan:MacroScan,arg:string,offset:number,format:MacroSegment["format"],depth=0):MacroSegment[]|undefined{
 const state=scanState.get(scan);if(!state||depth>8||arg.length>MAX_ARG)return;
 const out:MacroSegment[]=[];let i=0;
 const formats:Record<string,MacroSegment["format"]>={textbf:"bold",textit:"italic",emph:"italic",texttt:"code",underline:"underline",textup:undefined};
 function emit(kind:MacroSegment["kind"],text:string,start:number,end:number,f=format){if(text)out.push({kind,text,sourceStart:offset+start,sourceEnd:offset+end,...(f?{format:f}:{})});}
 while(i<arg.length){
  if(out.length>128)return;
  const a=i,open=arg[i]==="$"?"$":arg.startsWith("\\(",i)?"\\(":undefined;
  if(open){
   if(arg.startsWith("$$",i))return;
   const close=open==="$"?"$":"\\)";let j=i+open.length;
   while(j<arg.length&&!arg.startsWith(close,j)){if(arg[j]==="\\"){const c=command(arg,j);if(!c)return;j=c.end;}else j++;}
   if(j>=arg.length)return;
   const raw=arg.slice(i+open.length,j),tex=projectMacroMath(raw,scan,automaticMathRules(scan));
   if(!mathSafe(tex))return;
   i=j+close.length;emit("math",normalize(tex),a,i);continue;
  }
  if(arg[i]==="\\"){
   const c=command(arg,i);if(!c)return;
   if(["_","%","#","$","&","{","}"].includes(c.name)){i=c.end;emit("text",c.name,a,i);continue;}
   let nestedFormat:MacroSegment["format"]=format;
   if(Object.hasOwn(formats,c.name)){if(state.untrusted.has(c.name))return;nestedFormat=formats[c.name]??format;}
   else{
    const candidate=state.byName.get(c.name),plan=state.plans?.get(c.name);
    if(!candidate?.defined||candidate.ambiguous&&!state.displayOnlyPlans?.has(c.name)||candidate.requiredArgs!==1||candidate.optionalDefault!==undefined||plan?.length!==1||plan[0].kind!=="text")return;
    nestedFormat=plan[0].format??format;
   }
   const at=ws(arg,c.end),g=group(arg,at);if(!g)return;
   const parts=richTextSegments(scan,g.inner,offset+at+1,nestedFormat,depth+1);if(!parts)return;
   out.push(...parts);i=g.end;continue;
  }
  while(i<arg.length&&arg[i]!=="$"&&arg[i]!=="\\")i++;
  const t=arg.slice(a,i);if(!plain(t))return;emit("text",t,a,i);
 }
 return out.length?out:undefined;
}
export function autoMacroPreview(scan:MacroScan,occ:MacroOccurrence):MacroPreview|undefined{
 const state=scanState.get(scan),c=state?.byName.get(occ.name);
 if(!state||!c||!state.occurrenceKeys.has(occurrenceKey(c.name,occ.start)))return;
 const special=state.special?.get(occurrenceKey(c.name,occ.start));
 if(special&&special.occ.source===occ.source&&special.occ.end===occ.end&&special.occ.fingerprint===occ.fingerprint)return special.preview;
 const exact=invocation(scan.text,state.clean,occ.start,c.name,c.fingerprint,c);
 if(!exact.complete||exact.end!==occ.end||exact.source!==occ.source)return;
 const localLabel=state.labels?.get(occurrenceKey(c.name,occ.start));
 if(localLabel!==undefined)return {kind:"text",text:localLabel,segments:[{kind:"literal",text:localLabel}]};
 if(!c.defined||c.ambiguous&&!state.displayOnlyPlans?.has(c.name))return;
 const plan=state.plans?.get(c.name);
 if(plan){
  const segments:MacroSegment[]=[];
  const identityMath=plan.length===1&&plan[0].kind==="text"&&!plan[0].wrapped&&canonicalMathContext(scan,exact);
  for(const piece of plan){
   if(piece.kind==="literal"){segments.push({kind:"literal",text:piece.text??""});continue;}
   const arg=exact.args[(piece.argumentIndex??0)-1],kind=identityMath?"math":piece.kind;
   if(typeof arg!=="string")return;
   if(kind==="text"&&!plain(arg)){
    const range=exact.argRanges?.[(piece.argumentIndex??0)-1];if(!range?.explicit)return;
    const rich=richTextSegments(scan,arg,range.start,piece.format);if(!rich)return;
    segments.push(...rich);continue;
   }
   if(kind==="math"&&!mathSafe(arg)){
    const tex=projectMacroMath(arg,scan,automaticMathRules(scan));if(!mathSafe(tex))return;
    segments.push({kind,text:normalize(tex),argumentIndex:piece.argumentIndex,...(piece.format?{format:piece.format}:{})});continue;
   }
   segments.push({kind,text:kind==="math"?normalize(arg):arg,argumentIndex:piece.argumentIndex,...(piece.format?{format:piece.format}:{})});
  }
  const kind=segments.every(x=>x.kind==="math")?"math":segments.some(x=>x.kind==="math")?"structure":"text";
  return {kind,text:segments.map(x=>x.text).join(""),segments};
 }
 if(c.suggestedCategory==="math"&&c.suggestedMathTemplate){
  const rule=validateMacroRule(c,{category:"math",requiredArgs:c.requiredArgs,optionalDefault:c.optionalDefault,mathTemplate:c.suggestedMathTemplate});
  const all=state.autoMathRules??(state.autoMathRules=scan.candidates.flatMap(c=>{if(c.ambiguous||c.suggestedCategory!=="math"||!c.suggestedMathTemplate)return [];try{return [validateMacroRule(c,{category:"math",requiredArgs:c.requiredArgs,optionalDefault:c.optionalDefault,mathTemplate:c.suggestedMathTemplate})];}catch{return [];}}));
  const effective=exact.starred&&exact.starMathTemplate?{...rule,mathTemplate:exact.starMathTemplate}:rule;
  const v=mathReplacement(effective,exact.args.map(a=>projectMacroMath(a,scan,all)));if(v!==undefined)return {kind:"math",text:v,segments:[{kind:"math",text:v}]};
 }
 if(c.suggestedCategory==="text"&&c.suggestedLabel!==undefined)return {kind:"text",text:c.suggestedLabel,segments:[{kind:"literal",text:c.suggestedLabel}]};
 return;
}
function mathReplacement(rule:MacroRule,args:string[]):string|undefined{
 if(rule.category!=="math"||!rule.mathTemplate||args.length!==arity(rule)||args.some(arg=>!mathSafe(arg)))return;
 const template=rule.mathTemplate;if(!templateSafe(template,args.length))return;
 const output="{"+template.replace(/#([1-4])/gu,(_,n)=>"{"+args[Number(n)-1]+"}")+"}";
 return mathSafe(output)?normalize(output):undefined;
}
export function previewMacroOccurrence(occ:MacroOccurrence,rule:MacroRule):MacroPreview{
 if(!occ.complete||occ.name!==rule.name||occ.fingerprint!==rule.fingerprint)return {kind:"raw",text:occ.source};
 if(rule.category==="structure")return {kind:"structure",text:rule.label&&plain(rule.label,80)?rule.label+"\n"+occ.source:occ.source};
 if(rule.category==="layout")return {kind:"hidden",text:""};
 if(rule.category==="math"){if(occ.starred&&rule.mathTemplate!==occ.defaultMathTemplate)return {kind:"raw",text:occ.source};const effective=occ.starred&&occ.starMathTemplate?{...rule,mathTemplate:occ.starMathTemplate}:rule;const m=mathReplacement(effective,occ.args);return m===undefined?{kind:"raw",text:occ.source}:{kind:"math",text:m};}
 const args=(rule.textArgs??[]).map(n=>occ.args[n-1]);
 if(!args.length&&rule.category==="text"&&rule.label&&plain(rule.label,80))return {kind:"text",text:rule.label,textArgs:[]};
 if(!args.length||args.some(a=>typeof a!=="string"||!plain(a)))return {kind:"raw",text:occ.source};
 return {kind:"text",text:[rule.label,...args].filter(Boolean).join(" "),textArgs:args};
}
export function projectMacroMath(text:string,scan:MacroScan,matchingRules:readonly MacroRule[]):string{
 if(typeof text!=="string"||text.length>MAX_PROJECTION)return text;
 const rules=new Map<string,{rule:MacroRule;explicitOnly:boolean;candidate:MacroCandidate}>();for(const rule of matchingRules){const c=scan.candidates.find(c=>matchingMacroRule(c,rule));if(c&&rule.category==="math")rules.set(rule.name,{rule:validateMacroRule(c,rule),explicitOnly:!c.defined,candidate:c});}
 function project(t:string,depth:number):string{
  if(depth>12)return t;const clean=wrapperDiscovery(t);if(clean.uncertain)return t;
  let out="",i=0;
  while(i<t.length){
   if(clean.text[i]!=="\\"){out+=t[i++];continue;}
   const c=command(clean.text,i);if(!c){out+=t[i++];continue;}
   const r=rules.get(c.name);
   if(r){const {rule,explicitOnly,candidate}=r;const occ=invocation(t,clean.text,i,c.name,rule.fingerprint,{...rule,starMathTemplate:candidate.starMathTemplate,suggestedMathTemplate:candidate.suggestedMathTemplate},explicitOnly);if(occ.complete&&(!occ.starred||rule.mathTemplate===occ.defaultMathTemplate)){const args=occ.args.map(arg=>project(arg,depth+1));const replacement=mathReplacement(occ.starred&&occ.starMathTemplate?{...rule,mathTemplate:occ.starMathTemplate}:rule,args);if(replacement!==undefined){out+=replacement;i=occ.end;if(out.length>MAX_PROJECTION)return t;continue;}}}
   out+=t.slice(i,c.end);i=c.end;if(out.length>MAX_PROJECTION)return t;
  }
  return out;
 }
 return project(text,0);
}
interface CanonicalMathRange {start:number;end:number;raw:string}
function mathRange(start:number,raw:string):CanonicalMathRange|undefined{
 let a=0,b=raw.length;
 if(raw.startsWith("$$")&&raw.endsWith("$$")){a=2;b-=2;}
 else if(raw.startsWith("$")&&raw.endsWith("$")&&!raw.startsWith("$$")){a=1;b--;}
 else if(raw.startsWith("\\(")&&raw.endsWith("\\)")){a=2;b-=2;}
 else if(raw.startsWith("\\[")&&raw.endsWith("\\]")){a=2;b-=2;}
 else{
  const open=/^\\begin[ \t]*\{(equation\*?|align\*?|gather\*?|multline\*?|flalign\*?|eqnarray\*?|displaymath|math|alignat\*?|aligned|alignedat|gathered|split)\}/u.exec(raw);
  if(!open)return undefined;
  const close="\\end{"+open[1]+"}";
  if(!raw.endsWith(close))return undefined;
  a=open[0].length;b-=close.length;
  if(["aligned","alignedat","gathered"].includes(open[1])&&raw[ws(raw,a)]==="["){const opt=group(raw,ws(raw,a),"[","]");if(!opt||!/^[tbc]$/u.test(opt.inner))return undefined;a=opt.end;}
  // alignat arguments are structural, not formula kernels.
  if(open[1].startsWith("alignat")||open[1]==="alignedat"){const g=group(raw,ws(raw,a));if(!g||!/^[0-9]+$/u.test(g.inner.trim()))return undefined;a=g.end;}
 }
 return b>a?{start:start+a,end:start+b,raw:raw.slice(a,b)}:undefined;
}
function canonicalMathContext(scan:MacroScan,occ:MacroOccurrence):boolean{
 const state=scanState.get(scan);
 let ranges=state?.mathRanges;
 if(!ranges){
  ranges=[];
  try{
   for(const block of parseSource(scan.text,"file:///macro-compatibility-proof.tex")){
    if(block.kind==="math"&&block.reason==="Display math"){
     const r=mathRange(block.start,block.source);if(r)ranges.push(r);
    }
    for(const atom of block.atoms)if(atom.kind==="math"){
     const r=mathRange(atom.start,atom.text);if(r)ranges.push(r);
    }
   }
  }catch{return false;}
  if(state)state.mathRanges=ranges;
 }
 const containing=ranges.filter(r=>r.start<=occ.start&&r.end>=occ.end&&scan.text.slice(r.start,r.end)===r.raw);
 if(containing.length!==1)return false;
 const r=containing[0],start=occ.start-r.start,end=occ.end-r.start;
 const raw=r.raw;
 // A math atom can contain reference metadata or an explicit switch to
 // text mode. These argument ranges are never arithmetic write authority.
 const protectedArgs=new Set("text mbox hbox textbf textit textnormal textsf texttt textup emph operatorname label tag ref eqref pageref autoref cref Cref cite citep citet href url texorpdfstring footnote ensuremath phantom hphantom vphantom".split(" "));
 for(let i=0;i<start;){
  if(raw[i]!=="\\"){i++;continue;}const c=command(raw,i);if(!c){i++;continue;}i=c.end;
  if(!protectedArgs.has(c.name))continue;
  let j=ws(raw,i);if(raw[j]==="*")j=ws(raw,j+1);
  for(let k=0;k<2&&raw[j]==="[";k++){const opt=group(raw,j,"[","]");if(!opt)return false;if(j<end&&opt.end>start)return false;j=ws(raw,opt.end);}
  const count=["href","texorpdfstring"].includes(c.name)?2:1;
  for(let k=0;k<count;k++){
   const g=group(raw,j);if(!g)return false;
   if(j<end&&g.end>start)return false;
   j=ws(raw,g.end);
  }
 }
 return true;
}
function staticArithmeticProof(c:MacroCandidate):boolean{
 const t=c.suggestedMathTemplate,n=c.requiredArgs+(c.optionalDefault===undefined?0:1);
 if(!t||n===0||!templateSafe(t,n)||/\\(?:text|operatorname)(?![A-Za-z@])/u.test(t)||!/[+\-=^_*/]|\\(?:times|cdot|pm|mp|le|leq|ge|geq|ne|neq)(?![A-Za-z@])/u.test(t))return false;
 const params=[...t.matchAll(/#([1-4])/gu)].map(m=>Number(m[1]));
 return params.length===n&&new Set(params).size===n;
}
function independentKind(c:MacroCandidate,index:number,arithmeticContext=false):"text"|"math"|undefined{
 if(!c.defined||c.ambiguous)return;
 if(c.suggestedCategory==="text-format"&&(c.provenTextArgs??c.suggestedTextArgs)?.includes(index))return "text";
 // Require an actual math-specific literal template, not merely identity or
 // plain text. User preview approval is never semantic writeback authority.
 const template=c.suggestedMathTemplate;
 if(template&&!template.includes("\\text{")){
  const spans:Array<{start:number;end:number}>=[];
  for(const m of template.matchAll(/\\(?:mathbf|mathbb|mathcal|mathrm|mathit|mathsf|mathtt|mathfrak|mathnormal|boldsymbol|hat|widehat|bar|overline|tilde|widetilde|vec|dot|ddot|frac|dfrac|tfrac|sqrt|operatorname)(?![A-Za-z@])/gu)){
   let i=ws(template,m.index!+m[0].length);
   if(m[0]==="\\sqrt"&&template[i]==="["){const opt=group(template,i,"[","]");if(opt)i=ws(template,opt.end);}
   const count=TWO.has(m[0].slice(1))?2:1;
   for(let j=0;j<count;j++){const g=group(template,i);if(!g)break;spans.push({start:i+1,end:g.end-1});i=ws(template,g.end);}
  }
  const placeholders=[...template.matchAll(/#([1-4])/gu)].filter(m=>Number(m[1])===index);
  if(placeholders.length&&placeholders.every(m=>spans.some(r=>m.index!>=r.start&&m.index!+2<=r.end)))return "math";
  if(arithmeticContext&&staticArithmeticProof(c))return "math";
 }
}
function safeEditValue(text:string,kind:"text"|"math"):boolean{
 if(!text||text.length>MAX_ARG||/[\r\n]/u.test(text))return false;
 if(kind==="text")return plain(text)&&!/\p{N}|[=+\/×÷]/u.test(text);
 return mathSafe(text)&&!/[#%$&\[\]]/u.test(text);
}
function targets(scan:MacroScan,occ:MacroOccurrence,c:MacroCandidate):MacroEditableTarget[]{
 if(!occ.complete||!occ.argRanges||occ.name!==c.name||occ.fingerprint!==c.fingerprint)return [];
 const sourceHash=scanState.get(scan)?.sourceHash??hash(scan.text),out:MacroEditableTarget[]=[];
 const arithmeticContext=staticArithmeticProof(c)&&canonicalMathContext(scan,occ);
 for(let j=0;j<occ.args.length;j++){
  const k=independentKind(c,j+1,arithmeticContext),r=occ.argRanges[j],value=occ.args[j];
  if(!k||!r?.explicit||scan.text.slice(r.start,r.end)!==value||!safeEditValue(value,k))continue;
  const identity={name:c.name,fingerprint:c.fingerprint,occurrenceStart:occ.start,occurrenceEnd:occ.end,argumentIndex:j+1,start:r.start,end:r.end,text:value,kind:k,sourceHash};
  out.push({id:hash(identity),...identity});
 }
 return out;
}
export function deriveMacroEditTargets(scan:MacroScan,occ:MacroOccurrence,rule:MacroRule):MacroEditableTarget[]{
 const c=scan.candidates.find(c=>matchingMacroRule(c,rule));
 if(!c||c.ambiguous||rule.category==="layout"||rule.category==="structure")return [];
 const actual=occurrenceAt(scan,occ.start,rule);
 if(!actual||actual.end!==occ.end||actual.source!==occ.source)return [];
 return targets(scan,actual,c).filter(t=>rule.category==="math"?t.kind==="math":t.kind==="text"&&rule.textArgs?.includes(t.argumentIndex));
}
export function validateMacroArgumentEdit(currentText:string,declarationContext:string|undefined,target:MacroEditableTarget,newValue:string):{edits:Array<{start:number;end:number;text:string}>;result:string}{
 if(!target||target.sourceHash!==hash(currentText))fail("Stale macro source.");
 const scan=scanMacroCompatibility(currentText,declarationContext),c=scan.candidates.find(c=>c.name===target.name&&c.fingerprint===target.fingerprint);
 const occ=scan.occurrences.find(o=>o.start===target.occurrenceStart&&o.name===target.name);
 if(!c||!occ)fail("Macro target is no longer present.");
 const actual=targets(scan,occ,c).find(t=>t.id===target.id);
 if(!actual||Object.entries(actual).some(([k,v])=>target[k as keyof MacroEditableTarget]!==v)||!safeEditValue(newValue,actual.kind))fail("Unsafe or forged macro argument edit.");
 if(newValue===actual.text)return {edits:[],result:currentText};
 const result=currentText.slice(0,actual.start)+newValue+currentText.slice(actual.end),after=scanMacroCompatibility(result,declarationContext);
 const next=after.occurrences.find(o=>o.start===actual.occurrenceStart&&o.name===actual.name);
 if(!next?.complete||next.fingerprint!==actual.fingerprint||next.end!==actual.occurrenceEnd+newValue.length-actual.text.length||next.args[actual.argumentIndex-1]!==newValue||next.args.some((a,i)=>i!==actual.argumentIndex-1&&a!==occ.args[i]))fail("Macro edit would change invocation boundaries.");
 const nextCandidate=after.candidates.find(c=>c.name===actual.name&&c.fingerprint===actual.fingerprint);
 if(!nextCandidate||!targets(after,next,nextCandidate).some(t=>t.argumentIndex===actual.argumentIndex&&t.kind===actual.kind&&t.text===newValue))fail("Macro edit loses independently verified argument context.");
 const delta=newValue.length-actual.text.length;
 if(scan.occurrences.length!==after.occurrences.length)fail("Macro edit changes other occurrences.");
 for(const old of scan.occurrences){
  const start=old.start>=actual.end?old.start+delta:old.start;
  const expected=old.start<=actual.start&&old.end>=actual.end?old.source.slice(0,actual.start-old.start)+newValue+old.source.slice(actual.end-old.start):old.source;
  const found=after.occurrences.find(o=>o.start===start&&o.name===old.name);
  if(!found||found.source!==expected||found.fingerprint!==old.fingerprint||found.complete!==old.complete)fail("Macro edit changes an unrelated occurrence.");
 }
 return {edits:[{start:actual.start,end:actual.end,text:newValue}],result};
}
