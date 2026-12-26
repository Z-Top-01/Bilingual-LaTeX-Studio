import {test,type TestContext} from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
import {spawn} from 'node:child_process';
import {GlobalTranslationLimiter,type TranslationPermit} from '../src/host/translationLimiter';
const pause=(ms:number)=>new Promise<void>(r=>setTimeout(r,ms));
const opts={pollMs:7,mutexWaitMs:30_000,cooldownMs:100,networkCooldownMs:60,recoverySuccesses:2};
async function fixture(t:TestContext){
  const root=await fs.mkdtemp(path.join(os.tmpdir(),'bls-limiter-'));
  t.after(()=>fs.rm(root,{recursive:true,force:true}));
  return{root,a:new GlobalTranslationLimiter(root,opts),b:new GlobalTranslationLimiter(root,opts)};
}
async function until(fn:()=>boolean|Promise<boolean>,ms=12000){const end=Date.now()+ms;while(Date.now()<end){if(await fn())return;await pause(10)}throw Error('Limiter condition timed out')}
test('default 30 permits across concurrent instances, queued waiters and exact-once release',async t=>{
  const{a,b}=await fixture(t);
  await a.configure(30);
  const permits:TranslationPermit[]=[];
  let acquired=0;
  const jobs=Array.from({length:35},(_,i)=>(i%2?a:b).acquire(30).then(p=>{permits.push(p);acquired++;return p}));
  await until(async()=>acquired===30);
  assert.equal((await b.status(30)).active,30);
  await pause(40);assert.equal(acquired,30);
  await Promise.all(permits.slice(0,5).map(p=>p.release()));
  await until(()=>acquired===35);
  assert.equal((await a.status(30)).active,30);
  for(const p of await Promise.all(jobs)){await p.release();await p.release()}
  assert.equal((await b.status(30)).active,0);
});
test('lower cap across windows does not kill active owners, and stale higher parameter cannot raise it',async t=>{
  const{a,b}=await fixture(t);await a.configure(4);
  const permits=await Promise.all(Array.from({length:4},()=>a.acquire(4)));
  assert.deepEqual(await b.configure(2),{active:4,limit:2,effectiveLimit:2,cooldownUntil:0});
  let acquired=false;
  const wait=b.acquire(4).then(p=>{acquired=true;return p});
  await permits[0].release();await permits[1].release();await pause(60);assert.equal(acquired,false);
  await permits[2].release();await until(()=>acquired);
  assert.equal((await a.status(4)).limit,2);assert.equal((await a.status(4)).active,2);
  await permits[3].release();await (await wait).release();
  assert.equal((await b.configure(5)).effectiveLimit,5);
  const p=await a.acquire(5);await p.release();
  assert.equal((await a.status(5)).active,0);
});
test('aborted waiting acquire never leaks permits; existing owner remains live',async t=>{
  const{a,b}=await fixture(t);
  const owner=await a.acquire(1);
  const controller=new AbortController(),pending=b.acquire(1,controller.signal);
  await pause(30);controller.abort();await assert.rejects(pending,{name:'AbortError'});
  assert.equal((await b.status(1)).active,1);
  await owner.release();assert.equal((await a.status(1)).active,0);
  const early=new AbortController();early.abort();await assert.rejects(a.acquire(1,early.signal),{name:'AbortError'});
  assert.equal((await b.status(1)).active,0);
});
test('shared rate burst halves once, cooldown blocks all instances, successes recover gradually',async t=>{
  const{a,b}=await fixture(t);await a.configure(30);
  let s=await a.backoff(30,120,'rate');assert.equal(s.effectiveLimit,15);
  s=await b.backoff(30,150,'rate');assert.equal(s.effectiveLimit,15);assert.ok(s.cooldownUntil>Date.now());
  let acquired=false;
  const waiting=b.acquire(30).then(p=>{acquired=true;return p});
  await pause(40);assert.equal(acquired,false);
  await a.reportSuccess(30);assert.equal((await b.status(30)).effectiveLimit,15);
  const p=await waiting;await p.release();
  await a.reportSuccess(30);assert.equal((await b.status(30)).effectiveLimit,15);
  assert.equal((await b.reportSuccess(30)).effectiveLimit,16);
  assert.equal((await a.backoff(30,undefined,'network')).effectiveLimit,8);
  await b.backoff(30,120_000,'rate');
  assert.ok((await a.status(30)).cooldownUntil-Date.now()>110_000,'long retry-after not shortened');
});
test('actual independent processes share one aggregate cap and dead process permits are reclaimed',async t=>{
  const{root,a}=await fixture(t);await a.configure(3);
  const modulePath=path.resolve('src/host/translationLimiter.ts');
  const code='const {GlobalTranslationLimiter}=require('+JSON.stringify(modulePath)+');(async()=>{const m=new GlobalTranslationLimiter(process.argv[1],{pollMs:10});const p=await m.acquire(3);console.log("ACQUIRED"); if(process.argv[2]==="dead")process.exit(0);await new Promise(r=>setTimeout(r,Number(process.argv[2])));await p.release();console.log("RELEASED")})().catch(e=>{console.error(e);process.exitCode=1})';
  const children:ReturnType<typeof spawn>[]=[];
  t.after(()=>{for(const c of children)if(c.exitCode===null)c.kill()});
  function child(duration:string){
    const c=spawn(process.execPath,['--import','tsx','-e',code,root,duration],{cwd:process.cwd(),stdio:['ignore','pipe','pipe']});
    children.push(c);let log='',err='';c.stdout!.on('data',v=>log+=v);c.stderr!.on('data',v=>err+=v);
    const done=new Promise<void>((resolve,reject)=>{c.on('error',reject);c.on('exit',n=>n===0?resolve():reject(Error(err)))});
    return{done,log:()=>log};
  }
  const hold=await a.acquire(3);
  const workers=Array.from({length:4},()=>child('350'));
  let peak=0;
  while(workers.some(w=>!w.log().includes('RELEASED'))){
    peak=Math.max(peak,(await a.status(3)).active);assert.ok(peak<=3);await pause(20);
    if(children.every(c=>c.exitCode!==null))break;
  }
  await Promise.all(workers.map(w=>w.done));assert.equal(peak,3);
  assert.equal((await a.status(3)).active,1);await hold.release();
  const dead=child('dead');await dead.done;assert.match(dead.log(),/ACQUIRED/);
  assert.equal((await a.status(3)).active,0,'dead owner not counted');
  const all=await Promise.all([a.acquire(3),a.acquire(3),a.acquire(3)]);
  assert.equal((await a.status(3)).active,3);
  await Promise.all(all.map(p=>p.release()));
  assert.equal((await a.status(3)).active,0);
});
test('durable metadata has no source or credential fields; invalid configured limit rejected',async t=>{
  const{root,a}=await fixture(t);
  const p=await a.acquire(100);await p.release();
  for(const value of [0,101,-1,1.5,NaN])await assert.rejects(a.acquire(value),/integer/);
  const state=JSON.parse(await fs.readFile(path.join(root,'translation-limiter-v1','state.json'),'utf8'));
  assert.deepEqual(Object.keys(state).sort(),['version','limit','effectiveLimit','cooldownUntil','burstUntil','successes','leases'].sort());
  assert.deepEqual(state.leases,[]);
});

test('two actual extension-style processes share default 30 slots without overshoot',async t=>{
  const{root,a}=await fixture(t);await a.configure(30);
  const modulePath=path.resolve('src/host/translationLimiter.ts'),gate=path.join(root,'finish');
  const worker='const fs=require("node:fs/promises");const {GlobalTranslationLimiter}=require('+JSON.stringify(modulePath)+');const m=new GlobalTranslationLimiter(process.argv[1],{pollMs:20});const delay=ms=>new Promise(r=>setTimeout(r,ms));Promise.all(Array.from({length:20},async()=>{const p=await m.acquire(30);console.log("ACQUIRED");try{for(;;){try{await fs.access(process.argv[2]);break}catch{await delay(30)}}}finally{await p.release()}})).catch(e=>{console.error(e);process.exitCode=1})';
  const children=Array.from({length:2},()=>spawn(process.execPath,['--import','tsx','-e',worker,root,gate],{cwd:process.cwd(),stdio:['ignore','pipe','pipe']}));
  t.after(()=>{for(const c of children)if(c.exitCode===null)c.kill()});
  let acquired=0,peak=0;
  const jobs=children.map(c=>new Promise<void>((resolve,reject)=>{
    let output='',errors='';
    c.stdout!.on('data',chunk=>{output+=chunk;const lines=output.split(/\r?\n/);output=lines.pop()??'';acquired+=lines.filter(l=>l==='ACQUIRED').length});
    c.stderr!.on('data',chunk=>errors+=chunk);c.on('error',reject);c.on('exit',n=>n===0?resolve():reject(Error(errors)));
  }));
  try{
    await until(async()=>{peak=Math.max(peak,(await a.status(30)).active);assert.ok(peak<=30);return acquired===30},30000);
    assert.equal(peak,30);await pause(100);assert.equal(acquired,30);
  }finally{await fs.writeFile(gate,'synthetic')}
  await Promise.all(jobs);
  assert.equal(acquired,40);assert.equal((await a.status(30)).active,0);
});

test('stale low-limit waiter cannot undo an explicit concurrent global cap increase',async t=>{
  const{a,b}=await fixture(t);await a.configure(2);
  const old=await Promise.all([a.acquire(2),a.acquire(2)]);
  let acquired=false;const stale=b.acquire(2).then(p=>{acquired=true;return p});
  await pause(40);assert.equal(acquired,false);
  assert.equal((await a.configure(30)).limit,30);
  // The old task may still obey its own conservative admission bound, but
  // cannot write that old value into shared application configuration.
  const fresh=await a.acquire(30);
  assert.equal((await b.status(2)).limit,30);assert.equal((await b.status(2)).active,3);
  await old[0].release();await old[1].release();await until(()=>acquired);
  assert.equal((await a.status(30)).limit,30);
  assert.equal((await b.status(2)).effectiveLimit,30);
  await fresh.release();await (await stale).release();
  assert.equal((await a.status(30)).active,0);
});
