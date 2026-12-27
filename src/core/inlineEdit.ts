import { parseSource,type SourceBlock,type ProtectedAtom } from "./sourcemap";
import { canonicalBlock,validateRevision,type RevisionChange,type ValidatedRevision,type TextEdit } from "./safety";
import { formulaTargets,validateFormulaEdit } from "./formula";
export interface InlineEdit {id:string;text:string}
export interface InlineTarget {id:string;kind:"formula"|"number"|"symbol"|"reference"|"term";tex:string}
type Local=InlineTarget&{atom:ProtectedAtom;start:number;end:number};
const NUMBER=/^[+\-−±]?(?:(?:\d{1,3}(?:,\d{3})+|\d+)(?:\.\d+)?|\.\d+)(?:[eE][+\-−]?\d+)?(?:(?:[ \t~]|\\,)*(?:\\%|\uFF05|ms|us|μs|µs|ns|s|sec|seconds?|min|h|KiB|MiB|GiB|TiB|KB|MB|GB|TB|B|bytes?|req\/s|tok\/s|tokens?\/s|kHz|MHz|GHz|W|kW|J|kJ|pp|pts?|x|×|°C|fps|epochs?|minutes?|hours?|requests?|samples?|runs?|sequences?|percent|times|millions?|billions?|trillions?))?$/u;
const SYMBOL=/^[~<>=≤≥±×÷％＝＋－]$/u;
const ESC_SYMBOL=/^\\[%$#_&~^,;:!/\-]$/u;
const REFERENCE=/^(\\(cite|citep|citet|citealp|citeauthor|citeyear|citeyearpar|Citet|Citep|Citeauthor|ref|pageref|eqref|autoref|cref|Cref)(?:[ \t]*\[[^\]\r\n]*\])*[ \t]*\{)([A-Za-z0-9][A-Za-z0-9_.:/+\-]*(?:[ \t]*,[ \t]*[A-Za-z0-9][A-Za-z0-9_.:/+\-]*)*)(\})$/u;
const KEY=/^[A-Za-z0-9][A-Za-z0-9_.:/+\-]*(?:[ \t]*,[ \t]*[A-Za-z0-9][A-Za-z0-9_.:/+\-]*)*$/u;
const ALIAS=/^\\([A-Za-z]{1,64})(\{\})?$/u;
const plainAlias=(value:string)=>/^[A-Za-z0-9][A-Za-z0-9 .,:;()\/+\-]{0,79}$/u.test(value);
function fail(reason:string):never{throw Error("Unsafe inline edit: "+reason)}
function localTargets(b:SourceBlock):Local[]{
 const out:Local[]=[];
 for(const a of b.atoms){
  if(a.kind==="number"&&NUMBER.test(a.text)){out.push({id:a.id,kind:"number",tex:a.text,atom:a,start:a.start,end:a.end});continue;}
  if(a.kind==="symbol"&&SYMBOL.test(a.text)||a.kind==="command"&&ESC_SYMBOL.test(a.text)){
   out.push({id:a.id,kind:"symbol",tex:a.text,atom:a,start:a.start,end:a.end});continue;
  }
  if(a.kind!=="command")continue;
  const ref=REFERENCE.exec(a.text);
  if(ref){out.push({id:a.id,kind:"reference",tex:ref[3],atom:a,start:a.start+ref[1].length,end:a.end-1});continue;}
  const alias=ALIAS.exec(a.text);
  if(alias&&b.displayMacros&&Object.hasOwn(b.displayMacros,alias[1])&&plainAlias(b.displayMacros[alias[1]])){
   out.push({id:a.id,kind:"term",tex:a.text,atom:a,start:a.start,end:a.end});
  }
 }
 return out;
}
export function inlineTargets(block:SourceBlock):InlineTarget[]{
 if(!block||!Array.isArray(block.atoms))return [];
 const maths=formulaTargets(block).map(x=>({id:x.id,kind:"formula" as const,tex:x.tex}));
 if(!block.editable)return maths;
 return [...maths,...localTargets(block).map(({id,kind,tex})=>({id,kind,tex}))];
}
function checkedLocal(b:SourceBlock,target:Local,replacement:string):string{
 if(replacement.length>1024||replacement.trim()!==replacement||/[\r\n\u0000-\u001f\u007f-\u009f\p{Cf}\p{Cs}]/u.test(replacement))fail("invalid atom input");
 if(target.kind==="number"){
  // User-facing percent input may omit the literal TeX escape; normalize only
  // one terminal unescaped percent, then reapply the strict numeric grammar.
  if(replacement.endsWith("%")&&!replacement.endsWith("\\%"))replacement=replacement.slice(0,-1)+(target.atom.text.endsWith("\uFF05")?"\uFF05":"\\%");
  if(!NUMBER.test(replacement))fail("invalid numeric value or unit");return replacement;
 }
 if(target.kind==="symbol"){
  if(!(target.atom.kind==="symbol"?SYMBOL:ESC_SYMBOL).test(replacement))fail("symbol must stay in the same protected syntax class");
  return replacement;
 }
 if(target.kind==="reference"){
  if(!KEY.test(replacement))fail("invalid citation or reference key");
  const ref=REFERENCE.exec(target.atom.text)!;
  if(["ref","pageref","eqref","autoref"].includes(ref[2])&&replacement.includes(","))fail("single reference requires one key");
  return replacement;
 }
 if(target.kind==="term"){
  const macros=b.displayMacros??{},old=ALIAS.exec(target.atom.text)!;
  const explicit=ALIAS.exec(replacement);
  let name=explicit?.[1];
  if(!name){
   if(Object.hasOwn(macros,replacement))name=replacement;
   else{const matches=Object.keys(macros).filter(k=>macros[k]===replacement);if(matches.length===1)name=matches[0];}
  }
  if(!name||!Object.hasOwn(macros,name)||!plainAlias(macros[name]))fail("only a verified static alias or its unique label is allowed");
  // Keep the original empty delimiter group form exact.
  return "\\"+name+(old[2]??"");
 }
 return fail("unknown inline target");
}
const delta=(e:TextEdit)=>e.text.length-(e.end-e.start);
function apply(text:string,edits:readonly TextEdit[]):string{
 let result=text;for(const e of [...edits].reverse())result=result.slice(0,e.start)+e.text+result.slice(e.end);return result;
}
export function validateInlineRevision(text:string,claim:SourceBlock,changes:RevisionChange[],atomEdits:InlineEdit[]):ValidatedRevision{
 if(typeof text!=="string"||!Array.isArray(changes)||!Array.isArray(atomEdits)||atomEdits.length>250)fail("invalid changes");
 if(!claim.editable){
  if(changes.length||atomEdits.length!==1||typeof atomEdits[0]?.id!=="string"||typeof atomEdits[0]?.text!=="string")fail("only one explicit formula allowed for readonly block");
  return validateFormulaEdit(text,claim,atomEdits[0].id,atomEdits[0].text);
 }
 const b=canonicalBlock(text,claim);
 const prose=changes.length?validateRevision(text,b,changes).edits:[];
 const edits=[...prose],byAtom=new Map<string,TextEdit[]>(),seen=new Set<string>();
 const locals=localTargets(b),formulaIds=new Set(formulaTargets(b).map(t=>t.id));
 for(const item of atomEdits){
  if(!item||typeof item.id!=="string"||typeof item.text!=="string"||seen.has(item.id))fail("duplicate or invalid atom edit");
  seen.add(item.id);
  let atomPatch:TextEdit[];
  if(formulaIds.has(item.id))atomPatch=validateFormulaEdit(text,b,item.id,item.text).edits;
  else{
   const target=locals.find(x=>x.id===item.id);if(!target)fail("missing or readonly atom");
   const replacement=checkedLocal(b,target,item.text);
   atomPatch=replacement===target.tex?[]:[{start:target.start,end:target.end,text:replacement}];
  }
  byAtom.set(item.id,atomPatch);edits.push(...atomPatch);
 }
 edits.sort((a,b)=>a.start-b.start||a.end-b.end);
 for(let i=1;i<edits.length;i++)if(edits[i-1].end>edits[i].start)fail("overlapping changes");
 if(!edits.length)return {edits:[],result:text};
 const result=apply(text,edits),shift=edits.reduce((n,e)=>n+delta(e),0);
 const before=parseSource(text,b.uri),after=parseSource(result,b.uri),index=before.findIndex(x=>x.id===b.id);
 if(index<0||after.length!==before.length)fail("document block topology changed");
 for(let i=0;i<before.length;i++){
  if(i===index)continue;
  const o=before[i],n=after[i],d=i>index?shift:0;
  if(n.start!==o.start+d||n.end!==o.end+d||n.rawHash!==o.rawHash||n.source!==o.source||n.kind!==o.kind||n.editable!==o.editable)fail("unrelated source block changed");
 }
 const next=after[index];
 if(next.kind!==b.kind||next.start!==b.start||next.end!==b.end+shift||!next.editable||next.atoms.length!==b.atoms.length)fail("protected block mapping changed");
 for(let i=0;i<b.atoms.length;i++){
  const old=b.atoms[i],now=next.atoms[i],patch=byAtom.get(old.id)??[];
  const local=patch.map(e=>({start:e.start-old.start,end:e.end-old.start,text:e.text}));
  if(local.some(e=>e.start<0||e.end>old.text.length))fail("edit escapes its intended atom");
  const expected=apply(old.text,local),priorShift=edits.filter(e=>e.end<=old.start).reduce((n,e)=>n+delta(e),0);
  if(now.id!==old.id||now.kind!==old.kind||now.start!==old.start+priorShift||now.end!==now.start+expected.length||now.text!==expected)fail("declared atom edits changed or joined an unrelated protected atom");
 }
 return {edits,result};
}


export function isExplicitRichParagraph(block:SourceBlock):boolean{
  if(!block.editable||block.kind!=="paragraph")return false;
  const targets=new Map(inlineTargets(block).map(t=>[t.id,t]));
  for(const atom of block.atoms){
   if(atom.kind==="whitespace")continue;
   const target=targets.get(atom.id);if(!target)return false;
   if(target.kind==="formula"){
    const raw=atom.text;let body:string|undefined;
    if(raw.startsWith("\\(")&&raw.endsWith("\\)"))body=raw.slice(2,-2);
    else if(raw.startsWith("$")&&!raw.startsWith("$$")&&raw.endsWith("$"))body=raw.slice(1,-1);
    // Reject hidden label/tag/citation/comment suffixes: deleting this atom
    // must never delete an unrelated protected definition or metadata field.
    if(body===undefined||body.trim()!==target.tex)return false;
   }
   if(target.kind==="reference"){
    const m=REFERENCE.exec(atom.text);if(!m)return false;
    // The reference-key editor retains the existing optional arguments, but
    // an entire rich replacement must independently validate those arguments.
    for(const opt of m[1].matchAll(/\[([^\]]*)\]/gu))if(!/^[A-Za-z0-9 .,:;()\/+\-]*$/u.test(opt[1]))return false;
   }
  }
  return true;
}
/** Explicit user-entered full paragraph LaTeX. Unlike AI prose revision this
 * authorizes additions/removals/reordering of independently verified inline
 * facts; never authorizes comments, labels, unknown commands or layout.
 * Callers must present a confirmation and execute this single exact edit. */
export function validateExplicitRichEdit(text:string,claim:SourceBlock,newSource:string):ValidatedRevision{
 if(typeof text!=="string"||typeof newSource!=="string"||newSource.length>100000)fail("invalid explicit paragraph input");
 const b=canonicalBlock(text,claim);
 if(b.kind!=="paragraph")fail("only an ordinary editable paragraph supports explicit rich replacement");

 if(!isExplicitRichParagraph(b))fail("original paragraph contains locks not authorized for rich replacement; use exact native source editing");
 if(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f-\u009f\u2028\u2029\uFEFF\p{Cf}\p{Cs}]/u.test(newSource)||/\r(?!\n)/u.test(newSource))fail("invalid control characters or line endings");
 // Normalize only platform newline representation; mixed originals are
 // ambiguous, so never guess which individual line ending should be replaced.
 const oldCRLF=b.source.includes("\r\n"),oldLF=b.source.replaceAll("\r\n","").includes("\n");
 if(oldCRLF&&oldLF&&newSource!==b.source)fail("mixed original line endings require exact native editing");
 let replacement=newSource;
 if(!(oldCRLF&&oldLF)){
  const useCRLF=oldCRLF||(!oldLF&&text.includes("\r\n")&&!text.replaceAll("\r\n","").includes("\n"));
  replacement=newSource.replaceAll("\r\n","\n");
  if(useCRLF)replacement=replacement.replaceAll("\n","\r\n");
 }
 const leading=(s:string)=>/^[ \t\r\n]*/u.exec(s)![0],trailing=(s:string)=>/[ \t\r\n]*$/u.exec(s)![0];
 if(!replacement.trim()||leading(b.source)!==leading(replacement)||trailing(b.source)!==trailing(replacement)||/(?:\r\n|\n)[ \t]*(?:\r\n|\n)/u.test(replacement))fail("paragraph boundary or blank-line structure changed");
 if(replacement===b.source)return {edits:[],result:text};
 const result=text.slice(0,b.start)+replacement+text.slice(b.end),d=replacement.length-b.source.length;
 const before=parseSource(text,b.uri),after=parseSource(result,b.uri),index=before.findIndex(x=>x.id===b.id);
 if(index<0||after.length!==before.length)fail("replacement changes document block topology");
 const candidate=after[index];
 if(candidate.start!==b.start||candidate.end!==b.end+d||candidate.source!==replacement||!isExplicitRichParagraph(candidate))fail("replacement is not one fully validated rich paragraph");
 for(let i=0;i<before.length;i++){
  if(i===index)continue;
  const a=before[i],n=after[i],shift=i>index?d:0;
  if(n.start!==a.start+shift||n.end!==a.end+shift||n.source!==a.source||n.rawHash!==a.rawHash||n.kind!==a.kind||n.editable!==a.editable||
    n.atoms.length!==a.atoms.length||n.slots.length!==a.slots.length||
    !a.atoms.every((s,j)=>s.id===n.atoms[j].id&&s.kind===n.atoms[j].kind&&s.text===n.atoms[j].text&&s.start+shift===n.atoms[j].start&&s.end+shift===n.atoms[j].end)||
    !a.slots.every((s,j)=>s.id===n.slots[j].id&&s.text===n.slots[j].text&&s.start+shift===n.slots[j].start&&s.end+shift===n.slots[j].end))fail("unrelated source mapping changed");
 }
 return {result,edits:[{start:b.start,end:b.end,text:replacement}]};
}

