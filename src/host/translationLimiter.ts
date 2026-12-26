import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import { randomUUID } from 'node:crypto';

export interface LimiterStatus {active:number;limit:number;effectiveLimit:number;cooldownUntil:number}
export interface TranslationPermit {release():Promise<void>}
interface PermitRecord {pid:number;token:string;at:number}
interface LimiterState {
  version:1;limit:number;effectiveLimit:number;cooldownUntil:number;burstUntil:number;
  successes:number;leases:PermitRecord[];
}
interface MutexClaim {pid:number;token:string;status:'active'|'released'}
interface LimiterOptions {pollMs?:number;mutexWaitMs?:number;cooldownMs?:number;networkCooldownMs?:number;recoverySuccesses?:number}
const MAX_COOLDOWN=3_600_000;
const UUID=/^[a-f0-9-]{36}$/u;
const absent=(e:unknown)=>(e as NodeJS.ErrnoException)?.code==='ENOENT';
function validLimit(n:unknown):n is number {return typeof n==='number'&&Number.isSafeInteger(n)&&n>=1&&n<=100}
function requireLimit(n:number){if(!validLimit(n))throw Error('Translation concurrency must be an integer from 1 to 100.')}
function alive(pid:number):boolean {try{process.kill(pid,0);return true}catch(e){return (e as NodeJS.ErrnoException).code!=='ESRCH'}}
function abort(signal?:AbortSignal){if(signal?.aborted)throw new DOMException('Translation cancelled','AbortError')}
function sleep(ms:number,signal?:AbortSignal):Promise<void>{
  abort(signal);
  return new Promise((resolve,reject)=>{
    const timer=setTimeout(()=>{signal?.removeEventListener('abort',onAbort);resolve()},ms);
    function onAbort(){clearTimeout(timer);signal?.removeEventListener('abort',onAbort);reject(new DOMException('Translation cancelled','AbortError'))}
    signal?.addEventListener('abort',onAbort,{once:true});if(signal?.aborted)onAbort();
  });
}
async function readJson(file:string):Promise<unknown|undefined>{
  for(let attempt=0;;attempt++){
    try{
      const st=await fs.lstat(file);
      if(!st.isFile()||st.isSymbolicLink()||st.size>128*1024)throw Error('Invalid translation limiter metadata');
      return JSON.parse(await fs.readFile(file,'utf8'));
    }catch(e){
      if(absent(e))return undefined;
      if(attempt>=20||!['EPERM','EACCES','EBUSY'].includes((e as NodeJS.ErrnoException).code??''))throw e;
      await sleep(Math.min(50,5*(attempt+1)));
    }
  }
}
async function atomicJson(file:string,data:unknown,exclusive=false):Promise<boolean>{
  const temp=file+'.'+randomUUID()+'.tmp';
  try{
    const h=await fs.open(temp,'wx',0o600);
    try{await h.writeFile(JSON.stringify(data),'utf8');await h.sync()}finally{await h.close()}
    if(exclusive){
      try{await fs.link(temp,file)}catch(e){if((e as NodeJS.ErrnoException).code==='EEXIST')return false;throw e}
    }else{
      for(let attempt=0;;attempt++){
        try{await fs.rename(temp,file);break}catch(e){
          if(attempt>=40||!['EPERM','EACCES','EBUSY'].includes((e as NodeJS.ErrnoException).code??''))throw e;
          await sleep(Math.min(100,5*(attempt+1)));
        }
      }
    }
    return true;
  }finally{await fs.unlink(temp).catch(()=>{})}
}
function inside(base:string,child:string):boolean{
  const rel=path.relative(base,child);return rel!==''&&!path.isAbsolute(rel)&&rel!=='..'&&!rel.startsWith('..'+path.sep);
}
const initial=(limit:number):LimiterState=>({version:1,limit,effectiveLimit:limit,cooldownUntil:0,burstUntil:0,successes:0,leases:[]});
function validRecord(x:unknown):x is PermitRecord{
  const p=x as PermitRecord;return !!p&&Number.isSafeInteger(p.pid)&&p.pid>0&&typeof p.token==='string'&&UUID.test(p.token)&&Number.isFinite(p.at);
}
function validState(x:unknown):x is LimiterState{
  const s=x as LimiterState;
  return !!s&&s.version===1&&validLimit(s.limit)&&validLimit(s.effectiveLimit)&&s.effectiveLimit<=s.limit&&
    Number.isFinite(s.cooldownUntil)&&Number.isFinite(s.burstUntil)&&Number.isSafeInteger(s.successes)&&s.successes>=0&&
    Array.isArray(s.leases)&&s.leases.length<=100&&s.leases.every(validRecord)&&new Set(s.leases.map(l=>l.token)).size===s.leases.length;
}
/** Cross-window, cross-process cap under the extension's global storage.
 * Mutations use atomic numbered mutex claims. The durable, monotone head is
 * published before retiring old claims; a delayed claimant checks it after
 * linking and can never reoccupy a retired generation. Live owners are never
 * stolen, even when stalled. A dead PID may be reclaimed. */
export class GlobalTranslationLimiter {
  readonly directory:string;
  private readonly claims:string;
  private readonly stateFile:string;
  private readonly headFile:string;
  private initialized?:Promise<void>;
  private readonly pollMs:number;
  private readonly mutexWaitMs:number;
  private readonly cooldownMs:number;
  private readonly networkCooldownMs:number;
  private readonly recoverySuccesses:number;
  constructor(private readonly globalDirectory:string,options:LimiterOptions={}){
    this.directory=path.join(globalDirectory,'translation-limiter-v1');
    this.claims=path.join(this.directory,'mutex');
    this.stateFile=path.join(this.directory,'state.json');this.headFile=path.join(this.directory,'head.json');
    this.pollMs=options.pollMs??75;this.mutexWaitMs=options.mutexWaitMs??30_000;
    this.cooldownMs=options.cooldownMs??2000;this.networkCooldownMs=options.networkCooldownMs??1500;
    this.recoverySuccesses=options.recoverySuccesses??5;
  }
  private async init(){
    if(!this.initialized)this.initialized=(async()=>{
      await fs.mkdir(this.claims,{recursive:true,mode:0o700});
      const root=await fs.realpath(this.globalDirectory),dir=await fs.realpath(this.directory),claims=await fs.realpath(this.claims);
      for(const p of [this.directory,this.claims]){const st=await fs.lstat(p);if(!st.isDirectory()||st.isSymbolicLink())throw Error('Unsafe translation limiter directory')}
      if(!inside(root,dir)||!inside(dir,claims))throw Error('Unsafe translation limiter directory');
    })().catch(e=>{this.initialized=undefined;throw e});
    await this.initialized;
  }
  private claimFile(seq:number){return path.join(this.claims,String(seq).padStart(16,'0')+'.json')}
  private async head():Promise<number>{
    const raw=await readJson(this.headFile);
    if(raw===undefined)return 0;
    const n=(raw as {sequence?:unknown})?.sequence;
    if(typeof n!=='number'||!Number.isSafeInteger(n)||n<1)throw Error('Invalid translation limiter head');
    return n;
  }
  private async claim(seq:number):Promise<MutexClaim|undefined>{
    if(seq===0)return undefined;
    const raw=await readJson(this.claimFile(seq));
    if(raw===undefined)return undefined;
    const c=raw as MutexClaim;
    if(!c||!Number.isSafeInteger(c.pid)||c.pid<=0||typeof c.token!=='string'||!UUID.test(c.token)||(c.status!=='active'&&c.status!=='released'))throw Error('Invalid translation limiter claim');
    return c;
  }
  private async mutex(signal?:AbortSignal):Promise<()=>Promise<void>>{
    await this.init();
    const start=Date.now();
    for(;;){
      abort(signal);
      if(Date.now()-start>this.mutexWaitMs)throw Error('Translation limiter lock timed out');
      const head=await this.head();let seq=head,latest=await this.claim(seq);
      if(seq>0&&!latest){await sleep(this.pollMs,signal);continue;} // a new head retired the old claim
      // A crash can happen after claiming but before advancing head. Walk any
      // published generations in order until the newest durable claim is found.
      for(;;){const next=await this.claim(seq+1);if(!next)break;seq++;latest=next;}
      if(latest?.status==='active'&&alive(latest.pid)){await sleep(this.pollMs,signal);continue;}
      if(!Number.isSafeInteger(seq+1))throw Error('Translation limiter sequence exhausted');
      const n=seq+1,file=this.claimFile(n),owner:MutexClaim={pid:process.pid,token:randomUUID(),status:'active'};
      if(!await atomicJson(file,owner,true)){await sleep(this.pollMs,signal);continue;}
      // A delayed contender may have linked a previously retired name. The head
      // cannot retreat; never mutate state when this generation has existed.
      const before=await this.head();
      if(before>=n){await fs.unlink(file).catch(()=>{});continue;}
      try{await atomicJson(this.headFile,{sequence:n});}
      catch(e){await atomicJson(file,{...owner,status:'released'}).catch(()=>{});throw e}
      // Only strictly retired generations are eligible for cleanup. A claimant
      // whose stale read loses this file will reread the monotone head.
      for(const old of new Set([head,seq]))if(old>0&&old<n)await fs.unlink(this.claimFile(old)).catch(()=>{});
      return async()=>{await atomicJson(file,{...owner,status:'released'});};
    }
  }
  private async read(limit:number):Promise<LimiterState>{
    const raw=await readJson(this.stateFile);
    if(raw===undefined)return initial(limit);
    if(!validState(raw))throw Error('Invalid global translation limiter state');
    return raw;
  }
  private prune(s:LimiterState){s.leases=s.leases.filter(l=>alive(l.pid))}
  private view(s:LimiterState):LimiterStatus{return{active:s.leases.filter(l=>alive(l.pid)).length,limit:s.limit,effectiveLimit:s.effectiveLimit,cooldownUntil:s.cooldownUntil}}
  private changeCap(s:LimiterState,n:number){
    if(n===s.limit)return;
    const unrestricted=s.effectiveLimit===s.limit&&Date.now()>=s.cooldownUntil;
    s.limit=n;s.effectiveLimit=unrestricted?n:Math.min(n,s.effectiveLimit);
  }
  private async mutate<T>(limit:number,action:(s:LimiterState)=>T,signal?:AbortSignal):Promise<T>{
    requireLimit(limit);abort(signal);
    const release=await this.mutex(signal);
    try{
      abort(signal);
      const s=await this.read(limit);this.prune(s);
      const result=action(s);
      await atomicJson(this.stateFile,s);return result;
    }finally{await release()}
  }
  /** Explicit application-scope setting publication. Acquire never changes
   * the already-configured global cap in either direction. */
  async configure(limit:number):Promise<LimiterStatus>{
    return this.mutate(limit,s=>{this.changeCap(s,limit);return this.view(s)});
  }
  async status(limit:number):Promise<LimiterStatus>{
    requireLimit(limit);await this.init();
    return this.view(await this.read(limit));
  }
  async acquire(limit:number,signal?:AbortSignal):Promise<TranslationPermit>{
    requireLimit(limit);await this.init();abort(signal);
    for(;;){
      abort(signal);
      const view=await this.status(limit);
      if(view.active<Math.min(limit,view.effectiveLimit)&&Date.now()>=view.cooldownUntil){
        const token=randomUUID();
        const obtained=await this.mutate(limit,s=>{
          if(Date.now()<s.cooldownUntil||s.leases.length>=Math.min(limit,s.effectiveLimit))return false;
          s.leases.push({pid:process.pid,token,at:Date.now()});return true;
        },signal);
        if(obtained){
          let done=false;let pending:Promise<void>|undefined;
          const permit:TranslationPermit={release:()=>{
            if(done)return Promise.resolve();
            if(!pending)pending=this.mutate(limit,s=>{s.leases=s.leases.filter(l=>l.token!==token||l.pid!==process.pid)}).then(()=>{done=true}).finally(()=>{pending=undefined});
            return pending;
          }};
          if(signal?.aborted){await permit.release();abort(signal)}
          return permit;
        }
      }
      await sleep(this.pollMs+Math.floor(Math.random()*Math.max(1,this.pollMs/2)),signal);
    }
  }
  async backoff(limit:number,retryAfterMs:number|undefined,kind:'rate'|'network'):Promise<LimiterStatus>{
    return this.mutate(limit,s=>{
      const now=Date.now(),fallback=kind==='rate'?this.cooldownMs:this.networkCooldownMs;
      const delay=typeof retryAfterMs==='number'&&Number.isFinite(retryAfterMs)?Math.max(fallback,Math.min(MAX_COOLDOWN,Math.max(0,retryAfterMs))):fallback;
      if(now>=s.burstUntil)s.effectiveLimit=Math.max(1,Math.floor(s.effectiveLimit/2));
      s.cooldownUntil=Math.max(s.cooldownUntil,now+Math.min(MAX_COOLDOWN,delay));
      s.burstUntil=Math.max(s.burstUntil,s.cooldownUntil);s.successes=0;
      return this.view(s);
    });
  }
  async reportSuccess(limit:number):Promise<LimiterStatus>{
    const view=await this.status(limit);if(view.effectiveLimit===view.limit||Date.now()<view.cooldownUntil)return view;
    return this.mutate(limit,s=>{
      if(Date.now()>=s.cooldownUntil&&s.effectiveLimit<s.limit){
        if(++s.successes>=this.recoverySuccesses){s.effectiveLimit++;s.successes=0;}
      }
      return this.view(s);
    });
  }
}
