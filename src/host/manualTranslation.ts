import {randomUUID} from "node:crypto";
import {hashText,modelText,parseSource,type SourceBlock,type ProtectedAtom} from "../core/sourcemap";
import {stripLatexComments} from "../core/comment";
import {isTranslationDirection,type TranslationDirection} from "../core/direction";
import {sourceMapHash} from "./draftIdentity";
import {checkReplacement} from "../core/safety";

export type ManualOriginKind="manual"|"machine";
export type ManualTranslationStatus="current"|"stale"|"retired";
export type ManualRetireReason="sync"|"replace"|"discard";
interface SourceIdentity {
 source:string;sourceStart:number;sourceEnd:number;sourceHash:string;mapHash:string;documentHash:string;
}
export interface ManualOrigin extends SourceIdentity {
 markerHash:string;
 /** Relative UTF-16 positions in origin.source; display evidence only. */
 atoms:ProtectedAtom[];
}
export interface ManualTranslationRecord extends SourceIdentity {
 id:string;revision:number;uri:string;direction:TranslationDirection;originKind:ManualOriginKind;
 text:string;origin:ManualOrigin;status:ManualTranslationStatus;createdAt:number;updatedAt:number;
 reason?:ManualRetireReason;integrity:string;
}
export interface ManualSourceChange {rangeOffset:number;rangeLength:number;text:string}
export interface ManualTranslationPreview {
 text:string;atoms:ProtectedAtom[];materialized:string;status:ManualTranslationStatus;originKind:ManualOriginKind;
}
const HASH=/^[a-f0-9]{64}$/u,UUID=/^[a-f0-9-]{36}$/u;
const MAX_SOURCE=250_000,MAX_TEXT=256_000,MAX_DOCUMENT=2_000_000,MAX_ATOMS=8192;
const digest=(v:unknown)=>hashText(JSON.stringify(v));
const markerPattern=/\[\[LOCK_[A-Za-z0-9_-]+\]\]/gu;
const tokens=(text:string)=>text.match(markerPattern)??[];
const markerHash=(parts:string[])=>digest(["manual-markers-v1",parts]);
function safeText(text:unknown,kind:ManualOriginKind):text is string{
 if(typeof text!=="string"||!text.trim()||text.length>MAX_TEXT||/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f-\u009f\p{Cf}\p{Cs}]/u.test(text))return false;
 const plain=text.replace(markerPattern,"");
 if(plain.includes("[[LOCK_"))return false;
 // Manual prose is never executable source. Reject newly typed raw scientific
 // numbers or TeX structural syntax; facts remain represented by old locks.
 // Machine carry-forward captures an already verified target from the host.
 if(kind==="manual"){try{checkReplacement(plain);}catch{return false;}}
 return true;
}
function sourceIdentity(b:SourceBlock,documentHash:string):SourceIdentity{
 if(!b.editable||!b.uri||!HASH.test(documentHash)||b.source.length>MAX_SOURCE||b.rawHash!==hashText(b.source)||b.end-b.start!==b.source.length)throw new Error("Invalid manual source block");
 return {source:b.source,sourceStart:b.start,sourceEnd:b.end,sourceHash:b.rawHash,mapHash:sourceMapHash(b),documentHash};
}
function integrity(r:Omit<ManualTranslationRecord,"integrity">|ManualTranslationRecord):string{
 const identity=(x:SourceIdentity)=>[x.source,x.sourceStart,x.sourceEnd,x.sourceHash,x.mapHash,x.documentHash];
 return digest(["manual-translation-v1",r.id,r.revision,r.uri,r.direction,r.originKind,r.text,r.status,r.createdAt,r.updatedAt,r.reason??null,
   identity(r),identity(r.origin),r.origin.markerHash,r.origin.atoms.map(a=>[a.id,a.kind,a.start,a.end,a.text])]);
}
function validIdentity(x:SourceIdentity):boolean{
 return !!x&&typeof x.source==="string"&&x.source.length<=MAX_SOURCE&&x.sourceHash===hashText(x.source)&&HASH.test(x.mapHash)&&HASH.test(x.documentHash)&&
  Number.isSafeInteger(x.sourceStart)&&x.sourceStart>=0&&Number.isSafeInteger(x.sourceEnd)&&x.sourceEnd-x.sourceStart===x.source.length;
}
const sameOrigin=(a:SourceIdentity,b:SourceIdentity)=>a.source===b.source&&a.sourceHash===b.sourceHash&&a.mapHash===b.mapHash;
export function validManualTranslationRecord(value:unknown):value is ManualTranslationRecord{
 try{
  const r=value as ManualTranslationRecord;
  if(!r||typeof r!=="object"||!UUID.test(r.id)||!Number.isSafeInteger(r.revision)||r.revision<1||typeof r.uri!=="string"||!r.uri||r.uri.length>8192||
     !isTranslationDirection(r.direction)||!["manual","machine"].includes(r.originKind)||!["current","stale","retired"].includes(r.status)||
     !Number.isSafeInteger(r.createdAt)||!Number.isSafeInteger(r.updatedAt)||r.updatedAt<r.createdAt||
     r.reason!==undefined&&!["sync","replace","discard"].includes(r.reason)||r.status!=="retired"&&r.reason!==undefined||
     !safeText(r.text,r.originKind)||!validIdentity(r)||!validIdentity(r.origin)||!Array.isArray(r.origin.atoms)||r.origin.atoms.length>MAX_ATOMS)return false;
  const ids=new Set<string>();let end=0;
  for(const a of r.origin.atoms){
   if(!a||typeof a.id!=="string"||!/^[A-Za-z0-9_-]+$/u.test(a.id)||ids.has(a.id)||typeof a.kind!=="string"||
      !Number.isSafeInteger(a.start)||!Number.isSafeInteger(a.end)||a.start<end||a.end<=a.start||a.end>r.origin.source.length||
      typeof a.text!=="string"||r.origin.source.slice(a.start,a.end)!==a.text)return false;
   ids.add(a.id);end=a.end;
  }
  const order=r.origin.atoms.map(a=>"[[LOCK_"+a.id+"]]");
  if(JSON.stringify(tokens(r.text))!==JSON.stringify(order)||r.origin.markerHash!==markerHash(order))return false;
  if(r.status==="current"&&!sameOrigin(r,r.origin)||r.status==="stale"&&sameOrigin(r,r.origin))return false;
  return HASH.test(r.integrity)&&r.integrity===integrity(r);
 }catch{return false;}
}
/** A fresh manual target or explicitly retained machine target. Call only
 * with the current canonical SourceBlock from the host, never a UI claim. */
export function createManualTranslation(b:SourceBlock,documentHash:string,direction:TranslationDirection,text:string,originKind:ManualOriginKind="manual"):ManualTranslationRecord{
 if(!isTranslationDirection(direction)||!["manual","machine"].includes(originKind)||!safeText(text,originKind))throw new Error("Invalid manual translation");
 const identity=sourceIdentity(b,documentHash);
 const atoms=b.atoms.map(a=>({...a,start:a.start-b.start,end:a.end-b.start})).sort((a,b)=>a.start-b.start);
 const markers=tokens(modelText(b));
 if(markers.length!==atoms.length||JSON.stringify(markers)!==JSON.stringify(tokens(text)))throw new Error("Manual translation changed protected marker order");
 const origin={...identity,markerHash:markerHash(markers),atoms};
 const now=Date.now(),r:ManualTranslationRecord={id:randomUUID(),revision:1,uri:b.uri,direction,originKind,text,origin,status:"current",createdAt:now,updatedAt:now,...identity,integrity:""};
 r.integrity=integrity(r);if(!validManualTranslationRecord(r))throw new Error("Invalid manual translation binding");return r;
}
export function matchesManualTranslation(r:ManualTranslationRecord,b:SourceBlock,documentHash:string,direction:TranslationDirection):boolean{
 if(!validManualTranslationRecord(r)||r.status==="retired"||r.uri!==b.uri||r.direction!==direction||r.documentHash!==documentHash)return false;
 try{const identity=sourceIdentity(b,documentHash);return r.sourceStart===identity.sourceStart&&r.sourceEnd===identity.sourceEnd&&sameOrigin(r,identity);}catch{return false;}
}
/** Only exact, independently located editor changes can transfer a target.
 * On ambiguous reopening or a crossing/edge insertion, retain copy-only. */
export function rebindManualTranslation(r:ManualTranslationRecord,oldDocument:string,newDocument:string,oldBlock:SourceBlock,newBlock:SourceBlock,changes:readonly ManualSourceChange[]):ManualTranslationRecord|undefined{
 try{
  if(typeof oldDocument!=="string"||typeof newDocument!=="string"||oldDocument.length>MAX_DOCUMENT||newDocument.length>MAX_DOCUMENT||
     !Array.isArray(changes)||!changes.length||changes.length>1024||!matchesManualTranslation(r,oldBlock,hashText(oldDocument),r.direction)||newBlock.uri!==r.uri||newBlock.kind!==oldBlock.kind)return;
  const sorted=[...changes].sort((a,b)=>a.rangeOffset-b.rangeOffset||a.rangeLength-b.rangeLength);
  let beforeDelta=0,insideDelta=0;
  for(let i=0;i<sorted.length;i++){
   const c=sorted[i],start=c.rangeOffset,end=start+c.rangeLength;
   if(!Number.isSafeInteger(start)||start<0||!Number.isSafeInteger(c.rangeLength)||c.rangeLength<0||end>oldDocument.length||typeof c.text!=="string")return;
   if(i&&((sorted[i-1].rangeOffset+sorted[i-1].rangeLength)>start||sorted[i-1].rangeOffset===start))return;
   if(start===end&&(start===oldBlock.start||start===oldBlock.end))return;
   const delta=c.text.length-c.rangeLength;
   if(end<=oldBlock.start)beforeDelta+=delta;
   else if(start>=oldBlock.end)continue;
   else if(start>=oldBlock.start&&end<=oldBlock.end)insideDelta+=delta;
   else return;
  }
  let applied=oldDocument;
  for(const c of sorted.reverse())applied=applied.slice(0,c.rangeOffset)+c.text+applied.slice(c.rangeOffset+c.rangeLength);
  if(applied!==newDocument||newBlock.start!==oldBlock.start+beforeDelta||newBlock.end!==oldBlock.end+beforeDelta+insideDelta)return;
  const canonical=(document:string,b:SourceBlock)=>parseSource(document,r.uri).find(x=>x.id===b.id&&x.start===b.start&&x.end===b.end&&x.kind===b.kind&&x.rawHash===b.rawHash&&x.source===b.source&&sourceMapHash(x)===sourceMapHash(b));
  if(!canonical(oldDocument,oldBlock)||!canonical(newDocument,newBlock))return;
  const identity=sourceIdentity(newBlock,hashText(newDocument));
  const next:ManualTranslationRecord={...r,...identity,revision:r.revision+1,updatedAt:Math.max(Date.now(),r.updatedAt),status:sameOrigin(identity,r.origin)?"current":"stale",integrity:""};
  next.integrity=integrity(next);return validManualTranslationRecord(next)?next:undefined;
 }catch{return undefined;}
}
export function retireManualTranslation(record:ManualTranslationRecord,reason:ManualRetireReason="sync"):ManualTranslationRecord{
 if(!validManualTranslationRecord(record)||record.status==="retired"||!["sync","replace","discard"].includes(reason))throw new Error("Invalid manual translation retirement");
 const r:ManualTranslationRecord={...record,revision:record.revision+1,status:"retired",reason,updatedAt:Math.max(Date.now(),record.updatedAt),integrity:""};
 r.integrity=integrity(r);return r;
}
/** Never use current source atoms to render a stale target. Copy uses its
 * original protected values only, suppressing actual TeX comments. */
export function manualTranslationPreview(record:ManualTranslationRecord):ManualTranslationPreview|undefined{
 if(!validManualTranslationRecord(record))return;
 const atoms=record.origin.atoms.map(a=>({...a}));
 const byId=new Map(atoms.map(a=>["[[LOCK_"+a.id+"]]",a]));
 const materialized=record.text.replace(markerPattern,k=>{
  const a=byId.get(k);return a?stripLatexComments(a.text):"";
 });
 return {text:record.text,atoms,materialized,status:record.status,originKind:record.originKind};
}
/** A record's immutable origin/text/identity must survive every revision. */
export function consecutiveManualRecords(old:ManualTranslationRecord,next:ManualTranslationRecord):boolean{
 return validManualTranslationRecord(old)&&validManualTranslationRecord(next)&&old.status!=="retired"&&
  old.id===next.id&&old.revision+1===next.revision&&old.uri===next.uri&&old.direction===next.direction&&old.originKind===next.originKind&&
  old.text===next.text&&old.createdAt===next.createdAt&&next.updatedAt>=old.updatedAt&&digest(old.origin)===digest(next.origin);
}
