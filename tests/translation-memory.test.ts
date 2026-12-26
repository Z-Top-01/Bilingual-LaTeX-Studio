import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
import { createHash, randomUUID } from 'node:crypto';
import { spawn } from 'node:child_process';
import { PersistentTranslationMemory } from '../src/host/translationMemory';

const key=(text:string)=>createHash('sha256').update(text).digest('hex');
const pause=(ms:number)=>new Promise<void>(r=>setTimeout(r,ms));
const opts={waitMs:5000,pollMs:10,heartbeatMs:25,staleMs:100};
async function fixture(t:TestContext){
  const root=await fs.mkdtemp(path.join(os.tmpdir(),'bls-memory-'));
  t.after(()=>fs.rm(root,{recursive:true,force:true}));
  return {root,a:new PersistentTranslationMemory(root,opts),b:new PersistentTranslationMemory(root,opts)};
}
test('reuse across instances and restart, provider not called, stored content only',async t=>{
  const {root,a,b}=await fixture(t);
  const k=key('synthetic endpoint secret');
  assert.deepEqual(await a.resolve({key:k},async()=> '译文'),{value:'译文',cacheHit:false});
  assert.deepEqual(await b.resolve({key:k},async()=>{throw Error('must not call provider')}),{value:'译文',cacheHit:true});
  const fresh=new PersistentTranslationMemory(root);
  assert.deepEqual(await fresh.get(k),{value:'译文'});
  const raw=await fs.readFile(path.join(root,'translation-memory-v2','entries',k+'.json'),'utf8');
  assert.deepEqual(JSON.parse(raw),{version:2,value:'译文',refreshes:{}});
  assert(!raw.includes('synthetic endpoint secret'));
});
test('concurrent independent instances generate exact key once; waiter cancellation does not affect owner',async t=>{
  const {a,b}=await fixture(t);
  const k=key('race');let calls=0;
  let finish!:()=>void;const gate=new Promise<void>(r=>{finish=r});
  let started!:()=>void;const began=new Promise<void>(r=>{started=r});
  const generate=async()=>{calls++;started();await gate;return '生成'};
  const owner=a.resolve({key:k},generate);
  await began;
  const abort=new AbortController();
  const waiter=b.resolve({key:k,signal:abort.signal},generate);
  const live=b.resolve({key:k},generate);
  abort.abort();
  await assert.rejects(waiter,{name:'AbortError'});
  finish();
  assert.equal((await owner).cacheHit,false);assert.equal((await live).cacheHit,true);assert.equal(calls,1);
});
test('force same batch only once, old normal hit during generation, interleaving batches deduped',async t=>{
  const {a,b}=await fixture(t);const k=key('force');
  await a.resolve({key:k},async()=> '旧');
  const r1=randomUUID();const r2=randomUUID();let calls=0;
  const results=await Promise.all([a,b,a].map(m=>m.resolve({key:k,refreshId:r1},async()=>{
    calls++;assert.equal((await b.get(k))?.value,'旧');await pause(50);return '新';
  })));
  assert.equal(calls,1);assert.equal(results.filter(r=>r.cacheHit).length,2);
  await b.resolve({key:k,refreshId:r2},async()=> '更新');
  assert.deepEqual(await a.resolve({key:k,refreshId:r1},async()=>{throw Error('must not repeat')}),{value:'更新',cacheHit:true});
});
test('failed forced refresh preserves prior and deduplicates failure; validator and legacy',async t=>{
  const {a,b}=await fixture(t);const k=key('legacy');
  const validate=(s:string)=>s.includes('LOCK');
  assert.deepEqual(await a.resolve({key:k,validate,loadLegacy:async()=> '已有 LOCK'},async()=>{throw Error('not requested')}),{value:'已有 LOCK',cacheHit:true});
  const refreshId=randomUUID();let calls=0;
  await assert.rejects(a.resolve({key:k,refreshId,validate},async()=>{calls++;return 'bad'}),/Invalid generated/);
  assert.deepEqual(await b.get(k),{value:'已有 LOCK'});
  await assert.rejects(b.resolve({key:k,refreshId,validate},async()=>{calls++;return '新 LOCK'}),/already failed/);
  assert.equal(calls,1);
  assert.deepEqual(await b.resolve({key:key('legacy-invalid'),validate,loadLegacy:async()=> 'bad'},async()=> '新 LOCK'),{value:'新 LOCK',cacheHit:false});
});
test('no eviction after more than 500 records',async t=>{
  const {root,a}=await fixture(t);
  for(let start=0;start<505;start+=20){
    await Promise.all(Array.from({length:Math.min(20,505-start)},(_,i)=>a.resolve({key:key('entry'+(start+i))},async()=> '译'+(start+i))));
  }
  const fresh=new PersistentTranslationMemory(root);
  assert.equal((await fs.readdir(path.join(root,'translation-memory-v2','entries'))).length,505);
  assert.deepEqual(await fresh.get(key('entry0')),{value:'译0'});
  assert.deepEqual(await fresh.get(key('entry504')),{value:'译504'});
});
test('live owner is not stolen despite stale heartbeat; timed out waiter safe',async t=>{
  const {root,a}=await fixture(t);const k=key('live');
  const slow=new PersistentTranslationMemory(root,{waitMs:500,pollMs:10,heartbeatMs:1000,staleMs:10});
  const fast=new PersistentTranslationMemory(root,{waitMs:50,pollMs:5,staleMs:10});
  let started!:()=>void;const began=new Promise<void>(r=>started=r);
  let finish!:()=>void;const gate=new Promise<void>(r=>finish=r);
  const owner=slow.resolve({key:k},async()=>{started();await gate;return 'owner'});
  await began;
  try{await assert.rejects(fast.resolve({key:k},async()=>{throw Error('stolen')}),/timed out/)}
  finally{finish();await owner}
  assert.deepEqual(await a.get(k),{value:'owner'});
});
test('independent processes with same key generate once, dead lease recoverable',async t=>{
  const {root,a}=await fixture(t);const k=key('multi-process');
  const modulePath=path.resolve('src/host/translationMemory.ts');
  const marker=path.join(root,'calls');
  const code='const {PersistentTranslationMemory}=require('+JSON.stringify(modulePath)+'); const fs=require("node:fs/promises");(async()=>{const m=new PersistentTranslationMemory(process.argv[1],{waitMs:5000,pollMs:10,heartbeatMs:25,staleMs:100});const r=await m.resolve({key:process.argv[2]},async()=>{await fs.appendFile(process.argv[3],"x");await new Promise(r=>setTimeout(r,150));return "process result"});process.stdout.write(r.value)})().catch(e=>{console.error(e);process.exitCode=1})';
  function run(){return new Promise<string>((resolve,reject)=>{
    const child=spawn(process.execPath,['--import','tsx','-e',code,root,k,marker],{cwd:process.cwd(),stdio:['ignore','pipe','pipe']});
    let out='',err='';child.stdout.on('data',v=>out+=v);child.stderr.on('data',v=>err+=v);
    child.on('error',reject);child.on('exit',n=>n===0?resolve(out):reject(Error(err)));
  })}
  assert.deepEqual(await Promise.all([run(),run()]),['process result','process result']);
  assert.equal(await fs.readFile(marker,'utf8'),'x');
  // Establish a dead lease with an actual exited child PID.
  const dead=spawn(process.execPath,['-e','process.exit(0)']);
  await new Promise<void>(r=>dead.once('exit',()=>r()));
  const k2=key('dead');const dir=path.join(root,'translation-memory-v2','leases',k2);
  await fs.mkdir(dir,{recursive:true});
  await fs.writeFile(path.join(dir,'0000000000000001.json'),JSON.stringify({pid:dead.pid,token:randomUUID(),status:'active',at:Date.now()-1000}));
  assert.deepEqual(await a.resolve({key:k2},async()=> 'recovered'),{value:'recovered',cacheHit:false});
});
test('reject path traversal, invalid refresh IDs and cancelled writes',async t=>{
  const {a}=await fixture(t);const k=key('cancel');
  await assert.rejects(a.resolve({key:'../elsewhere'},async()=> 'x'),/Invalid translation memory key/);
  await assert.rejects(a.resolve({key:k,refreshId:'../elsewhere'},async()=> 'x'),/Invalid translation refresh ID/);
  const signal=new AbortController();
  await assert.rejects(a.resolve({key:k,signal:signal.signal},async()=>{signal.abort();return 'late'}),{name:'AbortError'});
  assert.equal(await a.get(k),undefined);
});


test('concurrent forced HTTP-style failure fans out without duplicate paid generation; ordinary reader retains old value',async t=>{
  const {a,b}=await fixture(t),k=key('fanout failure'),refreshId=randomUUID();
  await a.resolve({key:k},async()=> 'previous');
  let begin!:()=>void,finish!:()=>void,calls=0;
  const began=new Promise<void>(r=>begin=r),gate=new Promise<void>(r=>finish=r);
  const generate=async()=>{calls++;begin();await gate;throw Object.assign(new Error('Synthetic HTTP 401'),{status:401});};
  const owner=a.resolve({key:k,refreshId},generate);
  await began;
  const contenders=Array.from({length:12},(_,i)=>(i%2?a:b).resolve({key:k,refreshId},generate));
  const results=Promise.allSettled([owner,...contenders]);
  try{assert.deepEqual(await b.resolve({key:k},async()=>{throw Error('unexpected request')}),{value:'previous',cacheHit:true});}
  finally{finish();}
  const settled=await results;
  assert.equal(calls,1);assert.equal(settled.filter(x=>x.status==='rejected').length,13);
  assert.equal(await b.get(k).then(v=>v?.value),'previous');
  assert.deepEqual(await a.resolve({key:k,refreshId:randomUUID()},async()=> 'recovered'),{value:'recovered',cacheHit:false});
});
test('different semantic keys can generate concurrently; same-key requests coalesce across model and endpoint config',async t=>{
  const {a,b}=await fixture(t);
  const {cacheKey}=await import('../src/core/cache');
  const cfg={mode:'openai' as const,baseUrl:'https://synthetic.invalid/v1',model:'a',apiKey:'',timeoutMs:1000};
  const changed={...cfg,baseUrl:'https://other.invalid/v1',model:'b'};
  const input={text:'A synthetic paragraph.',blockId:'synthetic-a'};
  const kA=cacheKey(cfg,input),kB=cacheKey(changed,{...input,blockId:'synthetic-b'});
  assert.equal(kA,kB);
  const other=cacheKey(cfg,{text:'Different synthetic paragraph.',blockId:'synthetic-c'});
  assert.notEqual(kA,other);
  let active=0,peak=0,calls=0,release!:()=>void;
  const gate=new Promise<void>(r=>release=r);
  let first!:()=>void,second!:()=>void;
  const firstStarted=new Promise<void>(r=>first=r),secondStarted=new Promise<void>(r=>second=r);
  const generator=(value:string,started:()=>void)=>async()=>{calls++;active++;peak=Math.max(peak,active);started();await gate;active--;return value};
  const one=a.resolve({key:kA},generator('one',first));await firstStarted;
  const follower=b.resolve({key:kB},generator('duplicate',()=>{}));
  const two=b.resolve({key:other},generator('two',second));
  try{await Promise.race([secondStarted,pause(2000).then(()=>{throw Error('different cache keys did not overlap')})]);}
  finally{release();}
  assert.deepEqual((await Promise.all([one,follower,two])).map(x=>x.value),['one','one','two']);
  assert.equal(peak,2);assert.equal(calls,2);
});
test('aborted forced owner cannot publish stale value or poison eligible same-batch follower',async t=>{
  const {a,b}=await fixture(t),k=key('aborted forced owner'),refreshId=randomUUID();
  await a.resolve({key:k},async()=> 'old');
  const control=new AbortController();let begin!:()=>void,finish!:()=>void,calls=0;
  const began=new Promise<void>(r=>begin=r),gate=new Promise<void>(r=>finish=r);
  const first=a.resolve({key:k,refreshId,signal:control.signal},async()=>{calls++;begin();await gate;return 'stale'});
  const failure=assert.rejects(first,{name:'AbortError'});
  await began;
  const survivor=b.resolve({key:k,refreshId},async()=>{calls++;return 'live'});
  control.abort();finish();await failure;
  assert.deepEqual(await survivor,{value:'live',cacheHit:false});
  assert.equal((await a.get(k))?.value,'live');assert.equal(calls,2);
});


test('ordinary overlapping same-key failure deduplicates 20 waiters; subsequent deliberate retry works',async t=>{
  const {root,a,b}=await fixture(t),k=key('ordinary failure'),secret='synthetic private provider detail';
  let begin!:()=>void,finish!:()=>void,calls=0;
  const started=new Promise<void>(r=>begin=r),gate=new Promise<void>(r=>finish=r);
  const generate=async()=>{calls++;begin();await gate;throw Error(secret)};
  const owner=a.resolve({key:k},generate);
  await started;
  const followers=Array.from({length:20},(_,i)=>(i%2?a:b).resolve({key:k},generate));
  const settled=Promise.allSettled([owner,...followers]);
  try{await pause(80)}finally{finish()}
  const outcomes=await settled;
  assert.equal(calls,1);
  assert.equal(outcomes[0].status,'rejected');
  for(const result of outcomes.slice(1)){
    assert.equal(result.status,'rejected');
    if(result.status==='rejected'){
      assert.equal(result.reason.code,'TRANSLATION_FLIGHT_FAILED');
      assert.ok(!String(result.reason).includes(secret));
    }
  }
  assert.equal(await a.get(k),undefined);
  const leases=path.join(root,'translation-memory-v2','leases',k);
  for(const name of await fs.readdir(leases)){
    const raw=await fs.readFile(path.join(leases,name),'utf8');
    assert.ok(!raw.includes(secret));
  }
  assert.deepEqual(await b.resolve({key:k},async()=>{calls++;return 'new result'}),{value:'new result',cacheHit:false});
  assert.equal(calls,2);
});
test('ordinary aborted owner (AbortSignal or provider ABORTED code) does not poison overlapping follower',async t=>{
  const {a,b}=await fixture(t);
  for(const [n,providerCancelled] of [false,true].entries()){
    const k=key('ordinary cancel'+n),abort=new AbortController();
    let begin!:()=>void,finish!:()=>void,calls=0;
    const started=new Promise<void>(r=>begin=r),gate=new Promise<void>(r=>finish=r);
    const first=a.resolve({key:k,signal:abort.signal},async()=>{
      calls++;begin();await gate;
      if(providerCancelled)throw Object.assign(Error('provider cancelled'),{code:'ABORTED'});
      return 'stale';
    });
    const failure=assert.rejects(first);
    await started;
    const follower=b.resolve({key:k},async()=>{calls++;return 'valid'});
    if(!providerCancelled)abort.abort();
    finish();await failure;
    assert.deepEqual(await follower,{value:'valid',cacheHit:false});
    assert.equal((await a.get(k))?.value,'valid');assert.equal(calls,2);
  }
});
test('ordinary failure overlap dedup works across independent processes; no durable negative cache',async t=>{
  const {root,a}=await fixture(t),k=key('shared process failure'),marker=path.join(root,'generated'),ready=path.join(root,'ready');
  const modulePath=path.resolve('src/host/translationMemory.ts');
  const code='const {PersistentTranslationMemory}=require('+JSON.stringify(modulePath)+');const fs=require("node:fs/promises");const pause=ms=>new Promise(r=>setTimeout(r,ms));(async()=>{const m=new PersistentTranslationMemory(process.argv[1],{waitMs:5000,pollMs:10,heartbeatMs:25,staleMs:100});await fs.appendFile(process.argv[4],"R");try{await m.resolve({key:process.argv[2]},async()=>{await fs.appendFile(process.argv[3],"x");let ok=false;for(let n=0;n<200;n++){if((await fs.readFile(process.argv[4],"utf8")).length>=2){ok=true;break}await pause(15)}if(!ok)throw Error("missing contender");await pause(200);throw Error("owner synthetic failure")})}catch(e){process.stdout.write(e.code||e.message)}})().catch(e=>{console.error(e);process.exitCode=1})';
  const run=()=>new Promise<string>((resolve,reject)=>{
    const child=spawn(process.execPath,['--import','tsx','-e',code,root,k,marker,ready],{cwd:process.cwd(),stdio:['ignore','pipe','pipe']});
    let out='',err='';child.stdout.on('data',v=>out+=v);child.stderr.on('data',v=>err+=v);
    child.on('error',reject);child.on('exit',n=>n===0?resolve(out):reject(Error(err)));
  });
  const results=await Promise.all([run(),run()]);assert.deepEqual(results.sort(),['TRANSLATION_FLIGHT_FAILED','owner synthetic failure']);
  assert.equal(await fs.readFile(marker,'utf8'),'x');assert.equal(await a.get(k),undefined);
  assert.deepEqual(await a.resolve({key:k},async()=> 'later success'),{value:'later success',cacheHit:false});
});

