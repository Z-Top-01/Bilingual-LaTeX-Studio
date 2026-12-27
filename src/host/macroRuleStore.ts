import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import {createHash,randomUUID} from 'node:crypto';
import {matchingMacroRule,validateMacroRule,type MacroCandidate,type MacroRuleSpec,type MacroRule} from '../core/macroCompatibility';

const HASH=/^[a-f0-9]{64}$/u, NAME=/^[A-Za-z]{1,64}$/u;
const MAX_REVISIONS=4096,MAX_RECORD=8192,MAX_RULES=512;
export const macroScopeHash=(projectIdentity:string)=>createHash('sha256').update('bls-macro-scope-v1\0'+projectIdentity).digest('hex');
export interface MacroRuleEntry {rule:MacroRule;enabled:boolean;revision:number}
export interface MacroRuleSnapshot {revision:number;entries:MacroRuleEntry[]}
export interface MacroRuleStatus extends MacroRuleEntry {state:'active'|'disabled'|'stale'}
type Event={version:1;revision:number;name:string;entry:MacroRuleEntry|null;kind:'confirm'|'enable'|'disable'|'undo'};
const absent=(e:unknown)=>(e as NodeJS.ErrnoException)?.code==='ENOENT';
function fail():never{throw new Error('Invalid macro compatibility store');}
function whole(n:unknown,min=0,max=MAX_REVISIONS):n is number{return typeof n==='number'&&Number.isSafeInteger(n)&&n>=min&&n<=max;}
function cleanObject(x:unknown,fields:readonly string[]):boolean{return !!x&&typeof x==='object'&&!Array.isArray(x)&&Object.keys(x).every(k=>fields.includes(k));}
function safeString(s:unknown,max:number):s is string{return typeof s==='string'&&s.length<=max&&!/[\u0000-\u001f\u007f]/u.test(s);}
function validRule(x:unknown):x is MacroRule{
 if(!cleanObject(x,['name','fingerprint','category','requiredArgs','optionalDefault','mathTemplate','textArgs','label']))return false;
 const r=x as MacroRule;
 const bounded=typeof r.name==='string'&&NAME.test(r.name)&&typeof r.fingerprint==='string'&&HASH.test(r.fingerprint)&&
 ['math','text-format','text','layout','structure'].includes(r.category)&&whole(r.requiredArgs,0,4)&&
 (r.optionalDefault===undefined||safeString(r.optionalDefault,128))&&
 (r.mathTemplate===undefined||safeString(r.mathTemplate,512))&&
 (r.label===undefined||safeString(r.label,80))&&
 (r.textArgs===undefined||Array.isArray(r.textArgs)&&r.textArgs.length<=4&&r.textArgs.every(n=>whole(n,1,4))&&new Set(r.textArgs).size===r.textArgs.length);
 if(!bounded)return false;
 try{
  const normalized=validateMacroRule({name:r.name,fingerprint:r.fingerprint,defined:true,ambiguous:false,requiredArgs:r.requiredArgs,optionalDefault:r.optionalDefault,occurrenceCount:0},r);
  const canonical=(v:MacroRule)=>JSON.stringify(Object.entries(v).sort(([a],[b])=>a.localeCompare(b)));
  return canonical(normalized)===canonical(r);
 }catch{return false;}
}
function validEntry(x:unknown,rev:number,name:string):x is MacroRuleEntry{
 if(!cleanObject(x,['rule','enabled','revision']))return false;
 const e=x as MacroRuleEntry;return e.revision===rev&&typeof e.enabled==='boolean'&&validRule(e.rule)&&e.rule.name===name;
}
function validEvent(x:unknown,rev:number):x is Event{
 if(!cleanObject(x,['version','revision','name','entry','kind']))return false;
 const e=x as Event;return e.version===1&&e.revision===rev&&typeof e.name==='string'&&NAME.test(e.name)&&
 ['confirm','enable','disable','undo'].includes(e.kind)&&
 (e.entry===null?e.kind==='undo':validEntry(e.entry,rev,e.name));
}
async function readEvent(file:string,rev:number):Promise<Event>{
 try{const stat=await fs.lstat(file);if(!stat.isFile()||stat.isSymbolicLink()||stat.size>MAX_RECORD)fail();
  const value:unknown=JSON.parse(await fs.readFile(file,'utf8'));if(!validEvent(value,rev))fail();return value;
 }catch{fail();}
}
function clone<T>(x:T):T{return JSON.parse(JSON.stringify(x));}
export class MacroRuleConflict extends Error {readonly code='MACRO_RULE_STALE';constructor(){super('Macro compatibility rules changed; refresh and confirm again.');}}
/** Immutable, project-scoped CAS journal. The next revision has a single
 * exclusive publication point, so stale or concurrent callers cannot overwrite
 * each other. No source excerpt, declaration, invocation text or provider
 * configuration is recorded. Unsupported filesystems fail closed. */
export class MacroRuleStore {
 readonly directory:string;
 constructor(private readonly globalDirectory:string){this.directory=path.join(globalDirectory,'macro-compatibility-v1');}
 private async scope(scopeHash:string):Promise<string>{
  if(typeof scopeHash!=='string'||!HASH.test(scopeHash))throw new Error('Invalid macro compatibility scope');
  const dir=path.join(this.directory,scopeHash);await fs.mkdir(this.globalDirectory,{recursive:true,mode:0o700});
  for(const p of [this.directory,dir]){
   await fs.mkdir(p,{mode:0o700}).catch(e=>{if((e as NodeJS.ErrnoException).code!=='EEXIST')throw e;});
   const stat=await fs.lstat(p);if(!stat.isDirectory()||stat.isSymbolicLink())fail();
  }
  const base=await fs.realpath(this.globalDirectory),actual=await fs.realpath(dir),rel=path.relative(base,actual);
  if(!rel||path.isAbsolute(rel)||rel==='..'||rel.startsWith('..'+path.sep))fail();return dir;
 }
 private filename(dir:string,revision:number){return path.join(dir,String(revision).padStart(6,'0')+'.json');}
 private async journal(dir:string):Promise<Event[]>{
  const names=(await fs.readdir(dir)).filter(n=>!n.endsWith('.tmp')).sort();
  if(names.length>MAX_REVISIONS||names.some((n,i)=>n!==path.basename(this.filename(dir,i+1))))fail();
  const events:Event[]=[];for(let i=0;i<names.length;i++)events.push(await readEvent(path.join(dir,names[i]),i+1));
  return events;
 }
 private snapshot(events:Event[]):MacroRuleSnapshot{
  const entries=new Map<string,MacroRuleEntry>();
  for(const e of events){if(e.entry)entries.set(e.name,e.entry);else entries.delete(e.name);}
  if(entries.size>MAX_RULES)fail();
  return {revision:events.length,entries:[...entries.values()].sort((a,b)=>a.rule.name.localeCompare(b.rule.name))};
 }
 async load(scopeHash:string):Promise<MacroRuleSnapshot>{return clone(this.snapshot(await this.journal(await this.scope(scopeHash))));}
 async list(scopeHash:string,candidates:readonly MacroCandidate[]):Promise<MacroRuleStatus[]>{
  const snap=await this.load(scopeHash);return snap.entries.map(entry=>{
    const matches=candidates.filter(c=>c.name===entry.rule.name);
    const state=!entry.enabled?'disabled':matches.length===1&&matchingMacroRule(matches[0],entry.rule)?'active':'stale';
    return {...entry,state};
  });
 }
 async activeRules(scopeHash:string,candidates:readonly MacroCandidate[]):Promise<MacroRule[]>{return (await this.list(scopeHash,candidates)).filter(e=>e.state==='active').map(e=>e.rule);}
 private async update(scopeHash:string,expected:number,action:(events:Event[],snap:MacroRuleSnapshot,rev:number)=>Event):Promise<MacroRuleSnapshot>{
  if(!whole(expected))throw new MacroRuleConflict();
  const dir=await this.scope(scopeHash),events=await this.journal(dir),snap=this.snapshot(events);
  if(snap.revision!==expected)throw new MacroRuleConflict();
  const revision=expected+1;if(revision>MAX_REVISIONS)throw new Error('Macro compatibility history limit reached');
  const event=action(events,snap,revision),next=this.snapshot([...events,event]),bytes=JSON.stringify(event);
  if(!validEvent(event,revision)||Buffer.byteLength(bytes)>MAX_RECORD)fail();
  const target=this.filename(dir,revision),temp=target+'.'+randomUUID()+'.tmp';
  try{
    const handle=await fs.open(temp,'wx',0o600);try{await handle.writeFile(bytes,'utf8');await handle.sync();}finally{await handle.close();}
    try{await fs.link(temp,target);}catch(e){if((e as NodeJS.ErrnoException)?.code==='EEXIST')throw new MacroRuleConflict();throw e;}
  }finally{await fs.unlink(temp).catch(()=>{});}
  return clone(next);
 }
 async confirm(scopeHash:string,expectedRevision:number,candidate:MacroCandidate,spec:MacroRuleSpec):Promise<MacroRuleSnapshot>{
  const rule=validateMacroRule(candidate,spec);
  return this.update(scopeHash,expectedRevision,(_events,_snap,revision)=>({version:1,revision,name:rule.name,kind:'confirm',entry:{rule,enabled:true,revision}}));
 }
 async setEnabled(scopeHash:string,expectedRevision:number,name:string,enabled:boolean):Promise<MacroRuleSnapshot>{
  return this.update(scopeHash,expectedRevision,(_events,snap,revision)=>{
   const old=snap.entries.find(e=>e.rule.name===name);if(!old||typeof enabled!=='boolean')throw new Error('Unknown macro compatibility rule');
   return {version:1,revision,name,kind:enabled?'enable':'disable',entry:{...old,enabled,revision}};
  });
 }
 async undo(scopeHash:string,expectedRevision:number,name:string):Promise<MacroRuleSnapshot>{
  return this.update(scopeHash,expectedRevision,(events,_snap,revision)=>{
   const prior=events.filter(e=>e.name===name);if(!prior.length)throw new Error('Unknown macro compatibility rule');
   // Undo the latest operation, retaining prior records (including disabled
   // state) and recording a new monotone revision. Undo can itself be undone.
   const earlier=prior.at(-2)?.entry;
   return {version:1,revision,name,kind:'undo',entry:earlier?{...earlier,revision}:null};
  });
 }
}
