import {createHash} from 'node:crypto';
import type {TranslationInput,ProviderConfig,SentenceTranslationItem,SentenceTranslationResult} from './provider';
import type {PersistentTranslationMemory} from '../host/translationMemory';
const LOCK=/\[\[LOCK_[A-Za-z0-9_-]+\]\]/g;
const TOKEN=/\[\[LOCK_[A-Za-z0-9_-]+\]\]/g;
const ABBREVIATION=/\b(?:e\.g|i\.e|et al|fig|eq|sec|ref|vs|cf|dr|mr|ms|prof|no|approx)\.$/iu;
export interface SentencePart {id:string;input:TranslationInput;lockKinds:string[];originalLocks:string[];separator:string}
export interface SentencePlan {source:string;parts:SentencePart[]}
export class OfflineTranslationMiss extends Error {readonly code='OFFLINE_MISS';constructor(){super('Offline mode: no verified cached translation.');this.name='OfflineTranslationMiss';}}
/** No heuristic sentence slicing of translated text. Only literal, conservative
 * source sentence boundaries with ordinary whitespace and independent clauses.
 * Ambiguous abbreviations, quotation boundaries and short fragments fall back. */
export function planSentences(input:TranslationInput,lockKinds:readonly string[]):SentencePlan|undefined{
  if(input.context||input.text.length>24_000)return undefined;
  const locks=input.text.match(LOCK)??[];if(locks.length!==lockKinds.length)return undefined;
  const parts:SentencePart[]=[];let start=0,lockOffset=0;
  const boundaries=[...input.text.matchAll(/[.!?][ \t]+(?=[A-Z])/gu)];
  for(const boundary of boundaries){
    const at=boundary.index!,end=at+1;
    const prior=input.text.slice(start,end);
    if(ABBREVIATION.test(prior)||/\b[A-Z]\.$/u.test(prior))continue;
    const sep=boundary[0].slice(1);
    if(!add(prior,sep))return undefined;start=at+boundary[0].length;
  }
  if(!add(input.text.slice(start),''))return undefined;
  if(parts.length<2||parts.length>6||lockOffset!==locks.length)return undefined;
  return {source:input.text,parts};
  function add(source:string,separator:string){
    const plain=source.replace(LOCK,' ');
    if((plain.match(/[A-Za-z]+/g)??[]).length<4||/^(?:\s|[\[\]])*(?:It|They|This|These|Those|Such|Therefore|However|Moreover|Thus|Hence|Consequently)\b/u.test(plain))return false;
    const originalLocks=source.match(LOCK)??[];
    const kinds=lockKinds.slice(lockOffset,lockOffset+originalLocks.length);lockOffset+=originalLocks.length;
    let n=0;const local=source.replace(LOCK,()=> '[[LOCK_s'+(++n)+']]');
    parts.push({id:'s'+parts.length,input:{text:local,blockId:input.blockId,lockKinds:[...kinds]},lockKinds:[...kinds],originalLocks,separator});
    return true;
  }
}
export function sentenceCacheKey(mode:ProviderConfig['mode'],part:SentencePart){
  return createHash('sha256').update(JSON.stringify(['bls-sentence-memory',1,'en-zh',mode==='mock'?'mock':'real',part.input.text,part.lockKinds])).digest('hex');
}
function valid(part:SentencePart,value:string):boolean{
  if(typeof value!=='string'||!value.trim()||value.length>256_000)return false;
  const prose=value.replace(TOKEN,'');
  return JSON.stringify(value.match(TOKEN)??[])===JSON.stringify(part.input.text.match(TOKEN)??[])&&/[\p{L}]/u.test(prose)&&
    !/\[\[|\]\]|\bLOCK[_\s-]+(?:[a-z]\d+|\d+)\b|\\/iu.test(prose.normalize('NFKC'));
}
export async function resolveSentenceTranslation(plan:SentencePlan,options:{mode:ProviderConfig['mode'];memory:PersistentTranslationMemory;signal?:AbortSignal;force?:boolean;offline?:boolean},
 generateBatch:(items:ReadonlyArray<SentenceTranslationItem>,signal?:AbortSignal)=>Promise<Array<SentenceTranslationResult>>):Promise<{value:string;reused:number;total:number}>{
  if(options.force)throw Error('Forced paragraph refresh bypasses sentence memory');
  const byKey=new Map<string,SentencePart>();for(const part of plan.parts){const key=sentenceCacheKey(options.mode,part);if(!byKey.has(key))byKey.set(key,part);}
  const result=await options.memory.resolveBatch([...byKey].map(([key,part])=>({key,validate:v=>valid(part,v)})),options.signal,async missing=>{
    if(options.offline)throw new OfflineTranslationMiss();
    const selected=missing.map(key=>({key,part:byKey.get(key)!}));
    const items=selected.map(({part})=>({id:part.id,input:part.input}));
    const values=await generateBatch(items,options.signal);
    if(values.length!==items.length||new Set(values.map(v=>v.id)).size!==items.length)throw Error('Invalid sentence batch');
    const map=new Map<string,string>();
    for(const {key,part} of selected){const v=values.find(v=>v.id===part.id);if(!v||!valid(part,v.value))throw Error('Invalid sentence batch');map.set(key,v.value);}
    return map;
  });
  let reused=0;
  const value=plan.parts.map(part=>{const hit=result.get(sentenceCacheKey(options.mode,part))!;if(hit.cacheHit)reused++;let n=0;return hit.value.replace(TOKEN,()=>part.originalLocks[n++])+part.separator;}).join('');
  if(JSON.stringify(value.match(TOKEN)??[])!==JSON.stringify(plan.source.match(TOKEN)??[]))throw Error('Invalid reconstructed sentence locks');
  return {value,reused,total:plan.parts.length};
}
