import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import {randomUUID} from 'node:crypto';
import type {ProviderUsageEvent,UsagePhase} from '../core/provider';
type CacheEvent={stage:'cache';count:number};
type StoredEvent=ProviderUsageEvent|CacheEvent;
const PHASES=new Set<UsagePhase>(['translate','revise','create-prose','polish','macro-compatibility']);
const UUID=/^[a-f0-9-]{36}$/u;
const integer=(x:unknown):x is number=>typeof x==='number'&&Number.isSafeInteger(x)&&x>=0;
export interface UsageSummary {
  attempts:number;successes:number;failures:number;cancelled:number;cacheHits:number;
  pendingOrUnrecorded:number;knownUsageAttempts:number;promptTokens?:number;completionTokens?:number;totalTokens?:number;
  byPhase:Record<UsagePhase,number>;
}
/** Account-local, append-only sanitized attempt events, atomic unique files.
 * No endpoint, model, cost estimate, path, account, source or response text. */
export class UsageStore {
  private readonly directory:string;
  private pending=new Set<Promise<unknown>>();
  constructor(globalDirectory:string){this.directory=path.join(globalDirectory,'translation-usage-v1')}
  private async append(name:string,event:StoredEvent){
    await fs.mkdir(this.directory,{recursive:true,mode:0o700});
    const st=await fs.lstat(this.directory);if(!st.isDirectory()||st.isSymbolicLink())throw Error('Unsafe usage directory');
    const file=path.join(this.directory,name+'.json'),tmp=file+'.'+randomUUID()+'.tmp';
    try{
      const fd=await fs.open(tmp,'wx',0o600);
      try{await fd.writeFile(JSON.stringify(event),'utf8');await fd.sync()}finally{await fd.close()}
      try{await fs.link(tmp,file)}catch(e){if((e as NodeJS.ErrnoException).code!=='EEXIST')throw e}
    }finally{await fs.unlink(tmp).catch(()=>{})}
  }
  private track(p:Promise<void>):Promise<void>{this.pending.add(p);void p.finally(()=>this.pending.delete(p)).catch(()=>{});return p}
  record(event:ProviderUsageEvent):Promise<void>{
    if(!event||!UUID.test(event.attemptId)||!PHASES.has(event.phase))return Promise.resolve();
    if(event.stage==='start')return this.track(this.append(event.attemptId+'.start',{attemptId:event.attemptId,phase:event.phase,stage:'start'}));
    if(event.stage!=='finish'||!['success','failure','cancelled'].includes(event.outcome))return Promise.resolve();
    const safe:ProviderUsageEvent={attemptId:event.attemptId,phase:event.phase,stage:'finish',outcome:event.outcome,
      ...(integer(event.status)&&event.status>=100&&event.status<=599?{status:event.status}:{}),
      ...(integer(event.promptTokens)?{promptTokens:event.promptTokens}:{}),
      ...(integer(event.completionTokens)?{completionTokens:event.completionTokens}:{}),
      ...(integer(event.totalTokens)?{totalTokens:event.totalTokens}:{})};
    return this.track(this.append(event.attemptId+'.finish',safe));
  }
  recordCacheHit(count=1):Promise<void>{
    if(!integer(count)||count===0||count>100_000)return Promise.resolve();
    return this.track(this.append(randomUUID()+'.cache',{stage:'cache',count}));
  }
  async flush(){await Promise.allSettled([...this.pending]);}
  async summary():Promise<UsageSummary>{
    await this.flush();
    const summary:UsageSummary={attempts:0,successes:0,failures:0,cancelled:0,cacheHits:0,pendingOrUnrecorded:0,knownUsageAttempts:0,byPhase:{translate:0,revise:0,'create-prose':0,polish:0,'macro-compatibility':0}};
    let names:string[]=[];try{names=await fs.readdir(this.directory)}catch(e){if((e as NodeJS.ErrnoException).code!=='ENOENT')throw e;}
    const events=new Map<string,{start?:UsagePhase;finish?:Extract<ProviderUsageEvent,{stage:'finish'}>}>();
    for(const name of names){
      if(!/^[a-f0-9-]{36}\.(?:start|finish|cache)\.json$/u.test(name))continue;
      try{
        const file=path.join(this.directory,name),st=await fs.lstat(file);if(!st.isFile()||st.isSymbolicLink()||st.size>4096)continue;
        const event=JSON.parse(await fs.readFile(file,'utf8')) as StoredEvent;
        if(event.stage==='cache'&&name.endsWith('.cache.json')&&integer(event.count)&&event.count<=100_000){summary.cacheHits+=event.count;continue;}
        if(event.stage!=='start'&&event.stage!=='finish'||!UUID.test(event.attemptId)||!PHASES.has(event.phase)||name!==event.attemptId+'.'+event.stage+'.json')continue;
        const e=events.get(event.attemptId)??{};
        if(event.stage==='start')e.start=event.phase;else if(['success','failure','cancelled'].includes(event.outcome))e.finish=event;
        events.set(event.attemptId,e);
      }catch{/* unreadable record is excluded, never logged */}
    }
    for(const e of events.values()){
      const phase=e.start??e.finish?.phase;if(!phase)continue;
      summary.attempts++;summary.byPhase[phase]++;
      const f=e.finish;if(!f||f.phase!==phase){summary.pendingOrUnrecorded++;continue;}
      if(f.outcome==='success')summary.successes++;else if(f.outcome==='failure')summary.failures++;else summary.cancelled++;
      let known=false;
      for(const key of ['promptTokens','completionTokens','totalTokens'] as const)if(integer(f[key])){summary[key]=(summary[key]??0)+f[key]!;known=true;}
      if(known)summary.knownUsageAttempts++;
    }
    return summary;
  }
}
