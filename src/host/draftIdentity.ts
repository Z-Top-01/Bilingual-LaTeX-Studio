import { hashText, modelText, type SourceBlock } from '../core/sourcemap';
import { formulaRanges } from '../core/formula';
import { editableCellRanges } from '../core/table';
import { inlineTargets } from '../core/inlineEdit';
import type { StoredDraft, CommittedTranslation } from './store';

const digest=(fields:unknown[])=>hashText(JSON.stringify(fields));

// Relative UTF-16 offsets allow a three-way merge to check the original
// paragraph in isolation. The document and absolute range are bound separately.
export function sourceMapHash(b:SourceBlock):string {
  return digest(['source-map-v1',b.kind,b.rawHash,b.editable,
    b.slots.map(x=>[x.id,x.start-b.start,x.end-b.start,x.text]),
    b.atoms.map(x=>[x.id,x.kind,x.start-b.start,x.end-b.start,x.text]),
    formulaRanges(b),b.kind==='table'?editableCellRanges(b):[],
    b.editable?inlineTargets(b).map(x=>[x.id,x.kind,x.tex]):[]]);
}

function targetHash(d:StoredDraft):string {
  return digest(['draft-v1',d.uri,d.id,d.kind,d.sourceStart,d.sourceEnd,d.baseHash,
    d.baseDocumentHash,d.mapHash,d.operationType,d.formulaId,d.tableId,d.cellId,
    d.atomEdits,d.explicitRichSource,d.revision,d.baseChinese,d.text]);
}

// Only called when staging user input. Never populate an absent binding on load.
export function bindDraft(d:StoredDraft,b:SourceBlock,originalMap?:string):void {
  d.mapHash=originalMap??sourceMapHash(b);
  d.targetHash=targetHash(d);
}

export function intactDraft(d:StoredDraft):boolean {
  return !!d.mapHash&&d.targetHash===targetHash(d)&&d.baseHash===hashText(d.source)
    &&d.sourceEnd-d.sourceStart===d.source.length;
}

export function matchesBase(d:StoredDraft,b:SourceBlock):boolean {
  return intactDraft(d)&&d.uri===b.uri&&d.source===b.source&&d.mapHash===sourceMapHash(b);
}

// A prepared merge targets the current text, not necessarily the original
// draft base. Bind its own map, changes and operation ID to that exact snapshot.
export function researchBinding(d:StoredDraft,b:SourceBlock):string {
  const p=d.preparedResearch!;
  return digest(['research-v1',d.targetHash,p.id,p.baseHash,p.documentHash,
    p.start,p.end,p.changes,sourceMapHash(b)]);
}

export function matchesResearch(d:StoredDraft,b:SourceBlock,documentHash:string):boolean {
  const p=d.preparedResearch;
  return !!p&&intactDraft(d)&&d.operationType==='revise'&&!d.explicitRichSource&&!d.atomEdits?.length
    &&p.documentHash===documentHash&&d.uri===b.uri&&b.kind===d.kind&&b.rawHash===p.baseHash
    &&p.start===b.start&&p.end===b.end&&p.binding===researchBinding(d,b);
}

// The old workspace history is retained unchanged. A new author-approved record
// binds both the exact source map and ordered canonical marker identity.
const markerIdentity=(text:string)=>digest(['marker-sequence-v1',text.match(/\[\[LOCK_[A-Za-z0-9_-]+\]\]/g)??[]]);
export function bindCommitted(record:CommittedTranslation,b:SourceBlock):void {
  record.mapHash=sourceMapHash(b);
  record.markerHash=markerIdentity(modelText(b));
}
export function matchesCommitted(record:CommittedTranslation,b:SourceBlock):boolean {
  return typeof record.chinese==='string'&&!!record.chinese.trim()&&
    record.uri===b.uri&&record.hash===b.rawHash&&record.start===b.start&&record.end===b.end&&
    !!record.mapHash&&record.mapHash===sourceMapHash(b)&&!!record.markerHash&&
    record.markerHash===markerIdentity(modelText(b))&&record.markerHash===markerIdentity(record.chinese);
}
