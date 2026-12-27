import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import {randomUUID} from 'node:crypto';
import {MacroRuleConflict} from './macroRuleStore';

export interface MacroEditDraft {
 targetKey:string;sourceHash:string;occurrenceHash:string;targetHash:string;
 ruleName:string;ruleFingerprint:string;argumentIndex:number;text:string;mode:"raw"|"chinese";reason?:"stale"|"failed"|"cancelled"|"unsupported"
}
export interface MacroEditDraftSnapshot {revision:number;drafts:MacroEditDraft[]}
type Event={revision:number;targetKey:string;draft:MacroEditDraft|null;version:1};
const HASH=/^[a-f0-9]{64}$/u,NAME=/^[A-Za-z]{1,64}$/u;
const MAX_REVISIONS=8192,MAX_BYTES=24576;
const hash=(s:unknown):s is string=>typeof s==='string'&&HASH.test(s);
const record=(x:unknown,fields:string[])=>!!x&&typeof x==='object'&&!Array.isArray(x)&&Object.keys(x).every(k=>fields.includes(k));
function invalid():never{throw new Error('Invalid macro compatibility draft store');}
function validDraft(x:unknown):x is MacroEditDraft{
 if(!record(x,['targetKey','sourceHash','occurrenceHash','targetHash','ruleName','ruleFingerprint','argumentIndex','text','mode','reason']))return false;
 const d=x as MacroEditDraft;
 return hash(d.targetKey)&&hash(d.sourceHash)&&hash(d.occurrenceHash)&&hash(d.targetHash)&&hash(d.ruleFingerprint)&&
 typeof d.ruleName==='string'&&NAME.test(d.ruleName)&&Number.isInteger(d.argumentIndex)&&d.argumentIndex>=0&&d.argumentIndex<=9&&
 (d.mode==='raw'||d.mode==='chinese')&&(d.reason===undefined||['stale','failed','cancelled','unsupported'].includes(d.reason))&&typeof d.text==='string'&&d.text.length<=4096&&!/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/u.test(d.text);
}
function eventValid(x:unknown,revision:number):x is Event{
 if(!record(x,['revision','targetKey','draft','version']))return false;
 const e=x as Event;return e.version===1&&e.revision===revision&&hash(e.targetKey)&&
 (e.draft===null||validDraft(e.draft)&&e.draft.targetKey===e.targetKey);
}
export function sameMacroDraftBinding(a:MacroEditDraft,b:MacroEditDraft):boolean{
 return a.targetKey===b.targetKey&&a.sourceHash===b.sourceHash&&a.occurrenceHash===b.occurrenceHash&&a.targetHash===b.targetHash&&a.ruleName===b.ruleName&&a.ruleFingerprint===b.ruleFingerprint&&a.argumentIndex===b.argumentIndex;
}
/** Separate explicit user-provided draft journal. No manuscript source bytes,
 * provider secrets or endpoints. A new identity can never bless an old draft.
 * A verified writeback/discard must explicitly retire its target via CAS. */
export class MacroEditDraftStore {
 readonly directory:string;
 constructor(private readonly globalDirectory:string,namespace:'macro-edit-drafts-v1'|'macro-target-corrections-v1'='macro-edit-drafts-v1'){this.directory=path.join(globalDirectory,namespace);}
 private async dir(scopeHash:string,documentKey:string){
  if(!hash(scopeHash)||!hash(documentKey))invalid();
  const scope=path.join(this.directory,scopeHash),dir=path.join(scope,documentKey);
  await fs.mkdir(this.globalDirectory,{recursive:true,mode:0o700});
  for(const p of [this.directory,scope,dir]){
   await fs.mkdir(p,{mode:0o700}).catch(e=>{if((e as NodeJS.ErrnoException).code!=='EEXIST')throw e;});
   const stat=await fs.lstat(p);if(!stat.isDirectory()||stat.isSymbolicLink())invalid();
  }
  const root=await fs.realpath(this.globalDirectory),actual=await fs.realpath(dir),rel=path.relative(root,actual);
  if(!rel||path.isAbsolute(rel)||rel==='..'||rel.startsWith('..'+path.sep))invalid();return dir;
 }
 private file(dir:string,rev:number){return path.join(dir,String(rev).padStart(6,'0')+'.json');}
 private async read(dir:string):Promise<MacroEditDraftSnapshot>{
  const names=(await fs.readdir(dir)).filter(n=>!n.endsWith('.tmp')).sort(),drafts=new Map<string,MacroEditDraft>();
  if(names.length>MAX_REVISIONS||names.some((n,i)=>n!==path.basename(this.file(dir,i+1))))invalid();
  for(let i=0;i<names.length;i++){
   const file=path.join(dir,names[i]);try{const stat=await fs.lstat(file);if(!stat.isFile()||stat.isSymbolicLink()||stat.size>MAX_BYTES)invalid();
    const e:unknown=JSON.parse(await fs.readFile(file,'utf8'));if(!eventValid(e,i+1))invalid();
    const old=drafts.get(e.targetKey);if(old&&e.draft&&!sameMacroDraftBinding(old,e.draft))invalid();
    if(e.draft)drafts.set(e.targetKey,e.draft);else drafts.delete(e.targetKey);
   }catch{invalid();}
  }
  return {revision:names.length,drafts:[...drafts.values()]};
 }
 async load(scopeHash:string,documentKey:string):Promise<MacroEditDraftSnapshot>{return this.read(await this.dir(scopeHash,documentKey));}
 private async update(scopeHash:string,documentKey:string,expectedRevision:number,targetKey:string,draft:MacroEditDraft|null):Promise<MacroEditDraftSnapshot>{
  if(!hash(targetKey)||draft!==null&&(!validDraft(draft)||draft.targetKey!==targetKey))invalid();
  const dir=await this.dir(scopeHash,documentKey),snap=await this.read(dir),revision=snap.revision+1;
  if(snap.revision!==expectedRevision)throw new MacroRuleConflict();
  if(revision>MAX_REVISIONS)throw new Error('Macro compatibility draft history limit reached');
  const old=snap.drafts.find(d=>d.targetKey===targetKey);
  if(old&&draft&&!sameMacroDraftBinding(old,draft))throw new MacroRuleConflict();
  if(!old&&draft===null)throw new Error('Unknown macro compatibility draft');
  const event:Event={version:1,revision,targetKey,draft},bytes=JSON.stringify(event);
  if(Buffer.byteLength(bytes)>MAX_BYTES)invalid();
  const file=this.file(dir,revision),tmp=file+'.'+randomUUID()+'.tmp';
  try{const fd=await fs.open(tmp,'wx',0o600);try{await fd.writeFile(bytes,'utf8');await fd.sync();}finally{await fd.close();}
   try{await fs.link(tmp,file);}catch(e){if((e as NodeJS.ErrnoException).code==='EEXIST')throw new MacroRuleConflict();throw e;}
  }finally{await fs.unlink(tmp).catch(()=>{});}
  return {revision,drafts:[...snap.drafts.filter(d=>d.targetKey!==targetKey),...(draft?[{...draft}]:[])]};
 }
 async save(scopeHash:string,documentKey:string,expectedRevision:number,draft:MacroEditDraft){return this.update(scopeHash,documentKey,expectedRevision,draft.targetKey,draft);}
 async discard(scopeHash:string,documentKey:string,expectedRevision:number,targetKey:string){return this.update(scopeHash,documentKey,expectedRevision,targetKey,null);}
}
