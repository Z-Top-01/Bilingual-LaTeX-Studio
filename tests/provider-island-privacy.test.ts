import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {createProvider,revisionModelInput,translationModelInput,type ProviderConfig,type TranslationInput,type RevisionInput} from '../src/core/provider';
import {cacheKey} from '../src/core/cache';
import {planSentences,sentenceCacheKey} from '../src/core/sentence';
import {parseSource,modelText} from '../src/core/sourcemap';
import {validateRevision} from '../src/core/safety';

const cfg:ProviderConfig={mode:'openai',baseUrl:'https://example.invalid/v1',model:'synthetic',apiKey:'synthetic',timeoutMs:2000};
const envelope=(answer:unknown)=>new Response(JSON.stringify({choices:[{message:{content:JSON.stringify(answer)},finish_reason:'stop'}]}));
const locks=(s:string)=>s.match(/\[\[LOCK_[A-Za-z0-9_-]+\]\]/gu)??[];
const sig=()=>new AbortController().signal;
const secret=/privateCommand|privateReference|privateLiteral|privateArgument|987654/u;
const translate=(text:string,reverse:boolean)=>text.split(/(\[\[LOCK_[A-Za-z0-9_-]+\]\])/gu).map(p=>locks(p).length||! /\p{L}/u.test(p)?p:(reverse?' faithful neutral text ':' 中性说明 ')).join('');

test('typed island masks are hard anchors in both directions; invalid answers cannot add or move them',async()=>{
 for(const reverse of [false,true]){
  const ptext=reverse?'该方法[[LOCK_a1]]用于验证[[LOCK_a2]]独立示例[[LOCK_a3]]保持原文[[LOCK_a4]]以及数据。':'The method[[LOCK_a1]] validates[[LOCK_a2]] an independent example[[LOCK_a3]] and retains[[LOCK_a4]] the result.';
  const input:TranslationInput={text:ptext,blockId:'neutral',lockKinds:['whitespace','command','structure','number'],...(reverse?{direction:'zh-to-en' as const}:{})};
  let calls=0,malicious=false;
  const provider=createProvider(cfg,async(_url,init)=>{
   calls++;const wire=JSON.parse(JSON.parse(String(init?.body)).messages[1].content);
   assert.doesNotMatch(JSON.stringify(wire),secret);assert.deepEqual(wire.lockKinds,input.lockKinds);assert.ok(wire.regions);
   assert.ok(wire.regions.every((r:any)=>!locks(r.text).some(x=>x!=='[[LOCK_a1]]')));
   const answers=wire.regions.map((r:any)=>[r.id,translate(r.text,reverse)]);
   if(malicious)answers[0][1]+=' [[LOCK_a2]]';
   return envelope({regions:answers});
  });
  const value=await provider.translate(input,sig(),{protocol:'single'});assert.deepEqual(locks(value),locks(ptext));assert.equal(calls,1);
  malicious=true;await assert.rejects(provider.translate(input,sig(),{protocol:'single'}));assert.equal(calls,2);
 }
});

test('cache and sentence partition preserve historic forward identity and isolate reverse/kind changes',()=>{
 const input:TranslationInput={text:'The method validates [[LOCK_a1]] the neutral example. Another method preserves the result.',blockId:'old',lockKinds:['command']};
 const expected=createHash('sha256').update(JSON.stringify(['translation-memory',2,'en->zh-CN','source-map-LOCK-v1','real',input.text,'',['command']])).digest('hex');
 assert.equal(cacheKey(cfg,input,input.lockKinds),expected);assert.equal(cacheKey({...cfg,model:'another'},{...input,blockId:'new'},input.lockKinds),expected);
 assert.notEqual(cacheKey(cfg,{...input,direction:'zh-to-en'},input.lockKinds),expected);
 assert.notEqual(cacheKey(cfg,input,['structure']),expected);
 const plan=planSentences(input,input.lockKinds!)!;assert.equal(plan.parts.length,2);assert.equal(plan.parts[0].input.text.includes('[[LOCK_s1]]'),true);assert.deepEqual(plan.parts[0].lockKinds,['command']);
 assert.notEqual(sentenceCacheKey('openai',plan.parts[0]),sentenceCacheKey('openai',{...plan.parts[0],lockKinds:['structure']}));
 assert.equal(translationModelInput({...input,lockKinds:['unknown-private-kind']}).lockKinds?.[0],'opaque');
});

test('revision projection sends only proven slots and opaque marker metadata, not protected values',async()=>{
 const input:RevisionInput={beforeEnglish:'A neutral [[LOCK_a1]] demonstration [[LOCK_a2]] follows.',beforeChinese:'中性[[LOCK_a1]]示例[[LOCK_a2]]说明。',afterChinese:'清晰[[LOCK_a1]]示例[[LOCK_a2]]说明。',slots:[{id:'s1',text:'A neutral '},{id:'s2',text:' demonstration '},{id:'s3',text:' follows.'}],atoms:[{id:'a1',kind:'command',display:'[[LOCK_a1]]'},{id:'a2',kind:'structure',display:'[[LOCK_a2]]'}],blockId:'neutral'};
 let calls=0,malicious=false;
 const p=createProvider(cfg,async(_url,init)=>{calls++;const wire=JSON.parse(JSON.parse(String(init?.body)).messages[1].content);assert.deepEqual(wire,{...input,glossary:{},styleRules:[]});assert.doesNotMatch(JSON.stringify(wire),secret);return envelope({changes:[{slotId:malicious?'a1':'s1',expectedOldText:'neutral',replacement:'clear'}],summary:'neutral change',uncertain:false});});
 assert.deepEqual((await p.revise(revisionModelInput(input),sig())).changes,[{slotId:'s1',expectedOldText:'neutral',replacement:'clear'}]);
 malicious=true;await assert.rejects(p.revise(revisionModelInput(input),sig()));assert.equal(calls,2);
});

test('fresh flat and structured replies reject invented TeX but permit ordinary currency and punctuation',async()=>{
 const input:TranslationInput={text:'A neutral result [[LOCK_a1]] remains.',blockId:'neutral',lockKinds:['command']};
 let answer='中性结果 [[LOCK_a1]] 保留。',calls=0;
 const p=createProvider(cfg,async()=>{calls++;return envelope({translation:answer});});
 assert.equal(await p.translate(input,sig(),{protocol:'single'}),answer);
 for(const bad of ['中性 [[LOCK_a1]] \\input{hidden} 结果。','中性 [[LOCK_a1]] $x+y$ 结果。','中性 [[LOCK_a1]] $$x$$ 结果。']){
  answer=bad;await assert.rejects(p.translate(input,sig(),{protocol:'single'}));
 }
 answer='中性结果 [[LOCK_a1]] （保留）。';assert.equal(await p.translate(input,sig(),{protocol:'single'}),answer);assert.equal(calls,5);
 const currency={text:'The cost is $5 or $9.',blockId:'currency'};answer='费用为 $5 或 $9。';assert.equal(await p.translate(currency,sig(),{protocol:'single'}),answer);
 for(const protocol of ['compact','segments'] as const){
  const q=createProvider(cfg,async(_url,init)=>{const wire=JSON.parse(JSON.parse(String(init?.body)).messages[1].content);return envelope({segments:wire.gaps.map((g:any)=>({id:g.id,translation:'中性 $x$ 结果'}))});});
  await assert.rejects(q.translate(input,sig(),{protocol}));
 }
});

test('actual mapper sends only proven argument and surrounding prose; opaque key and unused optional arg stay local',async()=>{
 const source=String.raw`\documentclass{article}
\newcommand{\secretref}[1]{\ref{#1}}
\NewDocumentCommand{\optionalnote}{O{privateArgument} m}{\textbf{#2}}
\begin{document}
The example validates \secretref{privateReference} and \optionalnote[privateArgument]{ordinary phrase} with $x+987654$ and \verb|privateLiteral| safely.
\end{document}`;
 const b=parseSource(source,'file:///synthetic/islands.tex').find(v=>v.source.includes('The example validates'))!;
 assert.ok(b.editable,b.reason);assert.ok(b.slots.some(s=>s.text.includes('ordinary phrase')));const text=modelText(b);
 assert.doesNotMatch(text,secret);assert.doesNotMatch(text,/secretref|optionalnote|x\+/u);
 assert.ok(b.atoms.some(a=>a.text.includes('privateReference')&&a.kind==='command'));
 const input:TranslationInput={text,blockId:b.id,lockKinds:b.atoms.map(a=>a.kind)};let calls=0;
 const p=createProvider(cfg,async(_url,init)=>{calls++;const wire=JSON.parse(JSON.parse(String(init?.body)).messages[1].content);assert.doesNotMatch(JSON.stringify(wire),secret);assert.doesNotMatch(JSON.stringify(wire),/secretref|optionalnote|x\+/u);assert.match(wire.text,/ordinary phrase/);return envelope(wire.regions?{regions:wire.regions.map((r:any)=>[r.id,translate(r.text,false)])}:wire.gaps?{segments:wire.gaps.map((g:any)=>[g.id,translate(g.text,false)])}:{translation:translate(wire.text,false)});});
 const target=await p.translate(input,sig(),{protocol:'single'});assert.deepEqual(locks(target),locks(text));assert.equal(calls,1);
 const slot=b.slots.find(s=>s.text.includes('ordinary phrase'))!;
 assert.equal(validateRevision(source,b,[{slotId:slot.id,expectedOldText:'ordinary phrase',replacement:'clear phrase'}]).result,source.replace('ordinary phrase','clear phrase'));
 assert.throws(()=>validateRevision(source,b,[{slotId:b.atoms.find(a=>a.text.includes('privateReference'))!.id,expectedOldText:'privateReference',replacement:'other'}]));
 const originalUnrelated='A neutral unrelated paragraph remains.';
 const suffix='\n'+originalUnrelated+'\n\\end{document}';
 const baseline=parseSource('\\documentclass{article}\n\\begin{document}\n'+suffix,'file:///synthetic/base.tex').find(x=>x.source.trim()===originalUnrelated)!;
 const withMacros=parseSource(source.replace('\\end{document}',suffix),'file:///synthetic/islands.tex').find(x=>x.source.trim()===originalUnrelated)!;
 assert.ok(baseline&&withMacros);assert.equal(modelText(baseline),modelText(withMacros));assert.equal(cacheKey(cfg,{text:modelText(baseline),blockId:baseline.id},baseline.atoms.map(a=>a.kind)),cacheKey(cfg,{text:modelText(withMacros),blockId:withMacros.id},withMacros.atoms.map(a=>a.kind)));
 const zh=source.replace('The example validates','该示例用于验证').replace(' and ',' 与 ').replace('ordinary phrase','普通短语').replace(' with ',' 使用 ').replace(' and ',' 和 ').replace(' safely.',' 确认结果。');
 const bz=parseSource(zh,'file:///synthetic/reverse-islands.tex').find(v=>v.source.includes('该示例'))!;assert.ok(bz.editable);assert.match(modelText(bz),/普通短语/);assert.doesNotMatch(modelText(bz),secret);
 const ri:TranslationInput={text:modelText(bz),blockId:bz.id,lockKinds:bz.atoms.map(x=>x.kind),direction:'zh-to-en'};
 let reverseCalls=0;const rp=createProvider(cfg,async(_url,init)=>{reverseCalls++;const wire=JSON.parse(JSON.parse(String(init?.body)).messages[1].content);assert.equal(wire.direction,'zh-to-en');assert.doesNotMatch(JSON.stringify(wire),secret);return envelope(wire.regions?{regions:wire.regions.map((r:any)=>[r.id,translate(r.text,true)])}:wire.gaps?{segments:wire.gaps.map((g:any)=>[g.id,translate(g.text,true)])}:{translation:translate(wire.text,true)});});
 const rt=await rp.translate(ri,sig(),{protocol:'single'});assert.deepEqual(locks(rt),locks(ri.text));assert.equal(reverseCalls,1);assert.doesNotMatch(rt,/\p{Script=Han}/u);
});
