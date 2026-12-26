import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import { randomUUID } from 'node:crypto';

const KEY = /^[a-f0-9]{64}$/;
const REFRESH = /^[a-zA-Z0-9_-]{1,128}(?![\s\S])/;
const MAX_VALUE = 256_000;
type RefreshStatus = 'ok' | 'failed';
interface Entry { version: 2; value?: string; refreshes: Record<string, RefreshStatus> }
interface Lease { pid: number; token: string; status: 'active'|'released'; at: number; ordinaryFailed?:true }
/** Safe only for an overlapping ordinary caller whose shared generation failed.
 * No provider details, secret, source content or permanent failure record. */
export class TranslationMemoryFlightError extends Error {
  readonly code='TRANSLATION_FLIGHT_FAILED';
  constructor(){super('Concurrent translation generation failed; retry separately.');this.name='TranslationMemoryFlightError';}
}
interface ResolveOptions {
  key: string; signal?: AbortSignal; refreshId?: string;
  loadLegacy?: () => Promise<string|undefined>;
  validate?: (value:string)=>boolean;
}
export interface MemoryBackup {format:"bls-translation-memory";version:1;entries:Array<{key:string;value:string}>}
export interface BatchMemoryItem {key:string;validate?:(value:string)=>boolean}
interface MemoryOptions { waitMs?:number; pollMs?:number; heartbeatMs?:number; staleMs?:number }
function absent(e:unknown):boolean {return (e as NodeJS.ErrnoException)?.code==='ENOENT'}
function aborted(signal?:AbortSignal) {if(signal?.aborted)throw new DOMException('Translation cancelled','AbortError')}
function cancelled(e:unknown,signal?:AbortSignal):boolean {
  const err=e as {name?:string;code?:string}|null;
  return !!signal?.aborted||err?.name==='AbortError'||err?.code==='ABORTED'||err?.code==='ABORT_ERR'||err?.code==='OFFLINE_MISS';
}
function validValue(value:unknown, validate?:ResolveOptions['validate']):value is string {
  return typeof value==='string' && value.trim().length>0 && value.length<=MAX_VALUE && (!validate || validate(value));
}
function alive(pid:number):boolean {
  try {process.kill(pid,0);return true} catch(e) {return (e as NodeJS.ErrnoException).code!=='ESRCH'}
}
async function readJSON(filename:string):Promise<unknown|undefined>{
  try{return JSON.parse(await fs.readFile(filename,'utf8'))}catch(e){if(absent(e))return undefined;throw e}
}
async function atomicJSON(filename:string,data:unknown,exclusive=false):Promise<boolean>{
  const temp=filename+'.'+randomUUID()+'.tmp';
  try {
    const fd=await fs.open(temp,'wx',0o600);
    try {await fd.writeFile(JSON.stringify(data),'utf8');await fd.sync()} finally{await fd.close()}
    if(exclusive){
      // Complete immutable claim published via atomic hard link, never an empty lock.
      try{await fs.link(temp,filename)}catch(e){if((e as NodeJS.ErrnoException).code==='EEXIST')return false;throw e}
    }else {
      // Windows may temporarily deny replacing a file held by a concurrent reader.
      for(let attempt=0;;attempt++){
        try{await fs.rename(temp,filename);break}catch(e){
          if(attempt>=40||!['EPERM','EACCES','EBUSY'].includes((e as NodeJS.ErrnoException).code??''))throw e;
          await sleep(Math.min(100,5*(attempt+1)));
        }
      }
    }
    return true;
  }finally{await fs.unlink(temp).catch(()=>{})}
}
function sleep(ms:number,signal?:AbortSignal):Promise<void>{
  aborted(signal);
  return new Promise((resolve,reject)=>{
    const timer=setTimeout(()=>{signal?.removeEventListener('abort',cancel);resolve()},ms);
    function cancel(){clearTimeout(timer);signal?.removeEventListener('abort',cancel);reject(new DOMException('Translation cancelled','AbortError'))}
    signal?.addEventListener('abort',cancel,{once:true});
    if(signal?.aborted)cancel();
  });
}
/** Content-addressed, account-local translation memory; no automatic value eviction.
 * Cross-process leases use immutable monotone claim filenames. Dead owners can be
 * reclaimed after staleMs; live-but-stalled owners can never be stolen, so a delayed
 * writer cannot overwrite a newer record. Waiters time out rather than split-brain.
 */
export class PersistentTranslationMemory {
  private readonly root:string;
  private readonly entries:string;
  private readonly locks:string;
  private readonly waitMs:number;
  private readonly pollMs:number;
  private readonly heartbeatMs:number;
  private readonly staleMs:number;
  constructor(directory:string, options:MemoryOptions={}){
    this.root=path.join(directory,'translation-memory-v2');
    this.entries=path.join(this.root,'entries');this.locks=path.join(this.root,'leases');
    this.waitMs=options.waitMs??180_000;this.pollMs=options.pollMs??75;
    this.heartbeatMs=options.heartbeatMs??2_000;this.staleMs=options.staleMs??10_000;
  }
  private file(key:string){if(key.length!==64||!KEY.test(key))throw new Error('Invalid translation memory key');return path.join(this.entries,key+'.json')}
  private async read(key:string):Promise<Entry|undefined>{
    const file=this.file(key);const st=await fs.lstat(file).catch(e=>{if(absent(e))return undefined;throw e});
    if(st&&(!st.isFile()||st.isSymbolicLink()))throw new Error("Unsafe translation memory entry");
    const raw=await readJSON(file);
    if(raw===undefined)return undefined;
    const entry=raw as Entry;
    if(!entry || entry.version!==2 || (entry.value!==undefined&&!validValue(entry.value))
       || !entry.refreshes || typeof entry.refreshes!=='object' || Array.isArray(entry.refreshes)
       || Object.entries(entry.refreshes).some(([k,v])=>!REFRESH.test(k)||(v!=='ok'&&v!=='failed')))
      throw new Error('Invalid translation memory entry');
    return entry;
  }
  async get(key:string,validate?:ResolveOptions['validate']):Promise<{value:string}|undefined>{
    const entry=await this.read(key);
    return validValue(entry?.value,validate)?{value:entry.value}:undefined;
  }
  private async lease(key:string,signal?:AbortSignal,ordinaryStarted?:number):Promise<(ordinaryFailed?:true)=>Promise<void>>{
    const dir=path.join(this.locks,key);
    await fs.mkdir(dir,{recursive:true,mode:0o700});
    const started=Date.now();
    // Remember an observed active claim (or one whose atomic publication race
    // we lost). Even if later claims are published, its immutable filename
    // remains available to determine that shared flight's final outcome.
    let awaited:string|undefined;
    for(;;){
      aborted(signal);
      if(Date.now()-started>=this.waitMs)throw new Error('Translation memory lease timed out');
      if(ordinaryStarted!==undefined&&awaited){
        const observed=await readJSON(path.join(dir,awaited)) as Lease|undefined;
        if(observed?.status==='released'){
          if(observed.ordinaryFailed===true)throw new TranslationMemoryFlightError();
          awaited=undefined;
        }
      }
      const names=(await fs.readdir(dir)).filter(n=>/^\d{16}\.json$/.test(n)).sort();
      const last=names.at(-1);
      if(last){
        const old=await readJSON(path.join(dir,last)) as Lease|undefined;
        // Claim files are never deleted; malformed/corrupt lease is a safe error.
        if(!old || !Number.isSafeInteger(old.pid) || old.pid<=0 || !Number.isFinite(old.at)
          || (old.status!=='released'&&old.status!=='active'))throw new Error('Invalid translation memory lease');
        if(ordinaryStarted!==undefined&&old.status==='released'&&old.ordinaryFailed===true&&old.at>ordinaryStarted)throw new TranslationMemoryFlightError();
        if(old.status==='active' && (Date.now()-old.at<this.staleMs || alive(old.pid))){
          if(ordinaryStarted!==undefined)awaited=last;
          await sleep(this.pollMs,signal);continue;
        }
      }
      const seq=(last?Number(last.slice(0,16)):0)+1;
      if(!Number.isSafeInteger(seq))throw new Error('Translation memory lease sequence exhausted');
      const filename=path.join(dir,String(seq).padStart(16,'0')+'.json');
      const claim:Lease={pid:process.pid,token:randomUUID(),status:'active',at:Date.now()};
      if(!await atomicJSON(filename,claim,true)){
        if(ordinaryStarted!==undefined)awaited=path.basename(filename);
        continue;
      }
      let pending:Promise<unknown>=Promise.resolve();
      const timer=setInterval(()=>{
        pending=pending.catch(()=>{}).then(()=>atomicJSON(filename,{...claim,at:Date.now()})).catch(()=>{});
      },this.heartbeatMs);
      timer.unref();
      return async(ordinaryFailed?:true)=>{
        clearInterval(timer);await pending;
        await atomicJSON(filename,{...claim,status:'released',at:Date.now(),...(ordinaryFailed?{ordinaryFailed:true}:{})});
      };
    }
  }
  async resolve(options:ResolveOptions, generate:()=>Promise<string>):Promise<{value:string,cacheHit:boolean}>{
    const {key,refreshId,signal,loadLegacy,validate}=options;
    const ordinaryStarted=refreshId===undefined?Date.now():undefined;
    this.file(key);aborted(signal);
    if(refreshId!==undefined&&!REFRESH.test(refreshId))throw new Error('Invalid translation refresh ID');
    // Ordinary reads never acquire a lease when a valid value already exists.
    if(!refreshId){const hit=await this.get(key,validate);aborted(signal);if(hit)return {...hit,cacheHit:true}}
    await fs.mkdir(this.entries,{recursive:true,mode:0o700});
    let release:(ordinaryFailed?:true)=>Promise<void>;
    try{release=await this.lease(key,signal,ordinaryStarted)}catch(error){
      // A later successful writer may already have recovered. A valid stored
      // value always wins over the transient shared-flight failure.
      if(error instanceof TranslationMemoryFlightError){const hit=await this.get(key,validate);aborted(signal);if(hit)return {...hit,cacheHit:true};}
      throw error;
    }
    let ordinaryFailed:true|undefined;
    try{
      aborted(signal);
      const old=await this.read(key);
      const prior=validValue(old?.value,validate)?old.value:undefined;
      const status=refreshId&&old&&Object.hasOwn(old.refreshes,refreshId)?old.refreshes[refreshId]:undefined;
      if(status==='failed')throw new Error('Translation refresh already failed');
      if(prior!==undefined&&(!refreshId||status==='ok'))return{value:prior,cacheHit:true};
      const refreshes=Object.assign(Object.create(null),old?.refreshes??{}) as Record<string,RefreshStatus>;
      let value:string|undefined;let legacy=false;
      try{
        if(!refreshId&&loadLegacy){value=await loadLegacy();aborted(signal);legacy=validValue(value,validate)}
        if(!legacy){aborted(signal);value=await generate();aborted(signal)}
        if(!validValue(value,validate))throw new Error('Invalid generated translation');
      }catch(e){
        if(!refreshId&&!cancelled(e,signal))ordinaryFailed=true;
        if(refreshId&&!cancelled(e,signal)){
          refreshes[refreshId]='failed';
          await atomicJSON(this.file(key),{version:2,value:old?.value,refreshes});
        }
        throw e;
      }
      if(refreshId)refreshes[refreshId]='ok';
      aborted(signal);
      await atomicJSON(this.file(key),{version:2,value,refreshes});
      return{value,cacheHit:legacy};
    }finally{await release(ordinaryFailed)}
  }
  /** Independent sentence records, locked in deterministic order. Only truly
   * missing keys are generated in one batch. Validate every response first. */
  async resolveBatch(items:readonly BatchMemoryItem[],signal:AbortSignal|undefined,
    generate:(missing:readonly string[])=>Promise<ReadonlyMap<string,string>>):Promise<Map<string,{value:string;cacheHit:boolean}>>{
    if(!items.length||items.length>16||new Set(items.map(i=>i.key)).size!==items.length)throw Error('Invalid translation batch');
    for(const item of items)this.file(item.key);
    const result=new Map<string,{value:string;cacheHit:boolean}>(),releases:Array<{key:string;release:(ordinaryFailed?:true)=>Promise<void>}>=[];
    const started=Date.now();let batchFailed=false;
    const missing:BatchMemoryItem[]=[];
    try{
      aborted(signal);await fs.mkdir(this.entries,{recursive:true,mode:0o700});
      for(const item of [...items].sort((a,b)=>a.key.localeCompare(b.key))){
        aborted(signal);const hit=await this.get(item.key,item.validate);
        if(hit){result.set(item.key,{...hit,cacheHit:true});continue;}
        try{releases.push({key:item.key,release:await this.lease(item.key,signal,started)}); }catch(e){
          if(e instanceof TranslationMemoryFlightError){const retryHit=await this.get(item.key,item.validate);if(retryHit){result.set(item.key,{...retryHit,cacheHit:true});continue;}}throw e;}
        const again=await this.get(item.key,item.validate);
        if(again)result.set(item.key,{...again,cacheHit:true});else missing.push(item);
      }
      if(!missing.length)return result;
      aborted(signal);let values:ReadonlyMap<string,string>;
      try{
        values=await generate(missing.map(i=>i.key));aborted(signal);
        if(values.size!==missing.length||missing.some(i=>!validValue(values.get(i.key),i.validate)))throw Error('Invalid sentence translation batch');
      }catch(e){if(!cancelled(e,signal))batchFailed=true;throw e;}
      for(const item of missing){
        aborted(signal);const value=values.get(item.key)!;const old=await this.read(item.key);
        await atomicJSON(this.file(item.key),{version:2,value,refreshes:old?.refreshes??{}});
        result.set(item.key,{value,cacheHit:false});
      }
      return result;
    }finally{let error:unknown;for(const {key,release} of releases.reverse()){try{await release(batchFailed&&missing.some(i=>i.key===key)?true:undefined)}catch(e){error??=e;}}if(error)throw error;}
  }

  async stats():Promise<{count:number;bytes:number}>{
    let names:string[]=[];try{names=await fs.readdir(this.entries)}catch(e){if(!absent(e))throw e;}
    let count=0,bytes=0;
    for(const name of names){const key=name.slice(0,-5);if(!name.endsWith('.json')||!KEY.test(key))continue;
      const entry=await this.read(key);if(entry?.value!==undefined){count++;bytes+=Buffer.byteLength(entry.value,'utf8');}}
    return {count,bytes};
  }
  /** Explicit user-selected export, excludes leases, timestamps, refresh IDs,
   * paths, provider configuration, and credentials. Values may be sensitive. */
  async exportBackup():Promise<MemoryBackup>{
    let names:string[]=[];try{names=await fs.readdir(this.entries)}catch(e){if(!absent(e))throw e;}
    const entries:MemoryBackup['entries']=[];let bytes=128;
    for(const name of names.sort()){const key=name.slice(0,-5);if(!name.endsWith('.json')||!KEY.test(key))continue;
      const entry=await this.read(key);if(entry?.value===undefined)continue;
      bytes+=Buffer.byteLength(JSON.stringify({key,value:entry.value}),'utf8')+1;
      if(entries.length>=100_000||bytes>128*1024*1024)throw Error('Translation backup exceeds safe export size');
      entries.push({key,value:entry.value});}
    return {format:'bls-translation-memory',version:1,entries};
  }
  /** Validate entire backup before writing. Each new record is atomically
   * published under its ordinary per-key lease; never replace any prior value. */
  async importBackup(data:unknown,signal?:AbortSignal):Promise<{imported:number;skipped:number}>{
    aborted(signal);
    const backup=data as MemoryBackup;
    if(!backup||typeof backup!=='object'||Array.isArray(backup)||Object.keys(backup).sort().join(',')!=='entries,format,version'||
      backup.format!=='bls-translation-memory'||backup.version!==1||!Array.isArray(backup.entries)||backup.entries.length>100_000)throw Error('Invalid translation backup');
    const seen=new Set<string>();let bytes=128;
    for(const entry of backup.entries){
      if(!entry||typeof entry!=='object'||Array.isArray(entry)||Object.keys(entry).sort().join(',')!=='key,value'||
        typeof entry.key!=='string'||entry.key.length!==64||!KEY.test(entry.key)||seen.has(entry.key)||!validValue(entry.value))throw Error('Invalid translation backup entry');
      seen.add(entry.key);bytes+=Buffer.byteLength(JSON.stringify(entry),'utf8')+1;
      if(bytes>128*1024*1024)throw Error('Translation backup exceeds safe import size');
    }
    await fs.mkdir(this.entries,{recursive:true,mode:0o700});let imported=0,skipped=0;
    for(const entry of backup.entries){
      aborted(signal);const release=await this.lease(entry.key,signal);
      try{
        aborted(signal);const old=await this.read(entry.key);
        if(old?.value!==undefined){skipped++;continue;}
        await atomicJSON(this.file(entry.key),{version:2,value:entry.value,refreshes:old?.refreshes??{}});
        imported++;
      }finally{await release();}
    }
    return {imported,skipped};
  }

}

