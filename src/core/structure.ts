import { parseSource, type SourceBlock } from "./sourcemap";
import { canonicalBlock, checkReplacement, type ValidatedRevision } from "./safety";
import { isExplicitRichParagraph } from "./inlineEdit";
import {isTranslationDirection,type TranslationDirection} from "./direction";

function fail(reason:string):never { throw new Error("Unsafe structure operation: "+reason); }

function locate(text:string,claimed:SourceBlock):{b:SourceBlock;all:SourceBlock[];index:number} {
  const b=canonicalBlock(text,claimed);
  if(b.kind!=="paragraph")fail("Only ordinary editable paragraph blocks support structure operations");
  const all=parseSource(text,b.uri),index=all.findIndex(x=>x.id===b.id);
  if(index<0)fail("Paragraph cannot be located in current document");
  return {b,all,index};
}
function blankSeparator(text:string,start:number,end:number):"\n"|"\r\n"|undefined{
  if(start<0||end<=start)return undefined;
  const s=text.slice(start,end);
  if(!/^(?:[ \t]*(?:\r\n|\n)){2,}[ \t]*$/.test(s))return undefined;
  const endings=s.match(/\r\n|\n/g);
  if(!endings||endings.length<2||endings.some(x=>x!==endings[0]))return undefined;
  return endings[0] as "\n"|"\r\n";
}
function sameBlock(old:SourceBlock,next:SourceBlock,shift:number):boolean {
  return next.kind===old.kind && next.uri===old.uri && next.editable===old.editable &&
    next.start===old.start+shift && next.end===old.end+shift &&
    old.source===next.source && next.rawHash===old.rawHash &&
    old.slots.length===next.slots.length&&old.atoms.length===next.atoms.length&&
    old.slots.every((s,i)=>s.id===next.slots[i].id&&s.text===next.slots[i].text&&s.start+shift===next.slots[i].start&&s.end+shift===next.slots[i].end)&&
    old.atoms.every((s,i)=>s.id===next.atoms[i].id&&s.kind===next.atoms[i].kind&&s.text===next.atoms[i].text&&s.start+shift===next.atoms[i].start&&s.end+shift===next.atoms[i].end);
}
function plainParagraph(b:SourceBlock):boolean {
  return b.editable&&b.kind==="paragraph"&&b.atoms.every(a=>a.kind==="whitespace"&&/^[ \t\r\n]*$/.test(a.text));
}
function richParagraph(b:SourceBlock):boolean{return isExplicitRichParagraph(b);}
function editableParagraph(b:SourceBlock|undefined):b is SourceBlock {
  return !!b&&b.kind==="paragraph"&&b.editable;
}

/** Insert a single generated prose paragraph directly after the selected existing paragraph.
 * The existing blank separator remains intact; the new gap uses the same LF/CRLF convention.
 * Only explicit caller-confirmed structure edits may invoke this validator. */
function insertParagraph(text:string,block:SourceBlock,english:string,rich:boolean,direction:TranslationDirection):ValidatedRevision {
  const {b,all,index}=locate(text,block);
  if(!isTranslationDirection(direction))fail("Invalid translation direction");
  if(typeof english!=="string"||english.trim()!==english||!english.length||!(direction==="zh-to-en"?/\p{Script=Han}/u.test(english):/[A-Za-z]/.test(english)))fail(direction==="zh-to-en"?"New paragraph must contain ordinary Chinese source prose":"New paragraph must be nonempty trimmed English prose");
  if(rich){if(english.length>16384||/[\r\n\u0000-\u001f\u007f-\u009f\p{Cf}\p{Cs}]/u.test(english))fail("Invalid explicit paragraph text");}
  else checkReplacement(english);
  const next=all[index+1];
  if(!editableParagraph(next))fail("The next source block must be an ordinary editable paragraph");
  const eol=blankSeparator(text,b.end,next.start);
  if(!eol)fail("The selected paragraph has no safe static blank-line boundary after it");
  const insertion=eol+eol+english;
  const result=text.slice(0,b.end)+insertion+text.slice(b.end);
  const reparsed=parseSource(result,b.uri);
  if(reparsed.length!==all.length+1)fail("Insert would not produce exactly one new paragraph");
  const newBlock=reparsed[index+1];
  const insertedStart=b.end+eol.length*2;
  if(!(rich?richParagraph(newBlock):plainParagraph(newBlock))||newBlock.start!==insertedStart||newBlock.end!==insertedStart+english.length||newBlock.source!==english)fail("New prose is not one independent plain paragraph");
  if(direction==="zh-to-en"){
    const prose=newBlock.slots.map(s=>s.text).join("");
    if(!/\p{Script=Han}/u.test(prose)||[...prose].some(ch=>/\p{L}/u.test(ch)&&!/[\p{Script=Han}\p{Script=Latin}]/u.test(ch)))fail("New paragraph needs ordinary Han prose; formulas or locked metadata are not sufficient.");
  }
  for(let i=0;i<all.length;i++){
    const n=reparsed[i<=index?i:i+1];
    if(!sameBlock(all[i],n,i<=index?0:insertion.length))fail("Insert alters an existing block or protected boundary");
  }
  return {edits:[{start:b.end,end:b.end,text:insertion}],result};
}

export function validateInsertParagraph(text:string,block:SourceBlock,english:string,direction:TranslationDirection="en-to-zh"):ValidatedRevision{return insertParagraph(text,block,english,false,direction);}
/** Explicit user-entered, confirmed rich text only; never use for AI generated prose. */
export function validateInsertRichParagraph(text:string,block:SourceBlock,english:string,direction:TranslationDirection="en-to-zh"):ValidatedRevision{return insertParagraph(text,block,english,true,direction);}
/** Delete a plain selected paragraph. Keep one adjacent existing separator; remove
 * the other separator together with the paragraph. No protected scientific facts,
 * comments, LaTeX constructs or unknown structures can be deleted by this operation. */
function deleteParagraph(text:string,block:SourceBlock,rich:boolean):ValidatedRevision {
  const {b,all,index}=locate(text,block);
  if(!(rich?richParagraph(b):plainParagraph(b)))fail("Paragraph contains protected commands, symbols, facts, math or comments");
  const previous=all[index-1],next=all[index+1];
  if(!previous&&!next)fail("No adjacent paragraph separator to preserve");
  if(previous&&!editableParagraph(previous))fail("The preceding block is not an ordinary editable paragraph");
  if(next&&!editableParagraph(next))fail("The following block is not an ordinary editable paragraph");
  const before=previous?blankSeparator(text,previous.end,b.start):undefined;
  const after=next?blankSeparator(text,b.end,next.start):undefined;
  if(previous&&!before || next&&!after)fail("No safe static blank-line boundary");
  if(before&&after&&before!==after)fail("Mixed adjacent newline conventions");
  // At physical edges ensure bytes outside all represented blocks are only plain whitespace.
  if(!previous&&!/^[ \t\r\n]*$/.test(text.slice(0,b.start)))fail("Unsafe leading context");
  if(!next&&!/^[ \t\r\n]*$/.test(text.slice(b.end)))fail("Unsafe trailing context");
  const start=next?b.start:previous!.end;
  const end=next?next.start:b.end;
  const result=text.slice(0,start)+text.slice(end);
  const reparsed=parseSource(result,b.uri);
  if(reparsed.length!==all.length-1)fail("Deletion would alter the remaining block count");
  const delta=end-start;
  for(let i=0,j=0;i<all.length;i++){
    if(i===index)continue;
    const old=all[i],n=reparsed[j++];
    if(!sameBlock(old,n,old.start>=end?-delta:0))fail("Deletion alters unrelated source or merges blocks");
  }
  return {edits:[{start,end,text:""}],result};
}


export function validateDeleteParagraph(text:string,block:SourceBlock):ValidatedRevision{return deleteParagraph(text,block,false);}
/** Explicit user-confirmed deletion of safe inline facts only, never labels/comments. */
export function validateDeleteRichParagraph(text:string,block:SourceBlock):ValidatedRevision{return deleteParagraph(text,block,true);}
