import test from 'node:test';
import assert from 'node:assert/strict';
import {parseSource,modelText,hashText} from '../src/core/sourcemap';
import {createProvider,type ProviderConfig,type TranslationDirection} from '../src/core/provider';
import {cacheKey} from '../src/core/cache';
import {LocalStore} from '../src/host/store';
import {bindDraft,bindCommitted} from '../src/host/draftIdentity';

const loader=require('node:module') as {_load:(name:string,...args:any[])=>any};
const original=loader._load;loader._load=function(name,...args){return name==='vscode'?{}:original.call(this,name,...args);};
let Controller:any;try{Controller=require('../src/host/controller').StudioController;}finally{loader._load=original;}
const uri='file:///synthetic/paired-metadata.tex';
const cfg:ProviderConfig={mode:'openai',baseUrl:'https://example.invalid/v1',model:'neutral',apiKey:'synthetic',timeoutMs:2000};
function host(text:string,direction:TranslationDirection,cache=new Map<string,string>()){
 const h=Object.create(Controller.prototype),s:any={uri,text,version:1,doc:{getText:()=>text,isClosed:false,version:1},blocks:[],diskConflict:false,diskPending:false,initializing:false,partialMode:false,direction,sourceEditPolicy:'sync',directionRequiresChoice:false,directionCacheOnly:false,directionTransition:false,manualRecoveryPending:false};
 const data={version:1,drafts:[],operations:[],committed:[],manualTranslationRecords:[],documentDirections:{},sourceEditPolicies:{},history:[],translations:[],annotations:[],researchRevisions:[],projectGlossaries:{}};
 h.store=Object.assign(Object.create(LocalStore.prototype),{data});h.current=()=>s;h.persist=async()=>{};h.sendSnapshot=()=>{};h.sendTranslationSnapshot=()=>{};h.files=new Map([[uri,s]]);h.providerGeneration=0;h.translationQueue=[];h.visibleBlocks=new Set();h.offline=()=>false;h.drain=()=>{};h.usage={recordCacheHit:async()=>{}};h.configProjection=()=>cfg;
 const payloads:any[]=[];const provider=createProvider(cfg,async(_url,init)=>{const body=JSON.parse(String(init?.body)),wire=JSON.parse(body.messages[1].content);payloads.push(wire);const tr=(v:string)=>v.split(/(\[\[LOCK_[A-Za-z0-9_-]+\]\])/gu).map(p=>/\[\[LOCK_/.test(p)||! /\p{L}/u.test(p)?p:direction==='zh-to-en'?' Clear neutral example. ':' 清晰示例。 ').join('');const answer=wire.regions?{regions:wire.regions.map((r:any)=>[r.id,tr(r.text)])}:wire.gaps?{segments:wire.gaps.map((g:any)=>[g.id,tr(g.text)])}:{translation:tr(wire.text)};return new Response(JSON.stringify({choices:[{message:{content:JSON.stringify(answer)},finish_reason:'stop'}]}));});
 h.memory={resolve:async({key,validate,refreshId}:any,generate:any)=>{if(!refreshId&&cache.has(key)&&validate(cache.get(key)))return {value:cache.get(key),cacheHit:true};const value=await generate();assert.ok(validate(value));cache.set(key,value);return {value,cacheHit:false};}};
 h.generateIncremental=(_q:any,_b:any,a:any,_cfg:any,input:any)=>provider.translate(input,a.controller.signal,{protocol:'single'});
 s.blocks=h.newBlocks(s,parseSource(text,uri));
 async function run(force=false){h.queueTranslations(s,force);for(const q of h.translationQueue.splice(0)){const b=h.eligibleTask(q);assert.ok(b);const a={controller:new AbortController(),generation:0,attempts:1};b.request=a.controller;b.status='translating';await h.runTranslation(q,b,a,cfg);assert.equal(b.status,'synced');}}
 return {h,s,data,payloads,run,cache};
}

test('standalone legitimate title and abstract keep normal translation and exact cache reuse',async()=>{
 for(const reverse of [false,true]){
  const source=reverse?String.raw`\documentclass{article}
\title{中性示例标题}
\begin{document}
\begin{abstract}本文介绍独立示例。\end{abstract}
\end{document}`:String.raw`\documentclass{article}
\title{Neutral example title}
\begin{document}
\begin{abstract}An independent neutral example is introduced.\end{abstract}
\end{document}`;
  const direction=reverse?'zh-to-en':'en-to-zh';const first=host(source,direction);const body=first.s.blocks.filter((b:any)=>b.source.editable);
  assert.equal(body.length,2);assert.equal(body[0].source.presentation?.role,'title');assert.equal(body[1].source.presentation?.role,'abstract');await first.run();assert.equal(first.payloads.length,2);
  const again=host(source,direction,first.cache);await again.run();assert.equal(again.payloads.length,0);
  assert.deepEqual(again.s.blocks.filter((b:any)=>b.source.editable).map((b:any)=>again.h.translationKey(cfg,b)),body.map((b:any)=>first.h.translationKey(cfg,b)));
 }
});

test('proven paired frontmatter uses supplied source text only, never queues ordinary or forced translation',async()=>{
 const paired=String.raw`\documentclass{article}
\begin{document}
\title{保留双语标题}
\entitle{PrivateTitleSentinel}
\author{张三}{PrivateAuthorSentinel}{}
\address{保留单位}
\enaddress{PrivateAffiliationSentinel}
\begin{abstract}保留摘要原文。\end{abstract}
\begin{enabstract}PrivateAbstractSentinel.\end{enabstract}
\keywords{保留关键词}
\enkeywords{PrivateKeywordSentinel}
\maketitle
\section{Introduction}
A neutral ordinary example remains valid.

\unverifiednote{Visible body material}
\end{document}`;
 const baseline=String.raw`\documentclass{article}
\begin{document}
\section{Introduction}
A neutral ordinary example remains valid.

\unverifiednote{Visible body material}
\end{document}`;
 for(const direction of ['en-to-zh','zh-to-en'] as const){
  const a=host(paired,direction),all=a.s.blocks,meta=all.filter((b:any)=>b.source.presentation?.metadata?.paired);
  assert.equal(new Set(meta.map((b:any)=>b.source.presentation.metadata.family)).size,5);assert.ok(meta.every((b:any)=>!b.source.editable));
  assert.equal(meta.filter((b:any)=>!b.source.presentation.metadata.continuation).length,5);
  const masks=meta.map((b:any)=>b.source.rawHash);assert.ok(masks.every((hash:string)=>hash.length===64));
  const ordinary=all.find((b:any)=>b.source.source.includes('A neutral ordinary example'))!;
  const other=host(baseline,direction).s.blocks.find((b:any)=>b.source.source.includes('A neutral ordinary example'))!;
  assert.equal(modelText(ordinary.source),modelText(other.source));assert.equal(a.h.translationKey(cfg,ordinary),cacheKey(cfg,{text:modelText(other.source),blockId:other.id,direction},other.source.atoms.map((x:any)=>x.kind)));
  const unknown=all.find((b:any)=>b.source.source.includes('Visible body material'));assert.ok(unknown&&!unknown.source.presentation?.hidden);
  for(const b of meta){const q={direction,state:a.s,blockId:b.id,hash:b.source.rawHash,priority:4,refreshId:'explicit'};assert.equal(a.h.eligibleTask(q),undefined);assert.equal(a.h.liveTranslation(q,{controller:new AbortController()}),undefined);}
  await a.run();assert.ok(a.payloads.length>0);assert.doesNotMatch(JSON.stringify(a.payloads),/Private(?:Title|Author|Affiliation|Abstract|Keyword)Sentinel|保留双语标题|保留摘要原文|保留单位|保留关键词/u);
  const count=a.payloads.length;await a.run(true);assert.equal(a.payloads.length,2*count);assert.doesNotMatch(JSON.stringify(a.payloads),/Private(?:Title|Author|Affiliation|Abstract|Keyword)Sentinel/u);
  const reopened=host(paired,direction,a.cache);await reopened.run();assert.equal(reopened.payloads.length,0);
 }
});

test('old authored translation and bound draft for now-paired metadata remain untouched, never dispatched',async()=>{
 const text=String.raw`\documentclass{article}
\begin{document}
\title{中性标题}
\entitle{Neutral title}
\begin{abstract}中性摘要。\end{abstract}
\begin{enabstract}Neutral abstract.\end{enabstract}
\end{document}`;
 const oldText=text.replace('\\entitle{Neutral title}',' '.repeat('\\entitle{Neutral title}'.length));
 const prior=parseSource(oldText,uri).find(b=>b.kind==='title'&&b.editable)!;assert.ok(prior);
 const {h,s,data,payloads,run}=host(text,'zh-to-en'),current=s.blocks.find((b:any)=>b.source.start===prior.start&&b.source.end===prior.end)!;assert.ok(current&&!current.source.editable);
 const oldDraft:any={uri,id:'old-zhtitle-draft',kind:prior.kind,source:prior.source,sourceStart:prior.start,sourceEnd:prior.end,baseHash:prior.rawHash,baseDocumentHash:hashText(text),direction:'zh-to-en',baseChinese:'Old authored title',text:'Old revised title',revision:1,savedAt:1,operationType:'revise'};bindDraft(oldDraft,prior);
 const oldCommitted:any={uri,hash:prior.rawHash,start:prior.start,end:prior.end,documentHash:hashText(text),direction:'zh-to-en',chinese:'Old authored title',at:1};bindCommitted(oldCommitted,prior);
 data.drafts.push(oldDraft as never);data.committed.push(oldCommitted as never);
 const before=JSON.stringify({drafts:data.drafts,committed:data.committed});s.blocks=h.newBlocks(s,parseSource(text,uri));h.restoreDrafts(s);
 assert.equal(JSON.stringify({drafts:data.drafts,committed:data.committed}),before);
 const retained=s.blocks.find((b:any)=>b.draft?.id===oldDraft.id);assert.ok(retained);assert.equal(retained.status,'conflict');assert.equal(retained.proposal,undefined);
 await run(true);assert.equal(payloads.length,0);assert.equal(JSON.stringify({drafts:data.drafts,committed:data.committed}),before);
});
