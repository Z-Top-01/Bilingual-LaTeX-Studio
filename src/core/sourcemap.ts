import { ProseWrappers } from "./proseWrappers";
import {wrapperDiscovery} from "./wrapperDiscovery";
import {proveMetadataStorage} from "./macroHazards";
import { lintLatex } from "./lint";
import { createHash } from "node:crypto";
import { stripLatexComments,latexCommentSpans } from "./comment";
import { documentMacros,type DisplayMacros } from "./macros";
import { ENV_PRESENTATION,HIDDEN_ENVS,METADATA_COMMANDS,LAYOUT_COMMANDS,PROSE_METADATA_COMMANDS,metadataPresentation,type BlockPresentation,type PresentationRole,type BilingualMetadataFamily } from "./template";

export interface EditSlot { id: string; start: number; end: number; text: string; }
export interface ProtectedAtom { id: string; start: number; end: number; text: string; kind: string; }
export interface SourceBlock {
  id: string; uri: string; kind: string; start: number; end: number; source: string;
  rawHash: string; slots: EditSlot[]; atoms: ProtectedAtom[]; editable: boolean; reason?: string; presentation?:BlockPresentation; displayMacros?:DisplayMacros;
}
type ParseContext = {display:DisplayMacros; wrappers:ProseWrappers; displayEnvironments?:Map<string,string>; theoremTitles?:Map<string,string>;bilingualMetadata?:Map<number,MetadataPlan>};
type Span = { start: number; end: number; kind: string; editable: boolean };
type Command = { name: string; end: number };
type Group = { start: number; end: number };
type EnvMarker = { name: string; start: number; end: number; begin: boolean };

export function hashText(text: string): string {
  return createHash("sha256").update(text, "utf8").digest("hex");
}
const TEXT_WRAPPERS = new Set(["textbf","textit","emph","textnormal","textrm","textsf","textsl","textsc","textup","underline"]);
const HEADING = new Set(["section","subsection","subsubsection","paragraph","subparagraph","chapter","part"]);
const TEXT_ENVS = new Set(["document","abstract","keywords","keyword","IEEEkeywords","frontmatter","IEEEabstract","@twocolumnfalse","itemize","enumerate","description","highlights","theorem","lemma","corollary","proposition","definition","proof","remark","assumption","center","flushleft","flushright"]);
const FIG_ENVS = new Set(["figure","figure*","teaserfigure","subfigure","subfigure*","wrapfigure","sidewaysfigure","tikzpicture","pgfpicture","picture","circuitikz","axis"]);
const TABLE_ENVS = new Set(["table","table*","tabular","tabular*","tabularx","longtable","threeparttable","sidewaystable","wraptable","supertabular","xtabular","subtable","tblr","longtblr","xltabular","tabulary","NiceTabular"]);
const ALGORITHM_ENVS=new Set(["algorithm","algorithm*","algorithmic","algorithm2e"]);
const MATH_ENVS = new Set(["equation","equation*","align","align*","gather","gather*","multline","multline*","flalign","flalign*","eqnarray","eqnarray*","displaymath","math","alignat","alignat*","aligned","alignedat","gathered","split"]);
const VERBATIM_ENVS = new Set(["verbatim","verbatim*","Verbatim","lstlisting","minted","comment"]);
const ONE_ARG = new Set(["tnoteref","fnref","corref","inst","IEEEauthorrefmark","cite","citep","citet","citealp","citeauthor","citeyear","citeyearpar","Citet","Citep","Citeauthor","ref","pageref","eqref","autoref","cref","Cref","label","url","path","includegraphics","input","include","subfile","subfileinclude","footnote","texttt","ensuremath","phantom","hphantom","vphantom","num","unit","acrshort","acrlong","acrfull","gls","Gls"]);
const TWO_ARG = new Set(["href","SI","qty","numrange","SIrange","qtyrange"]);
const SAFE_SYMBOLS = new Set(["%", "$", "#", "_", "&", "{", "}", "~", "^", "\\", ",", ";", ":", "!", " ", "-", "/"]);
const NUMERIC = /^(?:(?:[A-Za-z][A-Za-z0-9_.-]*[0-9][A-Za-z0-9_.-]*|[+\-−±]?(?:\d[\d,]*(?:\.\d+)?|\.\d+)(?:[eE][+\-−]?\d+)?(?:[A-Za-z][A-Za-z0-9_.-]*)?)(?:(?:[ \t~]|\\,)*(?:\\%|ms|us|μs|µs|ns|s|sec|seconds?|min|h|KiB|MiB|GiB|TiB|KB|MB|GB|TB|B|bytes?|req\/s|tok\/s|tokens?\/s|kHz|MHz|GHz|W|kW|J|kJ|pp|pts?|x|×|°C|fps|epochs?|seconds?|minutes?|hours?|requests?|samples?|runs?|sequences?|percent|times|millions?|billions?|trillions?)\b|[ \t~]*(?:\\%|\uFF05))?)/u;
// Consume escaped characters, comments and nested groups without normalizing source.
function escaped(t:string, i:number): boolean { let n=0; for(let j=i-1;j>=0&&t[j]==="\\";j--) n++; return n%2===1; }
function newlineEnd(t:string,i:number,end:number):number { let j=i;while(j<end&&t[j]!=="\r"&&t[j]!=="\n")j++;if(j<end&&t[j]==="\r")j++;if(j<end&&t[j]==="\n")j++;return j; }
function ws(t:string,i:number,end:number):number {while(i<end&&/[ \t\r\n]/.test(t[i]))i++;return i;}
function readCommand(t:string,i:number,end:number):Command|undefined {
  if(t[i]!=="\\"||i+1>=end)return undefined;
  if(/[A-Za-z@]/.test(t[i+1])){let j=i+2;while(j<end&&/[A-Za-z@]/.test(t[j]))j++;if(t[j]==="*")j++;return {name:t.slice(i+1,j),end:j};}
  return {name:t[i+1],end:i+2};
}
function readVerb(t:string,i:number,end:number,c:Command):number|undefined {
  if(c.name!=="verb"&&c.name!=="verb*")return undefined;
  const ch=t[c.end]; if(!ch || /\s/.test(ch))return undefined;
  const j=t.indexOf(ch,c.end+1);if(j<0||j>=end||/[\r\n]/.test(t.slice(c.end+1,j)))return undefined;return j+1;
}
/** Read exact ordinary verb literal without interpreting its payload. */
export function verbatimLiteral(source:string):string|undefined{
 const c=readCommand(source,0,source.length);if(!c||readVerb(source,0,source.length,c)!==source.length)return undefined;
 return source.slice(c.end+1,-1);
}
function readMath(t:string,i:number,end:number):number|undefined {
  let opener:string,closer:string,j:number;
  if(t.startsWith("$$",i)){opener=closer="$$";j=i+2;}
  else if(t[i]==="$"){opener=closer="$";j=i+1;}
  else if(t.startsWith("\\(",i)){opener="\\(";closer="\\)";j=i+2;}
  else if(t.startsWith("\\[",i)){opener="\\[";closer="\\]";j=i+2;}
  else return undefined;
  for(;j<end;){
    if(t[j]==="%"&&!escaped(t,j)){j=newlineEnd(t,j,end);continue;}
    if(t.startsWith(closer,j)&&!escaped(t,j)){return j+closer.length;}
    if(t[j]==="\\"&&!escaped(t,j)){const c=readCommand(t,j,end);j=c?c.end:j+1;continue;}
    j++;
  }return undefined;
}
function readGroup(t:string,i:number,end:number,open="{",close="}"):Group|undefined {
  if(t[i]!==open)return undefined;
  let depth=1;
  for(let j=i+1;j<end;){
    if(t[j]==="%"&&!escaped(t,j)){j=newlineEnd(t,j,end);continue;}
    if(t[j]==="$"||t.startsWith("\\(",j)||t.startsWith("\\[",j)){const k=readMath(t,j,end);if(k===undefined)return undefined;j=k;continue;}
    if(t[j]==="\\"){
      const c=readCommand(t,j,end);if(!c)return undefined;
      if(c.name==="verb"||c.name==="verb*"){const k=readVerb(t,j,end,c);if(k===undefined)return undefined;j=k;}else j=c.end;
      continue;
    }
    // A bracket inside a brace group cannot terminate an optional arg.
    if(open==="["&&t[j]==="{"){const g=readGroup(t,j,end);if(!g)return undefined;j=g.end;continue;}
    if(t[j]===open)depth++;
    if(t[j]===close&&--depth===0)return {start:i+1,end:j+1};
    // Only decrement for actual closing chars; previous condition's short-circuit does so.
    j++;
  }return undefined;
}
function args(t:string,c:Command,end:number,count:number):{end:number;groups:Group[]}|undefined {
  let i=c.end; let groups:Group[]=[];
  // Optional arguments are immutable; consume any balanced ones.
  while(count>0){
    const j=ws(t,i,end);
    if(j<end&&t[j]==="["){const g=readGroup(t,j,end,"[","]");if(!g)return undefined;i=g.end;continue;}
    const g=readGroup(t,j,end);if(!g)return undefined;groups.push(g);i=g.end;count--;
  }
  return {end:i,groups};
}
/** Exact non-reading declaration spans. Never guess an invocation signature.
 * Malformed or unfamiliar declarations stay conservatively opaque. */
const DECLARATION_ARGS:Readonly<Record<string,number>>={
  newcommand:1,renewcommand:1,providecommand:1,DeclareRobustCommand:1,
  DeclareMathOperator:1,DeclarePairedDelimiter:2,
  NewDocumentCommand:2,RenewDocumentCommand:2,ProvideDocumentCommand:2,DeclareDocumentCommand:2,
  newenvironment:2,renewenvironment:2,
  NewDocumentEnvironment:3,RenewDocumentEnvironment:3,ProvideDocumentEnvironment:3,DeclareDocumentEnvironment:3,
  newtheorem:1
};
function declarationEnd(t:string,c:Command,end:number):number|undefined{
  const name=c.name.replace(/\*$/u,"");
  if(!Object.hasOwn(DECLARATION_ARGS,name))return undefined;
  const j=ws(t,c.end,end),g=readGroup(t,j,end);
  let after:number;
  if(g){
    const target=t.slice(g.start,g.end-1).trim();
    if(/(?:environment|Environment|theorem)$/u.test(name)){
      if(!/^[A-Za-z@][A-Za-z0-9@*_-]*$/u.test(target))return undefined;
    }else if(!/^\\[A-Za-z@]+$/u.test(target))return undefined;
    after=g.end;
  }else{
    if(/(?:environment|Environment|theorem)$/u.test(name))return undefined;
    const cmd=readCommand(t,j,end);if(!cmd||!/^([A-Za-z@]+)$/u.test(cmd.name))return undefined;
    after=cmd.end;
  }
  const ar=args(t,{name,end:after},end,DECLARATION_ARGS[name]);
  if(!ar)return undefined;
  if(name==="newtheorem"){
    const k=ws(t,ar.end,end);if(t[k]==="[")return readGroup(t,k,end,"[","]")?.end;
  }
  return ar.end;
}
function envMarker(t:string,i:number,end:number):EnvMarker|undefined {
  const c=readCommand(t,i,end); if(!c||!(c.name==="begin"||c.name==="end"))return undefined;
  const g=readGroup(t,ws(t,c.end,end),end);if(!g)return undefined;
  const name=t.slice(g.start,g.end-1);if(name!=="@twocolumnfalse"&&!/^[A-Za-z][A-Za-z0-9*_-]*$/.test(name))return undefined;
  return {name,start:i,end:g.end,begin:c.name==="begin"};
}
function lexAdvance(t:string,i:number,end:number):number {
  if(t[i]==="%"&&!escaped(t,i))return newlineEnd(t,i,end);
  if(t[i]==="$"||t.startsWith("\\(",i)||t.startsWith("\\[",i))return readMath(t,i,end)??end;
  if(t[i]==="{")return readGroup(t,i,end)?.end??end;
  if(t[i]==="[")return readGroup(t,i,end,"[","]")?.end??i+1;
  if(t[i]==="\\"){
    const c=readCommand(t,i,end);if(!c)return end;
    if(c.name==="verb"||c.name==="verb*")return readVerb(t,i,end,c)??end;
    return c.end;
  }return i+1;
}
function verbatimEnd(t:string,m:EnvMarker,end:number):EnvMarker|undefined {
  const marker="\\end{"+m.name+"}";
  // Require end marker to occupy an entire logical line; directives in code are not parsed.
  let i=m.end;while(i<end){const j=newlineEnd(t,i,end),line=t.slice(i,j);if(line.trim()===marker){const start=i+line.indexOf(marker);return {name:m.name,start,end:start+marker.length,begin:false};}i=j;}
  return undefined;
}
function matchingEnd(t:string,m:EnvMarker,end:number):EnvMarker|undefined {
  if(VERBATIM_ENVS.has(m.name))return verbatimEnd(t,m,end);
  const stack=[m.name],jumps=new Map<number,number>();for(let i=m.end;i<end;){
    const skip=conditionalJump(t,i,end,jumps);if(skip!==undefined){i=skip;continue;}
    const n=t[i]==="\\"?envMarker(t,i,end):undefined;
    if(n){if(n.begin){
      if(VERBATIM_ENVS.has(n.name)){const k=verbatimEnd(t,n,end);if(!k)return undefined;i=k.end;continue;}
      stack.push(n.name);
    }else {if(stack.pop()!==n.name)return undefined; if(stack.length===0)return n;}i=n.end;continue;}
    i=lexAdvance(t,i,end);
  }return undefined;
}
/** Bounded lexical regions for built-in conditionals only. No expansion,
 * comparison, macro-defined conditional or arbitrary arithmetic evaluation. */
const CONDITIONALS=new Set(["if","ifcat","ifnum","ifdim","ifodd","ifvmode","ifhmode","ifmmode","ifinner","ifvoid","ifhbox","ifvbox","ifx","ifeof","iftrue","iffalse","ifcase","ifdefined","ifcsname","iffontchar"]);
type ConditionalRegion={start:number;openerEnd:number;elseStart?:number;elseEnd?:number;closeStart:number;end:number;literal?:boolean};
function conditionalRegion(t:string,start:number,end:number):ConditionalRegion|undefined{
 const first=readCommand(t,start,end);if(!first||!CONDITIONALS.has(first.name))return undefined;
 let depth=1,elseStart:number|undefined,elseEnd:number|undefined;
 const literal=first.name==="iftrue"?true:first.name==="iffalse"?false:undefined;
 for(let i=first.end;i<end&&i-start<=2_000_000;){
  if(t[i]==="%"&&!escaped(t,i)){i=newlineEnd(t,i,end);continue;}
  const command=t[i]==="\\"?readCommand(t,i,end):undefined;
  if(command){
   if(command.name==="verb"||command.name==="verb*"){const k=readVerb(t,i,end,command);if(k===undefined||/\\(?:if[A-Za-z@]*|else|or|fi)(?![A-Za-z@])/u.test(t.slice(command.end,k)))return undefined;i=k;continue;}
   const marker=envMarker(t,i,end);
   if(marker?.begin&&VERBATIM_ENVS.has(marker.name)){const close=verbatimEnd(t,marker,end);if(!close||/\\(?:if[A-Za-z@]*|else|or|fi)(?![A-Za-z@])/u.test(t.slice(marker.end,close.start)))return undefined;i=close.end;continue;}
   if(CONDITIONALS.has(command.name)){if(++depth>64)return undefined;i=command.end;continue;}
   if(command.name==="else"&&depth===1){if(elseStart!==undefined)return undefined;elseStart=i;elseEnd=command.end;i=command.end;continue;}
   if(command.name==="or"&&depth===1&&literal!==undefined)return undefined;
   if(command.name==="fi"){if(--depth===0)return {start,openerEnd:first.end,elseStart,elseEnd,closeStart:i,end:command.end,literal};i=command.end;continue;}
   // An unfamiliar conditional token cannot establish the nesting of a
   // literal branch. Keep the uncertain remainder readonly instead.
   if(/^if[A-Za-z@]+$/u.test(command.name))return undefined;
   i=command.end;continue;
  }
  if(t[i]==="{"||t[i]==="["||t[i]==="$"){
   const j=lexAdvance(t,i,end);
   // Conditional controls inside arguments/math might be expanded or
   // skipped differently; don't prove a branch across these tokens.
   if(/\\(?:if[A-Za-z@]*|else|or|fi)(?![A-Za-z@])/u.test(stripLatexComments(t.slice(i,j))))return undefined;
   if(j<=i)return undefined;i=j;continue;
  }
  i++;
 }
}
function conditionalJump(t:string,i:number,end:number,jumps:Map<number,number>):number|undefined{
 if(jumps.has(i))return jumps.get(i);
 const c=t[i]==="\\"?readCommand(t,i,end):undefined;
 if(!c||!CONDITIONALS.has(c.name))return undefined;
 const r=conditionalRegion(t,i,end);if(!r)return end;
 if(r.literal===undefined)return r.end;
 if(!r.literal){if(r.elseEnd!==undefined){jumps.set(r.closeStart,r.end);return r.elseEnd;}return r.end;}
 jumps.set(r.elseStart??r.closeStart,r.end);return r.openerEnd;
}
function standaloneEndinput(t:string,i:number,end:number,c:Command):boolean{
 if(c.name!=="endinput"||!safeStructuralPrefix(t,i,0))return false;
 let k=c.end;while(k<end&&t[k]!=="\r"&&t[k]!=="\n")k++;
 return !stripLatexComments(t.slice(c.end,k)).trim();
}
function addSpan(spans:Span[],start:number,end:number,kind:string,editable=false):void {
  if(end<=start)return;const prev=spans.at(-1);
  if(prev&&prev.end===start&&prev.kind===kind&&prev.editable===editable&&editable){prev.end=end;return;}
  spans.push({start,end,kind,editable});
}
function isNumericStart(t:string,i:number,start:number,end:number):string|undefined {
  if(i>start&&/[A-Za-z0-9]/.test(t[i-1])&&/[A-Za-z]/.test(t[i])) return undefined;
  const ret=NUMERIC.exec(t.slice(i,end))?.[0];
  return ret&&/\d/.test(ret)?ret:undefined;
}
function scanText(t:string,start:number,end:number,spans:Span[],depth=0,context:ParseContext):string|undefined {
  if(depth===0)context.wrappers.beginBlock();
  if(depth>32)return "Maximum supported wrapper nesting exceeded";
  let i=start;
  while(i<end){
    const ch=t[i];
    if(ch==="%"&&!escaped(t,i)){
      const j=newlineEnd(t,i,end);addSpan(spans,i,j,"comment");i=j;continue;
    }
    if(ch==="\r"||ch==="\n"||ch==="\t"||ch==="\uFEFF"){
      let j=i+1;
      if(ch==="\r"&&t[j]==="\n"&&j<end)j++;
      if(ch==="\r"||ch==="\n")while(j<end&&/[ \t]/.test(t[j]))j++;
      addSpan(spans,i,j,"whitespace");i=j;continue;
    }
    if(ch==="$"||t.startsWith("\\(",i)||t.startsWith("\\[",i)){
      const j=readMath(t,i,end);if(j===undefined)return "Unclosed math";
      addSpan(spans,i,j,"math");i=j;continue;
    }
    if(ch==="\\"){
      const c=readCommand(t,i,end);if(!c)return "Incomplete LaTeX command";
      const name=c.name.replace(/\*$/,"");
      if(name==="indent"){addSpan(spans,i,c.end,"structure");i=c.end;continue;}
      if(name==="verb"){
        const j=readVerb(t,i,end,c);if(j===undefined)return "Unclosed verbatim literal";
        addSpan(spans,i,j,"verbatim");i=j;continue;
      }
      if(TEXT_WRAPPERS.has(name)){
        const ar=args(t,c,end,1);if(!ar)return "Unbalanced text wrapper";
        const g=ar.groups[0];addSpan(spans,i,g.start,"structure");
        const err=scanText(t,g.start,g.end-1,spans,depth+1,context);if(err)return err;
        addSpan(spans,g.end-1,g.end,"structure");i=ar.end;continue;
      }
      const count=context.wrappers.arity(c.name,i);
      if(count!==undefined&&!ONE_ARG.has(name)&&(!TWO_ARG.has(name)||name==="href")){
        const ar=args(t,c,end,count);
        const g=ar&&context.wrappers.prose(t,name,i,ar.end,ar.groups);
        if(g&&ar){
          addSpan(spans,i,g.start,"structure");
          const err=scanText(t,g.start,g.end-1,spans,depth+1,context);
          if(err)return err;
          addSpan(spans,g.end-1,ar.end,"structure");
          i=ar.end;continue;
        }
        if(name!=="href"&&!context.wrappers.protectedIsland(t,name,i,c.end,end))return "Unverified prose wrapper: \\"+name;
      }
      if(ONE_ARG.has(name)||TWO_ARG.has(name)){
        const ar=args(t,c,end,TWO_ARG.has(name)?2:1);if(!ar)return "Unbalanced protected command";
        addSpan(spans,i,ar.end,"command");i=ar.end;continue;
      }
      if(name==="linebreak"||name==="nolinebreak"){
        const j=ws(t,c.end,end);const opt=t[j]==="["?readGroup(t,j,end,"[","]"):undefined;
        if(t[j]==="["&&!opt)return "Unbalanced linebreak option";
        const k=opt?.end??c.end;addSpan(spans,i,k,"command");i=k;continue;
      }
      if(SAFE_SYMBOLS.has(c.name)||["sep","and","LaTeX","TeX","ldots","dots","newline","noindent","par","quad","qquad","textbackslash","textasciitilde","textemdash","textendash","textellipsis"].includes(name)){
        addSpan(spans,i,c.end,"command");i=c.end;continue;
      }
      if(Object.hasOwn(context.display,c.name)){
        const k=t.startsWith("{}",c.end)?c.end+2:c.end;addSpan(spans,i,k,"command");i=k;continue;
      }
      const opaque=context.wrappers.opaqueSignature(c.name,i);
      if(opaque){
        let k=c.end;
        if(opaque.required===0&&t.startsWith("{}",k))k+=2;
        else for(let n=0;n<opaque.required;n++){const g=readGroup(t,ws(t,k,end),end);if(!g)return "Unbalanced declared opaque macro";k=g.end;}
        addSpan(spans,i,k,"command");i=k;continue;
      }
      const island=context.wrappers.protectedIsland(t,name,i,c.end,end);
      if(island){
        let at=i;for(const range of island.prose){
          if(range.start<at||range.end<range.start||range.end>island.end)return "Invalid protected island range";
          if(range.start>at)addSpan(spans,at,range.start,"structure");
          const local:Span[]=[];const err=scanText(t,range.start,range.end,local,depth+1,context);
          if(err){if(range.end>range.start)addSpan(spans,range.start,range.end,"command");}
          else spans.push(...local);
          at=range.end;
        }
        if(at<island.end)addSpan(spans,at,island.end,island.prose.length?"structure":"command");
        i=island.end;continue;
      }
      return "Unsupported command: \\"+c.name;
    }
    if(ch==="{"||ch==="}"){
      if(ch==="}")return "Unmatched closing brace";
      const g=readGroup(t,i,end);if(!g)return "Unbalanced group";
      // Grouping syntax outside known wrappers is conservatively locked in its entirety.
      addSpan(spans,i,g.end,"group");i=g.end;continue;
    }
    if(/[_^#&]/.test(ch))return "Unsupported TeX structural character";
    if(/[+\-−±]/u.test(ch)&&t[i+1]&&/\p{N}/u.test(String.fromCodePoint(t.codePointAt(i+1)!))&&!/[0-9]/.test(t[i+1])){
      addSpan(spans,i,i+1,"symbol");i++;continue;
    }
    if(/\p{N}/u.test(String.fromCodePoint(t.codePointAt(i)!))){
      const unicodeNumber=/^[\p{N}][\p{N}.,，．％]*/u.exec(t.slice(i,end))?.[0];
      // ASCII digits use the full unit-aware lexer below; this guard covers other numeral scripts.
      if(unicodeNumber&&!/[0-9]/u.test(ch)){
        const raw=unicodeNumber+(/^[ \t~]*\uFF05/u.exec(t.slice(i+unicodeNumber.length,end))?.[0]??"");
        addSpan(spans,i,i+raw.length,"number");i+=raw.length;continue;
      }
    }
    const num=isNumericStart(t,i,start,end);
    if(num){addSpan(spans,i,i+num.length,"number");i+=num.length;continue;}
    if(ch==="\uFF05"){addSpan(spans,i,i+1,"symbol");i++;continue;}
    if(/[~<>=≤≥±×÷％＝＋－\[\]]/u.test(ch)){addSpan(spans,i,i+1,"symbol");i++;continue;}
    addSpan(spans,i,i+1,"text",true);i++;
  }
  return undefined;
}
function normalizeSpans(t:string, spans:Span[]):Span[] {
  const out:Span[]=[];
  for(const s of spans){
    if(s.editable){
      // Protect spaces at a block/slot's leading/trailing boundary in case they are indentation or
      // adjacent to a locked atom. Interior spaces remain editable for ordinary prose revision.
      let a=s.start,b=s.end;
      while(a<b&&/[ ]/.test(t[a]))a++;
      while(b>a&&/[ ]/.test(t[b-1]))b--;
      if(a>s.start)addSpan(out,s.start,a,"whitespace");
      if(b>a)addSpan(out,a,b,"text",true);
      if(s.end>b)addSpan(out,b,s.end,"whitespace");
    }else addSpan(out,s.start,s.end,s.kind);
  }return out;
}
function buildBlock(t:string,uri:string,start:number,end:number,kind:string, spans:Span[],reason?:string):SourceBlock {
  const source=t.slice(start,end);
  const rawHash=hashText(source);
  const id="b_"+start+"_"+end+"_"+rawHash.slice(0,12);
  const slots:EditSlot[]=[];const atoms:ProtectedAtom[]=[];
  if(reason){if(end>start)atoms.push({id:"a1",start,end,text:source,kind:"readonly"});}
  else{
    for(const s of normalizeSpans(t,spans)){
      if(s.editable)slots.push({id:"s"+(slots.length+1),start:s.start,end:s.end,text:t.slice(s.start,s.end)});
      else atoms.push({id:"a"+(atoms.length+1),start:s.start,end:s.end,text:t.slice(s.start,s.end),kind:s.kind});
    }
  }
  return {id,uri,kind,start,end,source,rawHash,slots,atoms,editable:!reason&&slots.some(s=>/\p{L}/u.test(s.text)),...((reason||!slots.length)?{reason:reason??"No editable prose"}:{})};
}
function pureBlock(t:string,uri:string,start:number,end:number,kind="paragraph",context:ParseContext):SourceBlock {
  const spans:Span[]=[];const err=scanText(t,start,end,spans,0,context);
  if(kind==="paragraph"&&!stripLatexComments(t.slice(start,end)).trim())kind="comment";
  return buildBlock(t,uri,start,end,kind,spans,err);
}
function structuredBlock(t:string,uri:string,start:number,end:number,kind:string,g:Group|undefined,prefixEnd:number|undefined,context:ParseContext):SourceBlock {
  const spans:Span[]=[];
  if(g){
    addSpan(spans,start,g.start,"structure");
    const err=scanText(t,g.start,g.end-1,spans,0,context);
    if(err)return buildBlock(t,uri,start,end,kind,[],err);
    addSpan(spans,g.end-1,end,"structure");
  }else{
    const k=prefixEnd??start;addSpan(spans,start,k,"structure");
    const err=scanText(t,k,end,spans,0,context);
    if(err)return buildBlock(t,uri,start,end,kind,[],err);
  }return buildBlock(t,uri,start,end,kind,spans);
}
function readonlyBlock(t:string,uri:string,start:number,end:number,kind:string,reason:string):SourceBlock{return buildBlock(t,uri,start,end,kind,[],reason);}
function presented(b:SourceBlock,p:BlockPresentation):SourceBlock{return {...b,presentation:p};}
function structure(t:string,uri:string,start:number,end:number):SourceBlock{return presented(readonlyBlock(t,uri,start,end,"structure","Protected template structure"),{role:"structure",hidden:true});}
function metadataBlock(t:string,uri:string,start:number,end:number,role:PresentationRole,groups:Group[],hidden=false):SourceBlock{const value=groups.map(g=>t.slice(g.start,g.end-1)).join("; ");return presented(readonlyBlock(t,uri,start,end,role,"Protected academic metadata"),metadataPresentation(role,value,hidden));}
type MetadataPlan={end:number;presentation:BlockPresentation};
type HeaderField={start:number;end:number;name:string;family:BilingualMetadataFamily;language:"zh"|"en";value:string;authorEn?:string;authorEnd?:number;authorMarker?:string};
const HEADER_FIELDS:Readonly<Record<string,BilingualMetadataFamily>>={
 title:"title",cntitle:"title",zhtitle:"title",ctitle:"title",entitle:"title",engtitle:"title",etitle:"title",titlecn:"title",titleen:"title",
 author:"authors",cnauthor:"authors",zhauthor:"authors",cauthor:"authors",enauthor:"authors",eauthor:"authors",authorcn:"authors",authoren:"authors",
 affiliation:"affiliations",address:"affiliations",affil:"affiliations",cnaffiliation:"affiliations",zhaddress:"affiliations",cnaddress:"affiliations",enaffiliation:"affiliations",enaddress:"affiliations",enaffil:"affiliations",
 abstract:"abstract",cnabstract:"abstract",zhabstract:"abstract",cabstract:"abstract",enabstract:"abstract",eabstract:"abstract",abstractcn:"abstract",abstracten:"abstract",
 keyword:"keywords",keywords:"keywords",cnkeywords:"keywords",zhkeywords:"keywords",cnkeyword:"keywords",enkeywords:"keywords",enkeyword:"keywords",ekeywords:"keywords",keywordscn:"keywords",keywordsen:"keywords"
};
const HEADER_MARKS=new Set(["AuthorMark","TitleMark","authorMark","titleMark"]);
const HEADER_ROLE:Record<BilingualMetadataFamily,PresentationRole>={title:"title",authors:"author",affiliations:"affiliation",abstract:"abstract",keywords:"keywords"};
function headerPlain(raw:string,family:BilingualMetadataFamily):string|undefined{
 let t=stripLatexComments(raw).trim();
 if(!t||t.length>8192||/\r?\n[ \t]*\r?\n/u.test(t))return;
 // Only reversible literal name markers and known escaped punctuation;
 // arbitrary TeX, math, references and nested environments are not flattened.
 if(family==="authors"){
  t=t.replace(/\\textsuperscript\{([0-9,*†‡ ]{1,16})\}/gu," $1").replace(/\^\{([0-9,*†‡ ]{1,16})\}/gu," $1");
 }
 if(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/u.test(t)||/<\/?[A-Za-z][^>]*>/u.test(t))return;
 if(family==="authors"){
  if(t.length>120||!/^[\p{L}\p{M}\p{N} .,'’·\-*,†‡]+$/u.test(t))return;
  return t.replace(/\s+/gu," ").trim();
 }
 // Preserve bounded inline formula/reference syntax exactly for the
 // ordinary safe reader's typed rendering; reject unknown TeX rather than
 // deleting it. Never pair display environments or multiple paragraphs.
 const mathNames=new Set("alpha beta gamma delta epsilon varepsilon theta lambda mu pi rho sigma tau phi psi omega Gamma Delta Theta Lambda Pi Sigma Phi Psi Omega infty partial nabla sum prod frac sqrt cdot times pm mp le leq ge geq ne neq approx sim in notin cup cap subset subseteq forall exists emptyset mathbb mathbf mathrm mathcal boldsymbol dot hat bar vec left right mid lvert rvert langle rangle sin cos log exp".split(" "));
 for(let i=0;i<t.length;){
  if(t[i]==="$"||t.startsWith("\\(",i)){
   if(t.startsWith("$$",i))return;const end=readMath(t,i,t.length);if(end===undefined||end-i>512)return;
   const open=t[i]==="$"?1:2,raw=t.slice(i+open,end-open);
   if(/[%$&\x60]/u.test(raw)||!/^[A-Za-z0-9\s{}[\]()+\-^_=.,:;!?|*/<>\\]*$/u.test(raw))return;
   let depth=0;for(let j=0;j<raw.length;){if(raw[j]==="\\"){const c=readCommand(raw,j,raw.length);if(!c||!mathNames.has(c.name)&&![",",";","!","{","}","|",":"].includes(c.name))return;j=c.end;continue;}if(raw[j]==="{")depth++;else if(raw[j]==="}"&&--depth<0)return;j++;}if(depth)return;
   i=end;continue;
  }
  if(t[i]==="\\"){
   const c=readCommand(t,i,t.length);if(!c)return;
   if(["%","&","_","#","{","}","$"].includes(c.name)){i=c.end;continue;}
   if(!["ref","eqref","autoref","cite","citep","citet"].includes(c.name))return;
   const g=readGroup(t,ws(t,c.end,t.length),t.length);if(!g||!/^[A-Za-z0-9:._,\- ]{1,128}$/u.test(t.slice(g.start,g.end-1)))return;i=g.end;continue;
  }
  if(/[{}^<>]/u.test(t[i]))return;i++;
 }
 return t.replace(/[ \t\r\n]+/gu," ").trim();
}
function headerLanguage(text:string):"zh"|"en"|undefined{
 if(/\p{Script=Han}/u.test(text))return "zh";
 if(/\p{Script=Latin}/u.test(text))return "en";
}
function fieldLanguage(name:string,value:string):"zh"|"en"|undefined{
 const lang=headerLanguage(value);if(!lang)return;
 const explicitEn=/^(?:en|eng|e)(?:title|author|affiliation|address|affil|abstract|keywords?)$|(?:title|author|abstract|keywords)en$/u.test(name);
 const explicitZh=/^(?:cn|zh|c)(?:title|author|affiliation|address|affil|abstract|keywords?)$|(?:title|author|abstract|keywords)cn$/u.test(name);
 return explicitEn&&lang!=="en"||explicitZh&&lang!=="zh"?undefined:lang;
}
/** Static frontmatter only. Do not inspect unknown body invocations or
 * execute publisher classes; malformed/unpaired fields are not suppressed. */
function bilingualMetadataPlan(t:string,doc?:EnvMarker,close?:EnvMarker):Map<number,MetadataPlan>{
 const result=new Map<number,MetadataPlan>();
 if(t.length>2_000_000)return result;
 const prefixEnd=doc?.start??0,declared=new Set<string>(),trustedStorage=new Map([...proveMetadataStorage(t)].map(([name,p])=>[name,p.arity])),redefinedEnvs=new Set<string>();
 const discovery=wrapperDiscovery(t),lexical=discovery.text;
 for(const m of lexical.matchAll(/\\(?:newcommand|renewcommand|providecommand|DeclareRobustCommand|(?:New|Renew|Provide|Declare)DocumentCommand|(?:New|Renew|Declare)CommandCopy|def|gdef|edef|xdef|let|futurelet)\*?\s*(?:\{\s*)?\\([A-Za-z@]+)/gu))declared.add(m[1]);
 for(const m of lexical.matchAll(/\\(?:newenvironment|renewenvironment|(?:New|Renew|Provide|Declare)DocumentEnvironment)\*?\s*\{\s*([A-Za-z@]+)\s*\}/gu))redefinedEnvs.add(m[1]);
 const untrusted=(name:string)=>declared.has(name)&&!trustedStorage.has(name);
 // Unknown computed names invalidate local signature inference completely.
 if(/\\(?:catcode|csname|expandafter|scantokens)(?![A-Za-z@])/u.test(stripLatexComments(t.slice(0,prefixEnd))))return result;
 const fields:HeaderField[]=[],unprojected:Array<{start:number;end:number;name:string;family:BilingualMetadataFamily;whole?:boolean}>=[],marks:Array<{start:number;end:number}>=[],max=128;
 const add=(name:string,start:number,end:number,raw:string,extra?:{authorEn:string;authorEnd:number;authorMarker?:string})=>{
  const family=HEADER_FIELDS[name];if(!family)return;if(untrusted(name)||redefinedEnvs.has(name)){unprojected.push({start,end,name,family});return;}
  const value=headerPlain(raw,family),language=value&&fieldLanguage(name,value);if(!value||!language){unprojected.push({start,end,name,family});return;}
  fields.push({start,end,name,family,language,value,...extra});
 };
 const scan=(start:number,end:number,preamble:boolean)=>{
  const jumps=new Map<number,number>();
  for(let i=start;i<end&&fields.length<max;){
   if(/\s/u.test(t[i])){i++;continue;}if(t[i]==="%"&&!escaped(t,i)){i=newlineEnd(t,i,end);continue;}
   const c=t[i]==="\\"?readCommand(t,i,end):undefined;
   if(!c){if(!preamble)break;i=lexAdvance(t,i,end);continue;}
   const name=c.name.replace(/\*$/u,"");
   const declaration=declarationEnd(t,c,end);if(declaration!==undefined){i=declaration;continue;}
   const jump=conditionalJump(t,i,end,jumps);if(jump!==undefined){if(!preamble)break;i=jump;continue;}
   const e=envMarker(t,i,end);
   if(e){
    if(e.name==="frontmatter"&&e.begin){i=e.end;continue;}
    if(e.name==="frontmatter"&&!e.begin)break;
    const ec=e.begin?matchingEnd(t,e,end):undefined;
    if(ec&&Object.hasOwn(HEADER_FIELDS,e.name)&&["abstract","keywords"].includes(HEADER_FIELDS[e.name])){add(e.name,i,ec.end,t.slice(e.end,ec.start));i=ec.end;continue;}
    if(preamble&&ec){i=ec.end;continue;}break;
   }
   if(Object.hasOwn(HEADER_FIELDS,name)){
    const ar=args(t,c,end,1);if(!ar){if(!preamble)break;i=c.end;continue;}
    let stop=ar.end,wholeFallback=false,extra:{authorEn:string;authorEnd:number;authorMarker?:string}|undefined;
    const raw=t.slice(ar.groups[0].start,ar.groups[0].end-1);
    if(name==="author"&&(!declared.has(name)||trustedStorage.get(name)===3)&&headerLanguage(raw)==="zh"){
     // Three contiguous groups only: Han name, Latin name, empty or
     // affiliation marker. Do not steal a subsequent paragraph/group.
     let j=ar.end;while(j<end&&/[ \t]/u.test(t[j]))j++;
     const second=readGroup(t,j,end);let k=second?.end??j;while(k<end&&/[ \t]/u.test(t[k]))k++;
     const third=second&&readGroup(t,k,end);
     if(second&&third){
      const en=headerPlain(t.slice(second.start,second.end-1),"authors"),rawMarker=t.slice(third.start,third.end-1),marker=rawMarker.replace(/[{}]/gu,"").trim();
      if(en&&headerLanguage(en)==="en"&&/^[{}0-9,*†‡ \t]{0,64}$/u.test(rawMarker)&&marker.length<=16){
       extra={authorEn:en+(marker?" "+marker:""),authorEnd:third.end,authorMarker:marker};stop=third.end;
      }else if(en&&headerLanguage(en)==="en"||trustedStorage.get(name)===3){wholeFallback=true;stop=third.end;}
     }
    }
    if(HEADER_FIELDS[name]==="affiliations"&&trustedStorage.get(name)===2&&headerLanguage(raw)==="zh"){
     let j=ar.end;while(j<end&&/[ \t]/u.test(t[j]))j++;
     const second=readGroup(t,j,end),en=second&&headerPlain(t.slice(second.start,second.end-1),"affiliations");
     if(second&&en&&headerLanguage(en)==="en"){extra={authorEn:en,authorEnd:second.end};stop=second.end;}else if(second){wholeFallback=true;stop=second.end;}
    }
    if(wholeFallback)unprojected.push({start:i,end:stop,name,family:HEADER_FIELDS[name],whole:true});else add(name,i,ar.end,raw,extra);i=stop;continue;
   }
   if(HEADER_MARKS.has(name)&&!untrusted(name)){
    const ar=args(t,c,end,1);if(ar){marks.push({start:i,end:ar.end});i=ar.end;continue;}
   }
   const old=Object.hasOwn(METADATA_COMMANDS,name)?METADATA_COMMANDS[name]:undefined;
   if(old){const ar=args(t,c,end,old.args);if(ar){i=ar.end;continue;}}
   if(LAYOUT_COMMANDS.has(name)&&!["endinput","appendix","appendices"].includes(name)){i=c.end;continue;}
   if(!preamble)break;i=lexAdvance(t,i,end);
  }
 };
 if(doc){scan(0,doc.start,true);if(close)scan(doc.end,Math.min(close.start,doc.end+128*1024),false);}
 else scan(0,Math.min(t.length,128*1024),false);
 const familyFields=(family:BilingualMetadataFamily)=>fields.filter(f=>f.family===family);
 const titles=familyFields("title"),zhTitle=titles.filter(f=>f.language==="zh"),enTitle=titles.filter(f=>f.language==="en");
 // A genuinely explicit bilingual title pair establishes the narrow
 // conventional class context; identical duplicate \title is not a pair.
 const bilingual=zhTitle.length===1&&enTitle.length===1&&zhTitle[0].name!==enTitle[0].name;
 if(!bilingual){
  for(const f of unprojected)if(f.whole||!Object.hasOwn(METADATA_COMMANDS,f.name)&&!Object.hasOwn(PROSE_METADATA_COMMANDS,f.name)&&!Object.hasOwn(ENV_PRESENTATION,f.name)&&f.name!=="title")
   result.set(f.start,{end:f.end,presentation:{role:"localPreview"}});
  return result;
 }
 for(const family of ["title","authors","affiliations","abstract","keywords"] as BilingualMetadataFamily[]){
  const list=familyFields(family),group="metadata:"+family+":"+(list[0]?.start??0),role=HEADER_ROLE[family];
  for(const f of list.filter(f=>f.authorEn!==undefined&&f.authorEnd!==undefined)){
   result.set(f.start,{end:f.authorEnd!,presentation:{role,metadata:{family,group,zh:f.value+(f.authorMarker?" "+f.authorMarker:""),en:f.authorEn,paired:true,sourceLanguage:"shared"}}});
  }
  const remaining=list.filter(f=>!result.has(f.start)),zh=remaining.filter(f=>f.language==="zh"),en=remaining.filter(f=>f.language==="en");
  if(!zh.length||zh.length!==en.length||family!=="authors"&&family!=="affiliations"&&zh.length!==1)continue;
  for(let n=0;n<zh.length;n++){
   const a=zh[n],b=en[n];if(a.name===b.name)continue;
   const primary=a.start<b.start?a:b,other=primary===a?b:a;
   result.set(primary.start,{end:primary.end,presentation:{role,metadata:{family,group,zh:a.value,en:b.value,paired:true,sourceLanguage:primary.language}}});
   result.set(other.start,{end:other.end,presentation:{role,hidden:true,metadata:{family,group,paired:true,sourceLanguage:other.language,continuation:true}}});
  }
 }
 // A valid unmatched explicit counterpart is still a real publisher
 // field; retain it as shared readable metadata, with no invented pairing.
 for(const f of fields)if(!result.has(f.start)&&f.name!=="title"&&!Object.hasOwn(METADATA_COMMANDS,f.name)&&!Object.hasOwn(PROSE_METADATA_COMMANDS,f.name)&&!Object.hasOwn(ENV_PRESENTATION,f.name))
  result.set(f.start,{end:f.end,presentation:{role:HEADER_ROLE[f.family],metadata:{family:f.family,group:"metadata:"+f.family+":"+f.start,shared:f.value,paired:false,sourceLanguage:f.language}}});
 // Explicit counterpart aliases with complex/unknown content must remain
 // visible as raw protected metadata rather than vanish in the preamble.
 for(const f of unprojected)if(f.whole||!Object.hasOwn(METADATA_COMMANDS,f.name)&&!Object.hasOwn(PROSE_METADATA_COMMANDS,f.name)&&!Object.hasOwn(ENV_PRESENTATION,f.name)&&f.name!=="title")
  result.set(f.start,{end:f.end,presentation:{role:HEADER_ROLE[f.family]}});
 for(const m of marks)result.set(m.start,{end:m.end,presentation:{role:"structure",hidden:true}});
 return result;
}
function metadataPlanBlock(t:string,uri:string,start:number,plan:MetadataPlan):SourceBlock{
 return presented(readonlyBlock(t,uri,start,plan.end,plan.presentation.role,"Protected publisher frontmatter metadata"),plan.presentation);
}
function appendIfContent(out:SourceBlock[],t:string,uri:string,start:number,end:number,kind="paragraph",context:ParseContext):void {
  if(end>start&&/\S/u.test(t.slice(start,end)))out.push(pureBlock(t,uri,start,end,kind,context));
}
function paragraphBreak(t:string,i:number,end:number):number|undefined {
  if(t[i]!=="\n"&&t[i]!=="\r")return undefined;
  let j=i+(t[i]==="\r"&&t[i+1]==="\n"?2:1);
  while(j<end&&/[ \t]/.test(t[j]))j++;
  if(j<end&&(t[j]==="\n"||t[j]==="\r"))return j+(t[j]==="\r"&&t[j+1]==="\n"?2:1);
  return undefined;
}
function safeStructuralPrefix(t:string,i:number,start:number,caption=false):boolean {
  const lastLF=t.lastIndexOf("\n",i-1),lastCR=t.lastIndexOf("\r",i-1);
  const prefix=t.slice(Math.max(start,lastLF+1,lastCR+1),i).trim();
  return !prefix||(caption&&/^\\(?:centering|raggedright|raggedleft)$/u.test(prefix));
}

const LOCAL_LENGTHS=new Set(["parindent","parskip","emergencystretch","hangindent","textfloatsep","intextsep","dbltextfloatsep","dblfloatsep","floatsep","baselineskip","itemsep","topsep"]);
function localAssignmentEnd(t:string,c:Command,end:number):number|undefined{
 const name=c.name;
 if(name==="hangafter"){
  const m=/^[ \t]*=?[ \t]*[+-]?\d+(?=[ \t\r\n\\}]|$)/u.exec(t.slice(c.end,end));return m?c.end+m[0].length:undefined;
 }
 if(!LOCAL_LENGTHS.has(name))return undefined;
 const m=/^[ \t]*=?[ \t]*[+-]?(?:\d+(?:\.\d+)?|\.\d+)[ \t]*(?:pt|pc|in|bp|cm|mm|dd|cc|sp|ex|em)(?=[ \t\r\n\\}]|$)/u.exec(t.slice(c.end,end));
 return m?c.end+m[0].length:undefined;
}
function safeLocalSetlength(t:string,c:Command,end:number):number|undefined{
 if(c.name!=="setlength")return undefined;
 const ar=args(t,c,end,2);if(!ar)return undefined;
 const a=t.slice(ar.groups[0].start,ar.groups[0].end-1).trim(),v=t.slice(ar.groups[1].start,ar.groups[1].end-1).trim();
 if(!/^\\[A-Za-z]+$/u.test(a)||!LOCAL_LENGTHS.has(a.slice(1)))return undefined;
 const dimension="[+-]?(?:\\d+(?:\\.\\d+)?|\\.\\d+)[ \\t]*(?:pt|pc|in|bp|cm|mm|dd|cc|sp|ex|em|\\\\(?:baselineskip|parskip|parindent))";
 const rx=new RegExp("^(?:"+dimension+"|\\\\(?:baselineskip|parskip|parindent))(?:[ \\t]+plus[ \\t]+"+dimension+")?(?:[ \\t]+minus[ \\t]+"+dimension+")?$","u");
 return rx.test(v)?ar.end:undefined;
}
function safeLocalQed(t:string,c:Command,end:number):number|undefined{
 if(c.name!=="renewcommand")return undefined;
 const ar=args(t,c,end,2);if(!ar)return undefined;
 const a=t.slice(ar.groups[0].start,ar.groups[0].end-1).trim(),v=t.slice(ar.groups[1].start,ar.groups[1].end-1).trim();
 return a==="\\qedsymbol"&&(!v||/^(?:\\(?:black)?square|\$\\(?:black)?square\$|\\\(\\(?:black)?square\\\)|\\ensuremath\{\\(?:black)?square\})$/u.test(v))?ar.end:undefined;
}
/** Only a standalone brace scope beginning with a known, literal layout
 * declaration may be treated transparently. Arbitrary groups and macro
 * arguments are still protected intact. */
function literalLocalLabelGroup(t:string,g:Group):boolean{
 const i=ws(t,g.start,g.end-1),c=readCommand(t,i,g.end-1);if(c?.name!=="renewcommand")return false;
 const ar=args(t,c,g.end-1,2);
 return !!ar&&/^\\[A-Za-z]{1,48}$/u.test(t.slice(ar.groups[0].start,ar.groups[0].end-1))&&/^[\p{L}][\p{L} -]{1,79}$/u.test(t.slice(ar.groups[1].start,ar.groups[1].end-1));
}
function transparentLayoutGroup(t:string,g:Group,theorems:ReadonlySet<string>):boolean{
 let i=ws(t,g.start,g.end-1);
 while(t[i]==="%"&&!escaped(t,i)){i=ws(t,newlineEnd(t,i,g.end-1),g.end-1);}
 const c=readCommand(t,i,g.end-1);if(!c)return false;
 const initial=envMarker(t,i,g.end-1);
 if(initial?.begin&&(FIG_ENVS.has(initial.name)||TABLE_ENVS.has(initial.name)||["proof","theorem","lemma","proposition","corollary","definition","remark","assumption"].includes(initial.name)||theorems.has(initial.name))){
  const close=matchingEnd(t,initial,g.end-1);if(close&&ws(t,close.end,g.end-1)===g.end-1)return true;
 }
 if(localAssignmentEnd(t,c,g.end-1)!==undefined||safeLocalSetlength(t,c,g.end-1)!==undefined)return true;
 if(c.name==="renewcommand"){
  const ar=args(t,c,g.end-1,2);
  if(ar&&/^\\[A-Za-z]{1,48}$/u.test(t.slice(ar.groups[0].start,ar.groups[0].end-1))&&/^[\p{L}][\p{L} -]{1,79}$/u.test(t.slice(ar.groups[1].start,ar.groups[1].end-1)))return true;
 }
 const qed=safeLocalQed(t,c,g.end-1);if(qed===undefined)return false;
 i=ws(t,qed,g.end-1);const next=envMarker(t,i,g.end-1);
 return !!next&&next.begin&&next.name==="proof";
}


/** Declarations inside conditional branches or explicit groups cannot be
 * assigned global meaning, even if their text starts on its own line. */
function safeTopDeclaration(clean:string,index:number):boolean{
 let depth=0,conditional=0,groups=0;
 for(let i=0;i<index;){
  if(clean[i]==='{'){depth++;i++;continue;}if(clean[i]==='}'){if(--depth<0)return false;i++;continue;}
  const c=clean[i]==='\\'?readCommand(clean,i,index):undefined;if(!c){i++;continue;}i=c.end;
  if(depth)continue;
  if(c.name==='newif'){const next=readCommand(clean,ws(clean,i,index),index);if(!next)return false;i=next.end;continue;}
  if(/^if[A-Za-z@]*$/u.test(c.name)){conditional++;continue;}if(c.name==='fi'){if(--conditional<0)return false;continue;}
  if(c.name==='begingroup'||c.name==='bgroup')groups++;else if(c.name==='endgroup'||c.name==='egroup'){if(--groups<0)return false;}
 }return depth===0&&conditional===0&&groups===0;
}
/** Narrow display-only environment recognition: fixed literal typography shell,
 * one optional plain title, exact matching close. Never execute environment code. */
function literalDisplayEnvironments(t:string):Map<string,string>{
 const all=stripLatexComments(t),preamble=all.split(/\\begin\s*\{document\}/u)[0]??'',out=new Map<string,string>();
 const title=/^[\p{L}\p{N} .,:;()!?-]{0,100}$/u;
 const scan=/\\(?:newenvironment|NewDocumentEnvironment)\s*\{([A-Za-z]{1,40})\}\s*/gu;
 for(const m of preamble.matchAll(scan)){
  const name=m[1],at=m.index!+m[0].length;
  if(!safeStructuralPrefix(preamble,m.index!,0)||!safeTopDeclaration(preamble,m.index!)||TEXT_ENVS.has(name)||FIG_ENVS.has(name)||TABLE_ENVS.has(name)||MATH_ENVS.has(name)||VERBATIM_ENVS.has(name)||HIDDEN_ENVS.has(name))continue;
  const sig=m[0].startsWith('\\newenvironment')?/^\[1\]\s*\[([^\]{}\\]*)\]\s*/u.exec(preamble.slice(at)):/^\{O\s*\{([^{}\\]*)\}\s*\}\s*/u.exec(preamble.slice(at));
  if(!sig||!title.test(sig[1]))continue;
  const begin=readGroup(preamble,at+sig[0].length,preamble.length),end=begin&&readGroup(preamble,ws(preamble,begin.end,preamble.length),preamble.length);
  if(!begin||!end)continue;
  const a=preamble.slice(begin.start,begin.end-1).replace(/\s+/gu,''),b=preamble.slice(end.start,end.end-1).replace(/\s+/gu,'');
  const quote=/^\\begin\{quote\}\\textbf\{#1\.\}\\$/u.test(a)&&b==='\\end{quote}';
  const box=/^\\begin\{center\}\\begin\{minipage\}\{(?:0?\.\d{1,2}|1(?:\.0+)?)\\linewidth\}(?:\\color\{[A-Za-z]{1,32}\})?\\textbf\{#1\.\}\\$/u.test(a)&&b==='\\end{minipage}\\end{center}';
  if(!quote&&!box)continue;
  const declarations=[...all.matchAll(new RegExp('\\\\(?:newenvironment|renewenvironment|(?:New|Renew|Declare|Provide)DocumentEnvironment|newtheorem)\\*?\\s*\\{'+name+'\\}','gu'))];
  if(declarations.length!==1||new RegExp('\\\\(?:def|gdef|edef|xdef|let|renewcommand|newcommand)\\*?\\s*(?:\\{\\s*)?\\\\(?:end)?'+name+'(?![A-Za-z@])','u').test(all)||/\\(?:catcode|globaldefs|scantokens|directlua|AtBeginEnvironment|AtEndEnvironment|BeforeBeginEnvironment|AfterEndEnvironment|AddToHook)(?![A-Za-z@])/u.test(all))continue;
  out.set(name,sig[1]);
 }return out;
}
function literalTheoremEnvironments(t:string,docStart:number):Map<string,string>{
 const result=new Map<string,string>(),preamble=stripLatexComments(t.slice(0,docStart)),clean=stripLatexComments(t);
 if(/\\(?:catcode|globaldefs|scantokens|directlua)(?![A-Za-z@])/u.test(preamble))return result;
 for(let i=0;i<docStart;){
  const c=t[i]==="\\"?readCommand(t,i,docStart):undefined;
  if(c&&(c.name==="newtheorem"||c.name==="newtheorem*")&&safeStructuralPrefix(t,i,0)&&safeTopDeclaration(stripLatexComments(t.slice(0,i)),stripLatexComments(t.slice(0,i)).length)){
   const ar=args(t,c,docStart,2);
   if(ar){
    const name=t.slice(ar.groups[0].start,ar.groups[0].end-1),title=t.slice(ar.groups[1].start,ar.groups[1].end-1);
    if(/^[A-Za-z][A-Za-z0-9_-]{0,40}$/u.test(name)&&/^[\p{L}\p{N} .,:()\-]{1,80}$/u.test(title)&&!FIG_ENVS.has(name)&&!TABLE_ENVS.has(name)&&!MATH_ENVS.has(name)&&!VERBATIM_ENVS.has(name)&&!HIDDEN_ENVS.has(name)){
     const escapedName=name.replace(/[.*+?^{}()|[\]\\]/gu,"\\$&");
     const declarations=[...clean.matchAll(new RegExp("\\\\(?:newtheorem|newenvironment|renewenvironment|provideenvironment)\\*?\\s*\\{"+escapedName+"\\}","gu"))];
     const redefined=new RegExp("\\\\(?:def|gdef|edef|xdef|let|renewcommand|newcommand)\\*?\\s*(?:\\{\\s*)?\\\\"+escapedName+"(?![A-Za-z@])","u").test(clean);
     if(declarations.length===1&&!redefined){
      const afterName=ws(t,ar.groups[0].end,docStart),afterTitle=ws(t,ar.end,docStart);
      const counter=t[afterName]==="["?readGroup(t,afterName,docStart,"[","]"):undefined;
      const numbered=t[afterTitle]==="["?readGroup(t,afterTitle,docStart,"[","]"):undefined;
      const valid=(g:Group|undefined)=>!g||/^[A-Za-z][A-Za-z0-9_-]{0,40}$/u.test(t.slice(g.start,g.end-1));
      if(valid(counter)&&valid(numbered)&&!(counter&&numbered))result.set(name,title);
     }
    }
    i=ar.end;continue;
   }
  }
  i=lexAdvance(t,i,docStart);
 }
 return result;
}

// For an unregistered environment, only offer a local text preview. Do not
// recurse into its contents or infer that it is safe to translate its body.
function environmentPreview(t:string,uri:string,e:EnvMarker,cl:EnvMarker):SourceBlock {
  const block=readonlyBlock(t,uri,e.start,cl.end,"environment","Unsupported or complex environment");
  if(VERBATIM_ENVS.has(e.name)||cl.start-e.end>8192)return block;
  let i=ws(t,e.end,cl.start);
  if(t[i]==="["){
    const opt=readGroup(t,i,cl.start,"[","]");
    if(!opt)return block;
    i=opt.end;
  }
  const body=stripLatexComments(t.slice(i,cl.start)).trim();
  if(!/\p{L}/u.test(body)||/[\\{}$#&_^~[\]]/u.test(body))return block;
  return presented({...block,reason:"未识别的环境 "+e.name+"，仅在本地显示正文。"},
    {role:"localPreview",text:body});
}

function parseRegion(t:string,uri:string,start:number,end:number,out:SourceBlock[],depth=0,role:PresentationRole|undefined,appendix=false,context:ParseContext,localLayout=false,theorems:ReadonlySet<string>=new Set()):void {
  if(depth>32){out.push(readonlyBlock(t,uri,start,end,"environment","Maximum supported nesting exceeded"));return;}
  let p=start;let listPrefixEnd:number|undefined;
  function flush(k:number){
    if(k<=p)return;
    const before=out.length;
    if(listPrefixEnd!==undefined){out.push(structuredBlock(t,uri,p,k,"list",undefined,listPrefixEnd,context));listPrefixEnd=undefined;}
    else appendIfContent(out,t,uri,p,k,"paragraph",context);
    if(role)for(let n=before;n<out.length;n++){const b=out[n];const content=stripLatexComments(b.source).replace(/^\s*\\item(?:\[[^\]]*\])?/u,"").trim();out[n]=presented(b,{role,...(!content?{hidden:true}:{})});}
  }
  for(let i=start;i<end;){
    const planned=context.bilingualMetadata?.get(i);if(planned&&planned.end<=end){flush(i);out.push(metadataPlanBlock(t,uri,i,planned));i=planned.end;p=i;continue;}
    if(t[i]==="%"&&!escaped(t,i)){i=newlineEnd(t,i,end);continue;}
    if(t[i]==="$"||t.startsWith("\\(",i)||t.startsWith("\\[",i)){
      const j=readMath(t,i,end);
      if(j===undefined){out.push(readonlyBlock(t,uri,p,end,"math","Unclosed math"));return;}
      if(t.startsWith("$$",i)||t.startsWith("\\[",i)){flush(i);out.push(readonlyBlock(t,uri,i,j,"math","Display math"));p=j;}
      i=j;continue;
    }
    const br=paragraphBreak(t,i,end);
    if(br!==undefined){flush(i);i=br;p=i;continue;}
    if(t[i]==="\\"){
      const e=envMarker(t,i,end);
      if(e){
        if(!e.begin){out.push(readonlyBlock(t,uri,p,end,"environment","Unexpected environment boundary"));return;}
        const cl=matchingEnd(t,e,end);
        if(!cl){out.push(readonlyBlock(t,uri,p,end,"environment","Unclosed or mismatched environment"));return;}
        flush(i);
        if(TEXT_ENVS.has(e.name)||theorems.has(e.name)||context.wrappers.textEnvironment(e.name)||context.displayEnvironments?.has(e.name)){
          // A proven custom literal title is a local readonly presentation,
          // not a translated option or editable macro argument.
          let body=e.end;const j=ws(t,body,cl.start),defaultTitle=context.displayEnvironments?.get(e.name),theoremTitle=context.theoremTitles?.get(e.name)??({proof:"Proof",theorem:"Theorem",lemma:"Lemma",definition:"Definition",corollary:"Corollary",proposition:"Proposition",remark:"Remark",assumption:"Assumption"} as Record<string,string>)[e.name];
          if(defaultTitle!==undefined||theoremTitle!==undefined){
           const g=t[j]==="["?readGroup(t,j,cl.start,"[","]"):undefined;
           const option=g?t.slice(g.start,g.end-1):undefined;
           const label=theoremTitle!==undefined?(option?theoremTitle+" ("+option+")":theoremTitle):option??defaultTitle??"";
           if((t[j]==="["&&!g)||!/^[\p{L}\p{N} .,:;()!?-]{0,100}$/u.test(label)){out.push(readonlyBlock(t,uri,e.start,cl.end,"environment","Unsupported environment options"));i=cl.end;p=i;continue;}
           body=g?.end??e.end;
           out.push(presented(readonlyBlock(t,uri,e.start,body,"environment","Protected literal environment title"),label?{role:"localPreview",text:label,localTitle:true}:{role:"structure",hidden:true}));
          }else{
           out.push(presented(readonlyBlock(t,uri,e.start,e.end,"environment","Protected environment opener"),{role:"structure",hidden:true}));
           if(t[j]==="["){const g=readGroup(t,j,cl.start,"[","]");if(g){out.push(presented(readonlyBlock(t,uri,body,g.end,"environment","Protected environment options"),{role:"structure",hidden:true}));body=g.end;}}
          }
          parseRegion(t,uri,body,cl.start,out,depth+1,(Object.hasOwn(ENV_PRESENTATION,e.name)?ENV_PRESENTATION[e.name]:role),appendix,context,localLayout||e.name==="proof",theorems);
          out.push(presented(readonlyBlock(t,uri,cl.start,cl.end,"environment","Protected environment closer"),{role:"structure",hidden:true}));
        }else if(e.name==="graphicalabstract"){const nonempty=stripLatexComments(t.slice(e.end,cl.start)).trim();out.push(nonempty?readonlyBlock(t,uri,e.start,cl.end,"figure","Protected graphical abstract"):presented(readonlyBlock(t,uri,e.start,cl.end,"environment","Empty graphical abstract"),{role:"structure",hidden:true}));}
        else if(HIDDEN_ENVS.has(e.name))out.push(presented(readonlyBlock(t,uri,e.start,cl.end,"environment","Protected template environment"),{role:"structure",hidden:true}));
        else if(e.name==="comment")out.push(readonlyBlock(t,uri,e.start,cl.end,"comment","Hidden TeX comment environment"));
        else if(e.name==="verbatim"||e.name==="verbatim*")out.push(presented(readonlyBlock(t,uri,e.start,cl.end,"environment","Protected literal code"),{role:"localPreview",text:t.slice(e.end,cl.start),literalCode:true}));
        else if(FIG_ENVS.has(e.name))out.push(readonlyBlock(t,uri,e.start,cl.end,"figure","Protected figure structure"));
        else if(ALGORITHM_ENVS.has(e.name))out.push(readonlyBlock(t,uri,e.start,cl.end,"algorithm","Protected algorithm source"));
        else if(TABLE_ENVS.has(e.name))out.push(readonlyBlock(t,uri,e.start,cl.end,"table","Protected table structure"));
        else if(MATH_ENVS.has(e.name))out.push(readonlyBlock(t,uri,e.start,cl.end,"math","Display math"));
        else out.push(environmentPreview(t,uri,e,cl));
        i=cl.end;p=i;continue;
      }
      const c=readCommand(t,i,end); const name=c?.name.replace(/\*$/,"");
      if(localLayout&&c&&name){
        const k=localAssignmentEnd(t,c,end)??safeLocalSetlength(t,c,end)??safeLocalQed(t,c,end);
        if(name==="par"||((name==="indent"||name==="noindent")&&safeStructuralPrefix(t,i,p))||k!==undefined&&safeStructuralPrefix(t,i,p)){
          flush(i);const finish=k??c.end;out.push(structure(t,uri,i,finish));i=finish;p=i;continue;
        }
      }
      if(c&&name&&CONDITIONALS.has(name)&&!safeStructuralPrefix(t,i,p)){
        flush(i);const r=conditionalRegion(t,i,end);
        out.push(readonlyBlock(t,uri,i,r?.end??end,"readonly","Inline conditional region not evaluated"));i=r?.end??end;p=i;continue;
      }
      if(c&&name&&safeStructuralPrefix(t,i,p)){
        if(depth===0&&standaloneEndinput(t,i,end,c)){flush(i);out.push(structure(t,uri,i,end));return;}
        if(CONDITIONALS.has(name)){
          flush(i);const r=conditionalRegion(t,i,end);
          if(!r){out.push(readonlyBlock(t,uri,i,end,"readonly","Uncertain conditional region"));return;}
          if(r.literal===undefined){out.push(readonlyBlock(t,uri,i,r.end,"readonly","Conditional region not evaluated"));}
          else{
            const begin=r.literal?r.openerEnd:r.elseEnd;
            const finish=r.literal?(r.elseStart??r.closeStart):r.closeStart;
            if(begin===undefined)out.push(structure(t,uri,i,r.end));
            else{
              out.push(structure(t,uri,i,begin));
              parseRegion(t,uri,begin,finish,out,depth+1,role,appendix,context,localLayout,theorems);
              out.push(structure(t,uri,finish,r.end));
            }
          }
          i=r.end;p=i;continue;
        }
        const declaration=declarationEnd(t,c,end);
        if(declaration!==undefined){flush(i);out.push(structure(t,uri,i,declaration));i=declaration;p=i;continue;}
        if(name==="IEEEtitleabstractindextext"){
          const ar=args(t,c,end,1);if(ar){const g=ar.groups[0];flush(i);out.push(structure(t,uri,i,g.start));parseRegion(t,uri,g.start,g.end-1,out,depth+1,role,appendix,context,localLayout,theorems);out.push(structure(t,uri,g.end-1,g.end));i=ar.end;p=i;continue;}
        }
        const m=Object.hasOwn(METADATA_COMMANDS,name)?METADATA_COMMANDS[name]:undefined;
        if(m&&!(localLayout&&name==="setlength")){const ar=args(t,c,end,m.args);if(ar){flush(i);out.push(metadataBlock(t,uri,i,ar.end,m.role,ar.groups,m.hidden));i=ar.end;p=i;continue;}}
        const metaRole=Object.hasOwn(PROSE_METADATA_COMMANDS,name)?PROSE_METADATA_COMMANDS[name]:undefined;
        if(metaRole){const ar=args(t,c,end,1);if(ar){flush(i);const b=structuredBlock(t,uri,i,ar.end,"paragraph",ar.groups[0],undefined,context);out.push(presented(b,{role:metaRole,hidden:!stripLatexComments(t.slice(ar.groups[0].start,ar.groups[0].end-1)).trim()}));i=ar.end;p=i;continue;}}
        if(LAYOUT_COMMANDS.has(name)){
          flush(i);let k=c.end;const j=ws(t,k,end);
          if(t[j]==="["){
            const g=readGroup(t,j,end,"[","]");
            if(!g){out.push(readonlyBlock(t,uri,i,end,"readonly","Malformed optional layout content"));return;}
            k=g.end;
            if(name==="twocolumn"){
              out.push(structure(t,uri,i,g.start));
              parseRegion(t,uri,g.start,g.end-1,out,depth+1,role,appendix,context,localLayout,theorems);
              out.push(structure(t,uri,g.end-1,g.end));i=k;p=i;continue;
            }
          }
          out.push(structure(t,uri,i,k));if(name==="appendix"||name==="appendices")appendix=true;i=k;p=i;continue;
        }
        if(role==="keywords"&&(name==="PACS"||name==="MSC"||name==="JEL")){flush(i);let k=i;while(k<end&&!/[\r\n]/u.test(t[k]))k++;const rest=t.slice(c.end,k).replace(/^\s*\[[^\]]*\]/u,"");out.push(presented(readonlyBlock(t,uri,i,k,"classification","Protected classification codes"),metadataPresentation("classification",rest)));i=k;p=i;continue;}
      }
      if(c&&(name==="caption"||name==="captionof")&&safeStructuralPrefix(t,i,start,true)){
        const ar=args(t,c,end,name==="captionof"?2:1);
        if(!ar){out.push(readonlyBlock(t,uri,p,end,"caption","Unbalanced protected caption"));return;}
        flush(i);out.push(readonlyBlock(t,uri,i,ar.end,"caption","Protected caption"));
        i=ar.end;p=i;continue;
      }
      if(c&&name==="includegraphics"&&safeStructuralPrefix(t,i,start,true)){
        const ar=args(t,c,end,1);
        if(ar){
          const lineEnd=newlineEnd(t,ar.end,end);
          const tail=t.slice(ar.end,lineEnd).replace(/\r?\n$/u,"");
          if(/^[ \t]*(?:%[^\r\n]*)?$/u.test(tail)){
            flush(i);out.push(readonlyBlock(t,uri,i,ar.end,"figure","Standalone image inclusion"));
            i=ar.end;p=i;continue;
          }
        }
      }
      if(c&&(name==="title"||(name!==undefined&&HEADING.has(name)))&&safeStructuralPrefix(t,i,p)){
        const ar=args(t,c,end,1);
        if(!ar){out.push(readonlyBlock(t,uri,p,end,"heading","Unbalanced heading"));return;}
        flush(i);
        const b=structuredBlock(t,uri,i,ar.end,name==="title"?"title":"heading",ar.groups[0],undefined,context);
        out.push(presented(b,{role:name==="title"?"title":"heading",...(name==="title"?{hidden:!stripLatexComments(t.slice(ar.groups[0].start,ar.groups[0].end-1)).trim()}:{level:({part:0,chapter:1,section:1,subsection:2,subsubsection:3,paragraph:4,subparagraph:5} as Record<string,number>)[name!],appendix})}));
        i=ar.end;p=i;continue;
      }
      if(c&&name==="item"){
        flush(i);p=i;
        const j=ws(t,c.end,end);const g=t[j]==="["?readGroup(t,j,end,"[","]"):undefined;
        if(t[j]==="["&&!g){out.push(readonlyBlock(t,uri,i,end,"list","Unclosed item label"));return;}
        listPrefixEnd=g?.end??c.end;i=listPrefixEnd;continue;
      }
      if(c&&(name==="input"||name==="include"||name==="subfile"||name==="subfileinclude"||name==="includeonly"||name==="bibliography"||name==="bibliographystyle")&&safeStructuralPrefix(t,i,start)){
        flush(i);const ar=args(t,c,end,1);
        if(!ar){out.push(readonlyBlock(t,uri,i,end,"readonly","Unresolved file or bibliography directive"));return;}
        out.push(readonlyBlock(t,uri,i,ar.end,"readonly","Protected file or bibliography directive"));i=ar.end;p=i;continue;
      }
    }
    if(t[i]==="{"){
      const group=readGroup(t,i,end);
      if(!group){out.push(readonlyBlock(t,uri,p,end,"readonly","Unbalanced group"));return;}
      const prior=t.slice(p,i).trim(),parAt=prior.length-4;
      const parBoundary=parAt>=0&&prior.endsWith("\\par")&&!escaped(prior,parAt);
      const previous=prior||((out.at(-1)?.reason??"").startsWith("Unsupported command")?out.at(-1)!.source.trimEnd():"");
      const dangling=/(?:\\[A-Za-z@]+\*?)(?:[ \t]*\[[^\]\r\n]*\])?$/u.test(previous)&&!parBoundary;
      if(((safeStructuralPrefix(t,i,p)&&(!prior||parBoundary))||(/[.!?。！？]$/u.test(prior)&&literalLocalLabelGroup(t,group)))&&!dangling&&transparentLayoutGroup(t,group,theorems)){
        if(parBoundary){const q=t.slice(p,i).lastIndexOf("\\par")+p;flush(q);out.push(structure(t,uri,q,q+4));}else flush(i);
        out.push(structure(t,uri,i,group.start));
        parseRegion(t,uri,group.start,group.end-1,out,depth+1,role,appendix,context,true,theorems);
        out.push(structure(t,uri,group.end-1,group.end));i=group.end;p=i;continue;
      }
    }
    i=lexAdvance(t,i,end);
  }
  flush(end);
}

// Preserve navigation when the outer document cannot be paired. Boundaries
// here are display hints only, never edit slots or candidates for translation.
function recoverReading(t:string,uri:string,start:number,end:number):SourceBlock[]{
  const findings=lintLatex(t,uri).filter(f=>f.severity==="error"&&f.start>=start);
  const issue=findings.find(f=>!t.startsWith("\\end{document}",f.start))??findings[0];
  const where=issue?issue.related?.[0]?.start??issue.start:start;
  const line=t.slice(0,where).split(/\r\n?|\n/u).length;
  const reason="第 "+line+" 行附近："+(issue?.message??"文档环境未闭合或不匹配。")+" 仅本地只读，修正源码后恢复。";
  const blocks:SourceBlock[]=[];
  const comments=latexCommentSpans(t);
  let p=start,ci=0;
  function cut(i:number){
    if(i<=p)return;
    if(!t.slice(p,i).trim()){p=i;return;}
    blocks.push(readonlyBlock(t,uri,p,i,"recovery",reason));p=i;
  }
  for(let i=start;i<end&&blocks.length<2000;){
    while(ci<comments.length&&comments[ci].end<=i)ci++;
    if(ci<comments.length&&comments[ci].start<=i){i=comments[ci].end;continue;}
    if(t[i]==="\\"&&/^\\(?:part|chapter|(?:sub){0,2}section)\*?\s*[\[{]/u.test(t.slice(i,i+80))&&safeStructuralPrefix(t,i,p))cut(i);
    const br=paragraphBreak(t,i,end);
    if(br!==undefined){cut(br);i=br;continue;}
    i++;
  }
  cut(end);
  if(start===end)return [];
  return blocks.length?blocks:[readonlyBlock(t,uri,start,end,"recovery",reason)];
}

export function parseSource(text:string,uri:string):SourceBlock[] {
  if(!text.length)return [];
  if(/[\uD800-\uDFFF]/u.test(text))return [readonlyBlock(text,uri,0,text.length,"readonly","Malformed UTF-16 source")];
  if(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F-\u009F]/u.test(text))return [readonlyBlock(text,uri,0,text.length,"readonly","Unsupported source control character")];
  // Category-code and TeX syntax redefinitions invalidate the scanner's assumptions. Do not attempt
  // to infer macro expansion. Reject known high-risk constructs even when they appear in comments.
  if(/\\catcode\b/u.test(text)){
    return [readonlyBlock(text,uri,0,text.length,"readonly","Unsupported dynamic category-code changes")];
  }
  if(/\\(?:def|gdef|edef|xdef|let)\s*\\(?:section|subsection|title|caption|captionof|includegraphics|multicolumn|multirow|tabularnewline|toprule|midrule|bottomrule|hline|cline|cmidrule|begin|end|item|label|cite|textbf|textit|emph)\b|\\(?:re)?newcommand\s*(?:\{\s*)?\\(?:section|subsection|subsubsection|paragraph|chapter|title|caption|captionof|includegraphics|multicolumn|multirow|tabularnewline|toprule|midrule|bottomrule|hline|cline|cmidrule|begin|end|item|label|cite|citep|citet|ref|eqref|textbf|textit|emph|textnormal|underline)\b|\\(?:re)?newenvironment\s*\{\s*(?:document|abstract|itemize|enumerate|figure\*?|subfigure\*?|table\*?|tabular\*?|tabularx|longtable|threeparttable|tikzpicture|pgfpicture)\s*\}/u.test(text)){
    return [readonlyBlock(text,uri,0,text.length,"readonly","Unsupported syntax redefinition")];
  }
  // Redefinition of a conditional/termination primitive invalidates this
  // bounded reading proof. Never hide or translate on guessed semantics.
  if(/\\(?:def|gdef|edef|xdef|let|futurelet|newcommand|renewcommand|providecommand|DeclareRobustCommand|(?:New|Renew|Provide|Declare)DocumentCommand)\s*(?:\{\s*)?\\(?:iftrue|iffalse|else|fi|endinput)(?![A-Za-z@])/u.test(stripLatexComments(text))){
    return [readonlyBlock(text,uri,0,text.length,"readonly","Unsupported conditional primitive redefinition")];
  }
  const out:SourceBlock[]=[];
  const macros=documentMacros(text);
  let doc:EnvMarker|undefined,docClose:EnvMarker|undefined;
  const documentJumps=new Map<number,number>();
  for(let i=0;i<text.length;){
    const control=text[i]==="\\"?readCommand(text,i,text.length):undefined;
    if(control){const d=declarationEnd(text,control,text.length);if(d!==undefined){i=d;continue;}if(standaloneEndinput(text,i,text.length,control))break;}
    const skip=conditionalJump(text,i,text.length,documentJumps);if(skip!==undefined){i=skip;continue;}
    const e=text[i]==="\\"?envMarker(text,i,text.length):undefined;
    if(e?.begin&&e.name==="document"){doc=e;docClose=matchingEnd(text,e,text.length);break;}
    if(e?.begin){
      const close=matchingEnd(text,e,text.length);
      if(close){i=close.end;continue;}
    }
    i=lexAdvance(text,i,text.length);
  }
  const context={display:macros,bilingualMetadata:bilingualMetadataPlan(text,doc,docClose),wrappers:new ProseWrappers(text,doc?.start??0),displayEnvironments:literalDisplayEnvironments(text),theoremTitles:literalTheoremEnvironments(text,doc?.start??0)};
  if(doc){
    if(!docClose){
      const close=/\\end\s*\{document\}\s*$/u.exec(text);
      const end=close&&close.index>doc.end?close.index:text.length;
      return [structure(text,uri,0,doc.end),...recoverReading(text,uri,doc.end,end),
        ...(end<text.length?[structure(text,uri,end,text.length)]:[])];
    }
    // Only explicitly recognized title prose is editable in the preamble; all other bytes locked.
    const preambleJumps=new Map<number,number>();
    let p=0;for(let i=0;i<doc.start;){
      const planned=context.bilingualMetadata.get(i);if(planned&&planned.end<=doc.start){if(i>p)out.push(structure(text,uri,p,i));out.push(metadataPlanBlock(text,uri,i,planned));p=planned.end;i=p;continue;}
      const control=text[i]==="\\"?readCommand(text,i,doc.start):undefined;
      if(control){const d=declarationEnd(text,control,doc.start);if(d!==undefined){i=d;continue;}}
      const skip=conditionalJump(text,i,doc.start,preambleJumps);if(skip!==undefined){i=skip;continue;}
      if(text[i]==="\\"){
        const c=readCommand(text,i,doc.start);
        if(c&&safeStructuralPrefix(text,i,p)){
          const name=c.name.replace(/\*$/u,""),m=Object.hasOwn(METADATA_COMMANDS,name)?METADATA_COMMANDS[name]:undefined,role=Object.hasOwn(PROSE_METADATA_COMMANDS,name)?PROSE_METADATA_COMMANDS[name]:undefined;
          if(name==="title"||m||role){const ar=args(text,c,doc.start,m?.args??1);if(ar){if(i>p)out.push(presented(readonlyBlock(text,uri,p,i,"readonly","Preamble"),{role:"structure",hidden:true}));if(m)out.push(metadataBlock(text,uri,i,ar.end,m.role,ar.groups,m.hidden));else{const b=structuredBlock(text,uri,i,ar.end,name==="title"?"title":"paragraph",ar.groups[0],undefined,context);out.push(presented(b,{role:role??"title",hidden:!stripLatexComments(text.slice(ar.groups[0].start,ar.groups[0].end-1)).trim()}));}p=ar.end;i=p;continue;}}
        }
      }
      i=lexAdvance(text,i,doc.start);
    }
    if(doc.end>p)out.push(presented(readonlyBlock(text,uri,p,doc.end,"readonly","Preamble/document opener"),{role:"structure",hidden:true}));
    parseRegion(text,uri,doc.end,docClose.start,out,0,undefined,false,context,false,new Set(context.theoremTitles.keys()));
    if(text.length>docClose.start)out.push(presented(readonlyBlock(text,uri,docClose.start,text.length,"readonly","Document closer/postamble"),{role:"structure",hidden:true}));
  }else parseRegion(text,uri,0,text.length,out,0,undefined,false,context);
  const last=out.at(-1);
  if(!doc&&last?.reason&&/^(?:Unclosed math|Unbalanced group|Unclosed or mismatched environment|Unexpected environment boundary)$/u.test(last.reason)&&last.source.includes("\n")){
    out.pop();out.push(...recoverReading(text,uri,last.start,last.end));
  }
  return Object.keys(macros).length?out.map(b=>({...b,displayMacros:macros})):out;
}
export function modelText(block:SourceBlock):string {
  if(!block.editable)return block.source;
  const parts = [
    ...block.slots.map(s=>({start:s.start,end:s.end,value:s.text})),
    ...block.atoms.map(a=>({start:a.start,end:a.end,value:"[[LOCK_"+a.id+"]]"}))
  ].sort((a,b)=>a.start-b.start);
  return parts.map(p=>p.value).join("");
}


