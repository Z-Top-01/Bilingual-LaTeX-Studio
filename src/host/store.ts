import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import { randomUUID } from 'node:crypto';

import type { InlineEdit } from '../core/inlineEdit';
import type { ResearchAnnotation,ResearchRevision } from './researchState';

export interface StoredDraft {
  mapHash?:string; targetHash?:string;
  atomEdits?:InlineEdit[];explicitRichSource?:string;preparedResearch?:{binding?:string;id:string;summary:string;baseHash:string;documentHash:string;start:number;end:number;changes:import('../core/safety').RevisionChange[]};
  uri:string; id:string; kind:string; source:string; sourceStart:number; sourceEnd:number;
  baseHash:string; baseDocumentHash?:string; baseChinese:string; text:string; revision:number; savedAt:number; operationType?:'revise'|'insert'|'delete'|'formula'|'table'; formulaId?:string; tableId?:string; cellId?:string;
}
export interface StoredOperation {
  id:string; uri:string; blockId:string; baseHash:string; revision:number;
  beforeHash:string; afterHash:string; status:'pending'|'applied'|'failed'; savedAt:number;
}
export interface CommittedTranslation {uri:string;hash:string;start:number;end:number;documentHash:string;chinese:string;at:number;mapHash?:string;markerHash?:string}
export interface StoreData {
  version:1; drafts:StoredDraft[]; operations:StoredOperation[];
  annotations:ResearchAnnotation[]; researchRevisions:ResearchRevision[]; projectGlossaries:Record<string,Record<string,string>>;
  translations:unknown; committed:CommittedTranslation[]; history:Array<{at:number,uri:string,blockId:string,operationId:string,summary:string,status:string}>;
}
const empty = ():StoreData=>({version:1,drafts:[],operations:[],translations:[],committed:[],history:[],annotations:[],researchRevisions:[],projectGlossaries:{}});
export class LocalStore {
  data:StoreData=empty();
  private queue:Promise<void>=Promise.resolve();
  private loaded=false;
  private failure:string|undefined;
  constructor(readonly directory:string) {}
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
    this.loaded=true;
  }
  get error(){return this.failure;}
  save():Promise<void>{
    if(this.failure)return Promise.reject(new Error(this.failure));
    const serialized=JSON.stringify(this.data);
    const work=this.queue.catch(()=>{}).then(async()=>{
      const temp=this.filename+'.'+randomUUID()+'.tmp';
      try{
        await fs.mkdir(this.directory,{recursive:true});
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
  draft(uri:string,id:string){return this.data.drafts.find(d=>d.uri===uri&&d.id===id);}
  putDraft(d:StoredDraft){
    const i=this.data.drafts.findIndex(x=>x.uri===d.uri&&x.id===d.id);
    if(i<0)this.data.drafts.push(d);else this.data.drafts[i]=d;
  }
  deleteDraft(uri:string,id:string){this.data.drafts=this.data.drafts.filter(d=>d.uri!==uri||d.id!==id);}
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
