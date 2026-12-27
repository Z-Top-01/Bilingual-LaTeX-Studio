import { hashText, parseSource, type SourceBlock } from "./sourcemap";

export interface RevisionChange { slotId:string; expectedOldText:string; replacement:string }
export interface TextEdit { start:number; end:number; text:string }
export interface ValidatedRevision { edits:TextEdit[]; result:string }

function fail(reason:string):never { throw new Error("Unsafe revision: "+reason); }
function exactOccurrences(haystack:string,needle:string):number[] {
  const out:number[]=[];
  for(let pos=haystack.indexOf(needle);pos!==-1;pos=haystack.indexOf(needle,pos+1)){
    out.push(pos);if(out.length>1)break;
  }
  return out;
}
export function checkReplacement(s:string):void {
  if(typeof s!=="string"||s.length>16384)fail("invalid replacement text");
  // Model-generated prose never introduces TeX, control codes, math, numeric evidence,
  // new line boundaries, or markup-like atoms. Ordinary punctuation/UTF-8 letters are allowed.
  if(/[\\{}$%#&_^~<>=≤≥±×÷％＝＋－\[\]\r\n\t\u0000-\u001F\u007F-\u009F\u2028\u2029\uFEFF]/u.test(s)||/\p{N}|\uFF05/u.test(s)||s.includes("[[LOCK_"))fail("replacement introduces protected syntax, data or line boundary");
  if(/[\uD800-\uDFFF]/u.test(s))fail("replacement contains an unpaired surrogate");
}
export function canonicalBlock(text:string,claimed:SourceBlock):SourceBlock {
  if(!claimed||typeof claimed.uri!=="string"||!Number.isSafeInteger(claimed.start)||!Number.isSafeInteger(claimed.end)||claimed.start<0||claimed.end>text.length||claimed.end<=claimed.start) fail("invalid block range");
  const exact=text.slice(claimed.start,claimed.end);
  if(hashText(exact)!==claimed.rawHash||exact!==claimed.source)fail("stale or mismatched source");
  const b=parseSource(text,claimed.uri).find(x=>x.id===claimed.id&&x.start===claimed.start&&x.end===claimed.end);
  if(!b||!b.editable||b.rawHash!==claimed.rawHash||b.kind!==claimed.kind)fail("block is no longer an editable canonical range");
  // Require the exact claimed snapshot, including each slot's identity and text. Never honor
  // range/atom/slot coordinates supplied by the model or webview.
  const exactSpan=(a:{id:string;start:number;end:number;text:string},c:{id:string;start:number;end:number;text:string}|undefined)=>!!c&&a.id===c.id&&a.start===c.start&&a.end===c.end&&a.text===c.text;
  if(!Array.isArray(claimed.slots)||!Array.isArray(claimed.atoms)||b.slots.length!==claimed.slots.length||b.atoms.length!==claimed.atoms.length||!b.slots.every((s,i)=>exactSpan(s,claimed.slots[i]))||!b.atoms.every((a,i)=>exactSpan(a,claimed.atoms[i])&&a.kind===claimed.atoms[i].kind))fail("block slot or atom mismatch");
  return b;
}
function sameLocks(before:SourceBlock,after:SourceBlock):boolean {
  return before.atoms.length===after.atoms.length&&before.atoms.every((atom,i)=>atom.text===after.atoms[i].text&&atom.kind===after.atoms[i].kind);
}

export function validateRevision(text:string,block:SourceBlock,changes:RevisionChange[]):ValidatedRevision {
  const before=canonicalBlock(text,block);
  if(!Array.isArray(changes)||changes.length>250)fail("invalid change list");
  const edits:TextEdit[]=[];
  for(const c of changes){
    if(!c||typeof c.slotId!=="string"||typeof c.expectedOldText!=="string"||c.expectedOldText.length===0||c.expectedOldText.length>16384)fail("expectedOldText must be nonempty exact source text");
    const slot=before.slots.find(s=>s.id===c.slotId);if(!slot)fail("unknown or protected slot");
    checkReplacement(c.replacement);
    const hits=exactOccurrences(slot.text,c.expectedOldText);
    if(hits.length!==1)fail("ambiguous or missing expected text in slot");
    const start=slot.start+hits[0],end=start+c.expectedOldText.length;
    if(text.slice(start,end)!==c.expectedOldText)fail("stale expected text");
    if(c.replacement===c.expectedOldText)continue;
    edits.push({start,end,text:c.replacement});
  }
  const sorted=edits.sort((a,b)=>a.start-b.start||a.end-b.end);
  for(let i=1;i<sorted.length;i++)if(sorted[i-1].end>sorted[i].start)fail("overlapping changes");
  let result=text;
  for(const e of sorted.slice().reverse())result=result.slice(0,e.start)+e.text+result.slice(e.end);
  if(!sorted.length)return {edits:[],result};

  // Re-lex after the patch. An otherwise plain edit can accidentally attach to a protected
  // command (e.g., delete its separating space) or create a token containing a locked numeral.
  // Require identical protected atom sequence and exact matching context after the change.
  const delta=sorted.reduce((d,e)=>d+e.text.length-(e.end-e.start),0);
  const next=parseSource(result,before.uri);
  const after=next.find(b=>b.start===before.start&&b.end===before.end+delta&&b.kind===before.kind);
  if(!after||!after.editable)fail("revision would change block structure or delete all prose");
  if(!sameLocks(before,after))fail("revision would alter or join a protected atom");
  // Verify all other original blocks still identify the same raw text at exact expected ranges;
  // this catches side effects on parser boundaries or unrelated context without reserializing TeX.
  const previous=parseSource(text,before.uri);
  const oldUnaffected=previous.filter(b=>b.id!==before.id);
  const rest=next.filter(b=>b.id!==after.id);
  if(oldUnaffected.length!==rest.length)fail("revision changes document block count");
  for(let i=0;i<oldUnaffected.length;i++){
    const old=oldUnaffected[i],n=rest[i];
    const shift=old.start>=before.end?delta:0;
    if(n.start!==old.start+shift||n.end!==old.end+shift||n.rawHash!==old.rawHash||n.kind!==old.kind)fail("revision affects unrelated document structure");
  }
  return {edits:sorted,result};
}



