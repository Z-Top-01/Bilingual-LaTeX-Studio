import {test,type TestContext} from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
import {createHash} from 'node:crypto';
import {PersistentTranslationMemory} from '../src/host/translationMemory';
import {planSentences,resolveSentenceTranslation,OfflineTranslationMiss,sentenceCacheKey} from '../src/core/sentence';
import {UsageStore} from '../src/host/usage';
import {createProvider,ProviderError,type ProviderConfig,type SentenceTranslationItem,type RevisionInput} from '../src/core/provider';
const cfg:ProviderConfig={mode:'openai',baseUrl:'https://example.invalid/v1',model:'test-model',apiKey:'fake-private-test',timeoutMs:1000};
const signal=()=>new AbortController().signal;
const hash=(s:string)=>createHash('sha256').update(s).digest('hex');
const answer=(data:unknown,usage?:unknown)=>new Response(JSON.stringify({choices:[{finish_reason:'stop',message:{content:JSON.stringify(data)}}],usage}));
async function fixture(t:TestContext){const root=await fs.mkdtemp(path.join(os.tmpdir(),'bls-expanded-'));t.after(()=>fs.rm(root,{recursive:true,force:true}));return{root,memory:new PersistentTranslationMemory(root)}}
test('initial one batch, changed sentence only one miss, local lock IDs map to changed canonical IDs, all cached offline',async t=>{
 const {memory}=await fixture(t);const input={text:'Our method reduces memory consumption by [[LOCK_a1]]. Independent experiments confirm the reported improvement.',blockId:'b'};
 const plan=planSentences(input,['number'])!;assert.ok(plan);assert.equal(plan.parts.length,2);
 let requests:number[]=[];const generate=async(items:ReadonlyArray<SentenceTranslationItem>)=>{requests.push(items.length);return items.map(i=>({id:i.id,value:'译文'+i.input.text}));};
 const first=await resolveSentenceTranslation(plan,{mode:'openai',memory},generate);
 assert.equal(first.reused,0);assert.equal(first.total,2);assert.match(first.value,/\[\[LOCK_a1\]\]/);
 const changed=planSentences({text:'Our method reduces memory consumption by [[LOCK_a7]]. Additional experiments confirm the reported improvement.',blockId:'new'},['number'])!;
 const second=await resolveSentenceTranslation(changed,{mode:'openai',memory},generate);
 assert.equal(second.reused,1);assert.deepEqual(requests,[2,1]);assert.match(second.value,/\[\[LOCK_a7\]\]/);assert.doesNotMatch(second.value,/LOCK_a1/);
 const offline=await resolveSentenceTranslation(changed,{mode:'openai',memory,offline:true},generate);assert.equal(offline.reused,2);assert.deepEqual(requests,[2,1]);
 const unknown=planSentences({text:'Our method reduces memory consumption by [[LOCK_a7]]. New trials reveal another performance change.',blockId:'new'},['number'])!;
 await assert.rejects(resolveSentenceTranslation(unknown,{mode:'openai',memory,offline:true},generate),OfflineTranslationMiss);
 assert.deepEqual(requests,[2,1]);assert.equal(await memory.get(sentenceCacheKey('mock',plan.parts[0])),undefined);
});
test('unusable sentence plans fall back; malformed aligned batch persists nothing',async t=>{
 const {memory}=await fixture(t);
 assert.equal(planSentences({text:'Short label. Another label.',blockId:'b'},[]),undefined);
 assert.equal(planSentences({text:'Our method reduces memory consumption. However, this remains uncertain.',blockId:'b'},[]),undefined);
 const plan=planSentences({text:'Our method reduces memory consumption. Independent experiments confirm the reported improvement.',blockId:'b'},[])!;
 await assert.rejects(resolveSentenceTranslation(plan,{mode:'openai',memory},async items=>[{id:items[0].id,value:'部分'}]),/Invalid sentence batch/);
 assert.equal((await memory.stats()).count,0);
});
test('memory backup strict validation before merge, never overwrite existing records, no refresh metadata',async t=>{
 const {root,memory}=await fixture(t);const a=hash('a'),b=hash('b');
 await memory.resolve({key:a,refreshId:'batch-private'},async()=> '旧译');
 const backup=await memory.exportBackup();assert.deepEqual(backup,{format:'bls-translation-memory',version:1,entries:[{key:a,value:'旧译'}]});
 const bad={...backup,entries:[{key:b,value:'新译'},{key:'../escape',value:'恶意'}]};
 await assert.rejects(memory.importBackup(bad));assert.equal(await memory.get(b),undefined);
 const dup={...backup,entries:[{key:b,value:'one'},{key:b,value:'two'}]};await assert.rejects(memory.importBackup(dup));
 assert.deepEqual(await memory.importBackup({...backup,entries:[{key:a,value:'overwrite'},{key:b,value:'新译'}]}),{imported:1,skipped:1});
 assert.equal((await memory.get(a))?.value,'旧译');assert.equal((await memory.get(b))?.value,'新译');
 assert.equal((await new PersistentTranslationMemory(root).stats()).count,2);
});
test('one real batch request, strict aligned gap IDs and token usage; polish exact slot schema and cache hit count',async t=>{
 const {root}=await fixture(t);const usage=new UsageStore(root);let calls=0;
 const p=createProvider(cfg,async(_url,init)=>{
   calls++;const body=JSON.parse(String(init?.body)),payload=JSON.parse(body.messages[1].content);
   if(payload.sentences)return answer({sentences:payload.sentences.map((s:any)=>({id:s.id,segments:s.gaps.map((g:any)=>[g.id,'译文'+g.text])}))},{prompt_tokens:120,completion_tokens:40,total_tokens:160});
   assert.match(body.messages[0].content,/Polish/);return answer({changes:[{slotId:'s1',expectedOldText:'significantly',replacement:'substantially'}],summary:'polish',uncertain:false});
 },e=>usage.record(e));
 const batch=await p.translateSentences!([{id:'s0',input:{text:'Our method reduces memory consumption.',blockId:'b'}},{id:'s1',input:{text:'Independent results support [[LOCK_s1]].',blockId:'b'}}],signal());
 assert.equal(batch.length,2);assert.match(batch[1].value,/\[\[LOCK_s1\]\]/);assert.equal(calls,1);
 const input:RevisionInput={beforeEnglish:'Our method significantly improves performance.',beforeChinese:'方法改善性能',afterChinese:'方法改善性能',slots:[{id:'s1',text:'Our method significantly improves performance.'}],atoms:[],blockId:'b'};
 assert.equal((await p.polish!(input,signal())).changes[0].replacement,'substantially');assert.equal(calls,2);
 await usage.recordCacheHit(4);const summary=await usage.summary();
 assert.equal(summary.attempts,2);assert.equal(summary.successes,2);assert.equal(summary.cacheHits,4);assert.equal(summary.knownUsageAttempts,1);assert.equal(summary.totalTokens,160);assert.equal(summary.byPhase.polish,1);
 const raw=(await Promise.all((await fs.readdir(path.join(root,'translation-usage-v1'))).map(f=>fs.readFile(path.join(root,'translation-usage-v1',f),'utf8')))).join('');
 assert.doesNotMatch(raw,/fake-private-test|example.invalid|memory consumption|test-model/);
});
test('HTTP failure and retry counted separately, unknown token totals remain absent, Mock makes no HTTP attempt',async t=>{
 const {root}=await fixture(t);const usage=new UsageStore(root);let calls=0;
 const p=createProvider(cfg,async()=>++calls===1?new Response('',{status:429}):answer({translation:'可译结果'}),e=>usage.record(e));
 await assert.rejects(p.translate({text:'Test',blockId:'b'},signal()));
 await p.translate({text:'Test',blockId:'b'},signal());
 const mock=createProvider({...cfg,mode:'mock'},async()=>{throw Error('must not call')},e=>usage.record(e));
 await mock.translate({text:'Test',blockId:'b'},signal());
 const summary=await usage.summary();assert.equal(summary.attempts,2);assert.equal(summary.failures,1);assert.equal(summary.successes,1);assert.equal(summary.totalTokens,undefined);
});

test('overlapping sentence batches coalesce missing keys across independent memory instances',async t=>{
 const {root,memory}=await fixture(t);const other=new PersistentTranslationMemory(root);
 const keyA=hash('sentence-a'),keyB=hash('sentence-b');let calls=0;
 const generate=async(keys:readonly string[])=>{calls++;await new Promise(r=>setTimeout(r,40));return new Map(keys.map(k=>[k,'result '+k.slice(0,5)]));};
 const a=memory.resolveBatch([{key:keyA},{key:keyB}],signal(),generate);
 const b=other.resolveBatch([{key:keyB},{key:keyA}],signal(),generate);
 const results=await Promise.all([a,b]);assert.equal(calls,1);
 assert.equal(results.flatMap(r=>[...r.values()]).filter(r=>r.cacheHit).length,2);
});
test('actual cancelled HTTP attempt counted once and completed as cancelled, no invented tokens',async t=>{
 const {root}=await fixture(t);const usage=new UsageStore(root);
 const aborter=new AbortController();
 const p=createProvider(cfg,async()=>{aborter.abort();return answer({translation:'不应接受'},{total_tokens:99});},e=>usage.record(e));
 await assert.rejects(p.translate({text:'Test',blockId:'b'},aborter.signal),e=>e instanceof ProviderError&&e.code==='ABORTED');
 const summary=await usage.summary();assert.equal(summary.attempts,1);assert.equal(summary.cancelled,1);assert.equal(summary.totalTokens,undefined);
});

test('offline miss does not poison overlapping cache flight or later online translation; failed batch coalesces',async t=>{
 const {root,memory}=await fixture(t);const other=new PersistentTranslationMemory(root),key=hash('offline-overlap');
 let started!:()=>void;const began=new Promise<void>(r=>started=r);
 const offline=memory.resolve({key},async()=>{started();await new Promise(r=>setTimeout(r,60));throw new OfflineTranslationMiss()});
 await began;const online=other.resolve({key},async()=> 'online translation');
 await assert.rejects(offline,OfflineTranslationMiss);assert.equal((await online).value,'online translation');
 const a=hash('batch-a'),b=hash('batch-b');let requests=0;
 const fail=async()=>{requests++;await new Promise(r=>setTimeout(r,60));throw new Error('simulated provider failure')};
 const first=memory.resolveBatch([{key:a},{key:b}],signal(),fail);
 const second=other.resolveBatch([{key:b},{key:a}],signal(),fail);
 const results=await Promise.allSettled([first,second]);assert.ok(results.every(r=>r.status==='rejected'));
 assert.equal(requests,1);
 const recovered=await memory.resolveBatch([{key:a},{key:b}],signal(),async keys=>new Map(keys.map(k=>[k,'translation'])));
 assert.equal(recovered.size,2);
});
