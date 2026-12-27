import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import { randomUUID } from 'node:crypto';

import {storedDirection,isTranslationDirection,type TranslationDirection} from '../core/direction';
import {validManualTranslationRecord,consecutiveManualRecords,type ManualTranslationRecord} from './manualTranslation';
import {ManualTranslationJournal} from './manualTranslationJournal';
import type { InlineEdit } from '../core/inlineEdit';
import type { ResearchAnnotation,ResearchRevision } from './researchState';

export interface StoredDraft {
  direction?:TranslationDirection;
  mapHash?:string; targetHash?:string;
  atomEdits?:InlineEdit[];explicitRichSource?:string;preparedResearch?:{binding?:string;id:string;summary:string;baseHash:string;documentHash:string;start:number;end:number;changes:import('../core/safety').RevisionChange[]};
  uri:string; id:string; kind:string; source:string; sourceStart:number; sourceEnd:number;
  baseHash:string; baseDocumentHash?:string; baseChinese:string; text:string; revision:number; savedAt:number; operationType?:'revise'|'insert'|'delete'|'formula'|'table'; formulaId?:string; tableId?:string; cellId?:string;
}
export interface StoredOperation {
  direction?:TranslationDirection;
  id:string; uri:string; blockId:string; baseHash:string; revision:number;
  beforeHash:string; afterHash:string; status:'pending'|'applied'|'failed'; savedAt:number;
}
export interface CommittedTranslation {direction?:TranslationDirection;uri:string;hash:string;start:number;end:number;documentHash:string;chinese:string;at:number;mapHash?:string;markerHash?:string}
export type SourceEditPolicy="sync"|"keep";
export interface DocumentDirectionPreference {direction:TranslationDirection;cacheOnlyUntilSync:boolean}
export interface StoreData {
  documentDirections?:Record<string,DocumentDirectionPreference>;
  sourceEditPolicies?:Record<string,SourceEditPolicy>;manualTranslationRecords?:ManualTranslationRecord[];
  version:1; drafts:StoredDraft[]; operations:StoredOperation[];
  annotations:ResearchAnnotation[]; researchRevisions:ResearchRevision[]; projectGlossaries:Record<string,Record<string,string>>;
  translations:unknown; committed:CommittedTranslation[]; history:Array<{at:number,uri:string,blockId:string,operationId:string,summary:string,status:string}>;
}
const empty = ():StoreData=>({version:1,documentDirections:{},sourceEditPolicies:{},manualTranslationRecords:[],drafts:[],operations:[],translations:[],committed:[],history:[],annotations:[],researchRevisions:[],projectGlossaries:{}});
export class LocalStore {
  data:StoreData=empty();
  private queue:Promise<void>=Promise.resolve();
  private loaded=false;
  private failure:string|undefined;
  private readonly manualJournal:ManualTranslationJournal;
  constructor(readonly directory:string) {this.manualJournal=new ManualTranslationJournal(directory);}
  get filename(){return path.join(this.directory,'studio-state-v1.json');}
  async load():Promise<void>{
    if(this.loaded)return;
    await fs.mkdir(this.directory,{recursive:true});
    try{
      const q=JSON.parse(await fs.readFile(this.filename,'utf8'));
      if(q.version!==1||!Array.isArray(q.drafts)||!Array.isArray(q.operations)||!Array.isArray(q.history))throw new Error('Unsupported state');
      this.data={...empty(),...q};if(!Array.isArray(this.data.committed))this.data.committed=[];
      if(!Array.isArray(this.data.annotations)||!Array.isArray(this.data.researchRevisions)||!this.data.projectGlossaries||typeof this.data.projectGlossaries!=='object'||Array.isArray(this.data.projectGlossaries))throw new Error('Invalid research metadata');
    }catch(e:any){
      if(e?.code!=='ENOENT'){
        // Never overwrite an unreadable store. Preserve it for user recovery.
        this.failure='本地草稿库无法读取；已保留原文件，暂停自动写入。';
      }
    }
    // Recover independent immutable correction history even if a concurrent
    // whole-state snapshot omitted it. Keep malformed master data untouched.
    if(Array.isArray(this.data.manualTranslationRecords)){
      this.data.manualTranslationRecords=await this.manualJournal.load(this.data.manualTranslationRecords);
      // Migrate valid legacy-only history at first open, before another
      // instance can overwrite the old whole-state snapshot.
      if(!this.failure&&!this.manualJournal.unavailable){try{await this.manualJournal.persist(this.data.manualTranslationRecords);}catch{this.manualJournal.unavailable=true;}}
    }else this.manualJournal.unavailable=true;
    if(this.failure)this.manualJournal.unavailable=true;
    this.loaded=true;
  }
  get error(){return this.failure;}
  save():Promise<void>{
    if(this.failure)return Promise.reject(new Error(this.failure));
    const serialized=JSON.stringify(this.data),manualRows=Array.isArray(this.data.manualTranslationRecords)?structuredClone(this.data.manualTranslationRecords):[];
    const work=this.queue.catch(()=>{}).then(async()=>{
      const temp=this.filename+'.'+randomUUID()+'.tmp';
      try{
        await fs.mkdir(this.directory,{recursive:true});
        // Journal first: a later whole-state overwrite or crash cannot erase
        // an already durable correction. No model/provider involvement.
        if(this.manualJournal)await this.manualJournal.persist(manualRows);
        await fs.writeFile(temp,serialized,{encoding:'utf8',mode:0o600,flag:'wx'});
        const h=await fs.open(temp,'r+'); try{await h.sync();}finally{await h.close();}
        await fs.rename(temp,this.filename);
      }catch(e){
        await fs.unlink(temp).catch(()=>{});
        throw e;
      }
    });
    this.queue=work;
    return work;
  }
  async flush(){await this.queue;}
  sourceEditPolicy(uri:string):SourceEditPolicy{
    const records=this.data.sourceEditPolicies;
    if(typeof uri!=="string"||records===undefined)return "sync";
    if(!records||typeof records!=="object"||Array.isArray(records))return "keep";
    if(!Object.hasOwn(records,uri))return "sync";
    const value=records[uri];return value==="sync"||value==="keep"?value:"keep";
  }
  setSourceEditPolicy(uri:string,policy:SourceEditPolicy):void{
    if(typeof uri!=="string"||!uri||uri.length>8192||/[\u0000-\u001f\u007f]/u.test(uri)||!(policy==="sync"||policy==="keep"))throw new Error("Invalid source edit policy");
    const old=this.data.sourceEditPolicies,records:Record<string,SourceEditPolicy>=Object.assign(Object.create(null),old&&typeof old==="object"&&!Array.isArray(old)?old:{});
    records[uri]=policy;this.data.sourceEditPolicies=records;
  }
  clearSourceEditPolicy(uri:string):void{
    const old=this.data.sourceEditPolicies;if(typeof uri!=="string"||!old||typeof old!=="object"||Array.isArray(old)||!Object.hasOwn(old,uri))return;
    const records:Record<string,SourceEditPolicy>=Object.assign(Object.create(null),old);delete records[uri];this.data.sourceEditPolicies=records;
  }
  /** Immutable revision chains; malformed/damaged chains remain stored for
   * manual recovery but cannot attach to any live document. */
  manualTranslations(uri:string,direction:TranslationDirection):ManualTranslationRecord[]{
    if(!isTranslationDirection(direction)||!Array.isArray(this.data.manualTranslationRecords)||this.manualJournal?.unavailable)return [];
    const last=new Map<string,ManualTranslationRecord>(),invalid=new Set<string>();
    for(const value of this.data.manualTranslationRecords){
      const id=value?.id;if(typeof id!=="string")continue;
      if(!validManualTranslationRecord(value)){invalid.add(id);continue;}
      const previous=last.get(id);
      if(previous?!consecutiveManualRecords(previous,value):value.revision!==1)invalid.add(id);
      last.set(id,value);
    }
    return [...last.values()].filter(r=>!invalid.has(r.id)&&!this.manualJournal?.blocked.has(r.id)&&r.uri===uri&&r.direction===direction&&r.status!=="retired").map(r=>structuredClone(r));
  }
  manualTranslationHistory(uri:string,direction:TranslationDirection):ManualTranslationRecord[]{
    if(!isTranslationDirection(direction)||!Array.isArray(this.data.manualTranslationRecords))return [];
    return this.data.manualTranslationRecords.filter(r=>validManualTranslationRecord(r)&&r.uri===uri&&r.direction===direction).sort((a,b)=>a.updatedAt-b.updatedAt||a.createdAt-b.createdAt||a.id.localeCompare(b.id)||a.revision-b.revision).map(r=>structuredClone(r));
  }
  manualTranslationConflicts(uri:string,direction:TranslationDirection):ManualTranslationRecord[]{
    return this.manualTranslationHistory(uri,direction).filter(r=>this.manualJournal?.unavailable||this.manualJournal?.blocked.has(r.id));
  }
  putManualTranslation(record:ManualTranslationRecord):void{
    if(this.manualJournal?.unavailable||this.manualJournal?.blocked.has(record.id)||!validManualTranslationRecord(record))throw new Error("Invalid manual translation record");
    const all=this.data.manualTranslationRecords;
    if(all!==undefined&&!Array.isArray(all))throw new Error("Unreadable manual translation store");
    const rows=all??[],same=rows.filter(r=>r?.id===record.id);
    if(!same.length){if(record.revision!==1)throw new Error("Invalid manual translation revision");}
    else{
      let previous:ManualTranslationRecord|undefined;
      for(const r of same){if(!validManualTranslationRecord(r)||(previous?!consecutiveManualRecords(previous,r):r.revision!==1))throw new Error("Damaged manual translation chain");previous=r;}
      if(!previous||!consecutiveManualRecords(previous,record))throw new Error("Stale manual translation revision");
    }
    // Copy so callers cannot mutate prior stored history through aliases.
    this.data.manualTranslationRecords=[...rows,structuredClone(record)];
  }
  documentDirection(uri:string):DocumentDirectionPreference|undefined{
    const records=this.data.documentDirections;if(typeof uri!=="string"||!records||typeof records!=="object"||Array.isArray(records)||!Object.hasOwn(records,uri))return;
    const value=records[uri];if(!value||typeof value!=="object"||!Object.hasOwn(value,"direction")||!Object.hasOwn(value,"cacheOnlyUntilSync")||!isTranslationDirection(value.direction)||typeof value.cacheOnlyUntilSync!=="boolean")return;
    return {direction:value.direction,cacheOnlyUntilSync:value.cacheOnlyUntilSync};
  }
  setDocumentDirection(uri:string,direction:TranslationDirection,cacheOnlyUntilSync:boolean):void{
    if(typeof uri!=="string"||!uri||uri.length>8192||/[\u0000-\u001f\u007f]/u.test(uri)||!isTranslationDirection(direction)||typeof cacheOnlyUntilSync!=="boolean")throw new Error("Invalid document direction");
    const old=this.data.documentDirections,records:Record<string,DocumentDirectionPreference>=Object.assign(Object.create(null),old&&typeof old==="object"&&!Array.isArray(old)?old:{});
    records[uri]={direction,cacheOnlyUntilSync};this.data.documentDirections=records;
  }
  clearDocumentDirection(uri:string):void{
    if(typeof uri!=="string"||!uri||uri.length>8192||/[\u0000-\u001f\u007f]/u.test(uri))throw new Error("Invalid document direction");
    const old=this.data.documentDirections;if(!old||typeof old!=="object"||Array.isArray(old)||!Object.hasOwn(old,uri))return;
    const records:Record<string,DocumentDirectionPreference>=Object.assign(Object.create(null),old);delete records[uri];this.data.documentDirections=records;
  }
  draft(uri:string,id:string,direction:TranslationDirection="en-to-zh"){if(!isTranslationDirection(direction))return;return this.data.drafts.find(d=>d.uri===uri&&d.id===id&&storedDirection(d.direction)===direction);}
  putDraft(d:StoredDraft){
    const direction=storedDirection(d.direction);if(!direction)throw new Error("Invalid draft direction");
    const i=this.data.drafts.findIndex(x=>x.uri===d.uri&&x.id===d.id&&storedDirection(x.direction)===direction);
    if(i<0)this.data.drafts.push(d);else this.data.drafts[i]=d;
  }
  deleteDraft(uri:string,id:string,direction:TranslationDirection="en-to-zh"){if(!isTranslationDirection(direction))throw new Error("Invalid draft direction");this.data.drafts=this.data.drafts.filter(d=>d.uri!==uri||d.id!==id||storedDirection(d.direction)!==direction);}
  operation(id:string){return this.data.operations.find(x=>x.id===id);}
  putOperation(op:StoredOperation){
    const i=this.data.operations.findIndex(x=>x.id===op.id);
    if(i<0)this.data.operations.push(op);else this.data.operations[i]=op;
    // Do not discard transaction identities: replay after reload must never execute a second edit.
  }
  addHistory(h:StoreData['history'][number]){
    this.data.history.push(h);
    if(this.data.history.length>300)this.data.history=this.data.history.slice(-300);
  }
}
