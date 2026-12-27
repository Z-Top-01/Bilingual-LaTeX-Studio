import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {createProvider,isDirectionallyValidTranslation,translationModelInput,revisionModelInput,type ProviderConfig,type TranslationInput,type RevisionInput} from '../src/core/provider';
import {cacheKey,legacyCacheKey} from '../src/core/cache';
import {planSentences,sentenceCacheKey,resolveSentenceTranslation} from '../src/core/sentence';
import {PersistentTranslationMemory} from '../src/host/translationMemory';
import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
const cfg:ProviderConfig={mode:'openai',baseUrl:'https://example.invalid/v1',model:'test-model',apiKey:'synthetic',timeoutMs:1000};
const direction='zh-to-en' as const,signal=()=>new AbortController().signal;
const sha=(x:unknown)=>createHash('sha256').update(JSON.stringify(x)).digest('hex');
const envelope=(answer:unknown)=>new Response(JSON.stringify({choices:[{message:{content:JSON.stringify(answer)},finish_reason:'stop'}]}));
test('direction separates permanent identity without altering default forward payload/hash',()=>{
 const input={text:'Known phrase.',blockId:'x'};
 assert.equal(cacheKey(cfg,input),sha(['translation-memory',2,'en->zh-CN','source-map-LOCK-v1','real',input.text,'',[]]));
 assert.equal(cacheKey(cfg,{...input,direction:'en-to-zh'}),cacheKey(cfg,input));
 assert.notEqual(cacheKey(cfg,{...input,direction}),cacheKey(cfg,input));
 assert.deepEqual(translationModelInput({...input,direction:'en-to-zh'}),input);
 assert.equal(translationModelInput({...input,direction}).direction,direction);
 assert.throws(()=>legacyCacheKey(cfg,{...input,direction}),/Reverse/);
});
test('reverse flat strict language, raw numbers, syntax and lock guard',async()=>{
 const input:TranslationInput={text:'本方法保留 GPU 数据 42。[[LOCK_a1]]',blockId:'b',direction,lockKinds:['math']};
 let answer='The method preserves GPU data 42. [[LOCK_a1]]',calls=0;
 const p=createProvider(cfg,async(_u,init)=>{calls++;const body=JSON.parse(String(init?.body));assert.match(body.messages[0].content,/Chinese.*English/);const wire=JSON.parse(body.messages[1].content);assert.equal(wire.direction,direction);assert.equal(wire.text,input.text);return envelope({translation:answer});});
 assert.equal(await p.translate(input,signal(),{protocol:'single'}),answer);
 for(const bad of [input.text,'The method preserves GPU data 43. [[LOCK_a1]]','The method preserves GPU data 42.','The method 42. [[LOCK_a1]] $x$']){
  answer=bad;await assert.rejects(p.translate(input,signal(),{protocol:'single'}));assert.equal(isDirectionallyValidTranslation(input,bad),false);
 }
 assert.equal(calls,5);
});
test('reverse dense segmented request retains leading The and trailing on average, reconstructs every lock',async()=>{
 const text='The [[LOCK_a1]]该方法验证数据。'+Array.from({length:7},(_,i)=>'[[LOCK_a'+(i+2)+']]').join('')+' on average.';
 const input={text,blockId:'dense',direction};let calls=0,wireIds:string[]=[];
 const p=createProvider(cfg,async(_u,init)=>{calls++;const body=JSON.parse(String(init?.body)),wire=JSON.parse(body.messages[1].content);
  assert.equal(wire.direction,direction);assert.equal(wire.text,text);assert.equal(wire.hostHandledAverage,undefined);assert.equal(wire.gaps.length,3);
  assert.equal(wire.gaps[0].text,'The ');assert.equal(wire.gaps[2].text,' on average.');
  wireIds=wire.gaps.map((g:any)=>g.id);
  return envelope({segments:[[wireIds[0],'The '],[wireIds[1],'method validates data.'],[wireIds[2],' on average.']]});
 });
 const result=await p.translate(input,signal());
 assert.match(result,/^The /);assert.match(result,/on average\.$/);assert.ok(isDirectionallyValidTranslation(input,result));assert.equal(calls,1);
});
test('reverse typed anchor and revision/prose schema uses correct languages',async()=>{
 const input:TranslationInput={text:'本方法[[LOCK_a1]]保留数据[[LOCK_a2]]并验证结果。',blockId:'b',direction,lockKinds:['whitespace','math']};
 const revision:RevisionInput={beforeEnglish:'本方法保留数据。',beforeChinese:'The method preserves data.',afterChinese:'The method validates data.',slots:[{id:'s1',text:'本方法保留数据。'}],atoms:[],blockId:'b',direction};
 let mode='anchor',calls=0;
 const p=createProvider(cfg,async(_u,init)=>{calls++;const body=JSON.parse(String(init?.body)),wire=JSON.parse(body.messages[1].content);assert.equal(wire.direction,direction);
  if(mode==='anchor'){assert.ok(wire.regions.length);return envelope({regions:wire.regions.map((r:any)=>[r.id,r.text.includes('[[LOCK_a1]]')?'The method [[LOCK_a1]] preserves data':' and verifies results.'])});}
  if(mode==='revise'){assert.match(body.messages[0].content,/Chinese academic prose revision/);assert.equal(wire.beforeEnglish,revision.beforeEnglish);return envelope({changes:[{slotId:'s1',expectedOldText:'保留',replacement:'验证'}],summary:'Change predicate.',uncertain:false});}
  if(mode==='polish'){assert.match(body.messages[0].content,/Chinese academic prose/);return envelope({changes:[],summary:'No changes.',uncertain:false});}
  assert.match(body.messages[0].content,/NEW English paragraph/);return envelope({english:'该方法充分验证数据并分析结果。',summary:'Faithful.',uncertain:false});
 });
 assert.ok(isDirectionallyValidTranslation(input,await p.translate(input,signal())));
 mode='revise';assert.deepEqual((await p.revise(revision,signal())).changes,[{slotId:'s1',expectedOldText:'保留',replacement:'验证'}]);
 assert.equal(revisionModelInput(revision).direction,direction);
 mode='polish';assert.equal((await p.polish!(revision,signal())).changes.length,0);
 mode='create';assert.equal((await p.createProse!({chinese:'The method validates and analyzes data.',blockId:'new',direction},signal())).english,'该方法充分验证数据并分析结果。');assert.equal(calls,4);
});
test('Chinese sentence batch retains direction and local memory verifies reverse language',async()=>{
 const input:TranslationInput={text:'本方法用于验证实验结果。独立流程可以分析原始样本。',blockId:'b',direction};
 const plan=planSentences(input,[])!;assert.equal(plan.parts.length,2);assert.ok(plan.parts.every(p=>p.input.direction===direction));
 assert.notEqual(sentenceCacheKey('openai',plan.parts[0]),sentenceCacheKey('openai',{...plan.parts[0],input:{...plan.parts[0].input,direction:'en-to-zh'}}));
 const root=await fs.mkdtemp(path.join(os.tmpdir(),'bls-direction-'));try{
  const memory=new PersistentTranslationMemory(root),provider=createProvider(cfg,async(_u,init)=>{
   const body=JSON.parse(String(init?.body)),wire=JSON.parse(body.messages[1].content);assert.equal(wire.direction,direction);
   return envelope({sentences:wire.sentences.map((s:any,i:number)=>({id:s.id,segments:s.gaps.map((g:any)=>[g.id,i?'The independent procedure analyzes samples.':'The method validates results.'])}))});
  });let calls=0;const generate=(items:any)=>{calls++;return provider.translateSentences!(items,signal());};
  const a=await resolveSentenceTranslation(plan,{mode:'openai',memory},generate);assert.equal(a.value,'The method validates results. The independent procedure analyzes samples.');
  const b=await resolveSentenceTranslation(plan,{mode:'openai',memory,offline:true},generate);assert.equal(b.value,a.value);assert.equal(calls,1);
 }finally{await fs.rm(root,{recursive:true,force:true});}
});
test('mock reverse translates known synthetic dictionary and rejects unknown',async()=>{
 const p=createProvider({...cfg,mode:'mock'});const known=await p.translate({text:'This method improves performance.',blockId:'b'},signal());
 assert.equal(await p.translate({text:known,blockId:'b',direction},signal()),'This method improves performance.');
 await assert.rejects(p.translate({text:'未知的合成测试项目内容。',blockId:'b',direction},signal()));
});
