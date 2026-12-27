import test from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
import {MacroCompatibilityController,type MacroDocContext,type MacroCompatibilityHost} from '../src/host/macroCompatibilityController';
import {hashText,parseSource} from '../src/core/sourcemap';
import type {SmartMacroDecision} from '../src/core/smartMacro';
const delay=(ms=15)=>new Promise(r=>setTimeout(r,ms));
const source=String.raw`\documentclass{article}
\newcommand{\alias}[1]{\textbf{\textit{#1}}}
\newcommand{\hiddenalias}[1]{\textit{\textbf{#1}}}
\newcommand{\visualalias}[1]{\underline{\textbf{#1}}}
\hypersetup{pdftitle={\hiddenalias{Private preamble}}}
\begin{document}
A \alias{neutral phrase} here.
\begin{figure}
\caption{\visualalias{Neutral caption}}
\end{figure}
\end{document}`;
test('smart explicit opt-in, isolated durable claim across concurrent contexts/reopen, verified display only',async()=>{
 const dir=await fs.mkdtemp(path.join(os.tmpdir(),'bls-smart-'));
 let ctx:MacroDocContext={documentUri:'file:///synthetic/smart.tex',documentHash:hashText(source),version:1,sessionEpoch:1,text:source,projectIdentity:'synthetic-project',previewOnly:true};
 let calls=0,unexpected=0;
 const hostApi:MacroCompatibilityHost={current:()=>ctx,notify:()=>{},translate:async()=>{unexpected++;throw Error('unexpected');},revise:async()=>{unexpected++;throw Error('unexpected');},apply:async()=>{unexpected++;return false;},classify:async(_ctx,items,_signal,current)=>{
  assert.ok(await current());calls++;assert.equal(items.length,1);assert.ok(!JSON.stringify(items).includes('neutral phrase'));assert.ok(!JSON.stringify(items).includes('alias'));await delay(25);
  return items.map(i=>({id:i.id,category:'text-format',confidence:'high',arguments:[{index:1,role:'text',format:'bold'}]} as SmartMacroDecision));
 }};
 let a=new MacroCompatibilityController(dir,hostApi),b=new MacroCompatibilityController(dir,hostApi);
 const wait=async(fn:()=>boolean)=>{for(let i=0;i<200;i++){if(fn())return;await delay();}throw Error('No settled state');};
 try{
  await wait(()=>!a.snapshot(ctx).loading);assert.equal(calls,0);
  ctx={...ctx,smartEnabled:true,smartEpoch:'consented'};
  a.snapshot(ctx);b.snapshot(ctx);
  await wait(()=>a.snapshot(ctx).smart.accepted===1||b.snapshot(ctx).smart.accepted===1);
  assert.equal(calls,1);assert.equal(unexpected,0);
  const accepted=a.snapshot(ctx).smart.accepted===1?a:b;
  const block=parseSource(source,ctx.documentUri).find(b=>b.source.includes('neutral phrase')&&b.kind==='paragraph')!;
  const p=accepted.inlineProjections(ctx,block).find(p=>p.name==='alias')!;
  assert.equal(p.mode,'automatic');assert.equal(p.sourceSegments[0].text,'neutral phrase');assert.equal(p.sourceSegments[0].format,'bold');assert.equal(accepted.previews(ctx,block).length,0);
  a.dispose();b.dispose();ctx={...ctx,providerEpoch:2};a=new MacroCompatibilityController(dir,hostApi);b=new MacroCompatibilityController(dir,hostApi);
  await wait(()=>a.snapshot(ctx).smart.accepted===1);assert.equal(calls,1);
  assert.ok(await a.smartAction(ctx,'undo'));assert.equal(a.snapshot(ctx).smart.accepted,0);assert.equal(calls,1);
  assert.ok(await a.smartAction(ctx,'retry'));assert.equal(calls,1);
 }finally{a.dispose();b.dispose();await delay(50);await fs.rm(dir,{recursive:true,force:true});}
});
test('stale generation cannot publish a delayed response; consumed claim never retries; malformed decisions fail closed',async()=>{
 for(const malformed of [false,true]){
  const dir=await fs.mkdtemp(path.join(os.tmpdir(),'bls-smart-invalid-'));
  let ctx:MacroDocContext={documentUri:'file:///synthetic/smart.tex',documentHash:hashText(source),version:1,sessionEpoch:1,text:source,projectIdentity:'synthetic-project',smartEnabled:true,smartEpoch:'one'};
  let calls=0;let release!:()=>void;const gate=new Promise<void>(r=>{release=r;});
  const api:MacroCompatibilityHost={current:()=>ctx,notify:()=>{},translate:async()=>{throw Error('unexpected');},revise:async()=>{throw Error('unexpected');},apply:async()=>false,classify:async(_ctx,items,_signal,current)=>{
   assert.ok(await current());calls++;await gate;
   return items.map(i=>({id:i.id,category:'text-format',confidence:'high',arguments:[{index:1,role:'text',format:malformed?'invalid':'bold'}]} as SmartMacroDecision));
  }};
  let host=new MacroCompatibilityController(dir,api);
  const wait=async(fn:()=>boolean)=>{for(let i=0;i<200;i++){if(fn())return;await delay();}throw Error('No settled state');};
  try{
   await wait(()=>{host.snapshot(ctx);return calls===1;});
   if(!malformed){ctx={...ctx,smartEpoch:'rotated',providerEpoch:9};host.snapshot(ctx);}
   release();
   await wait(()=>host.snapshot(ctx).smart.unknown===1&&host.snapshot(ctx).smart.phase!=='running');
   assert.equal(host.snapshot(ctx).smart.accepted,0);assert.equal(calls,1);
   host.dispose();host=new MacroCompatibilityController(dir,api);
   await wait(()=>host.snapshot(ctx).smart.unknown===1&&host.snapshot(ctx).smart.phase!=='running');
   assert.ok(await host.smartAction(ctx,'retry'));assert.equal(calls,1);assert.equal(host.snapshot(ctx).smart.accepted,0);
  }finally{release();host.dispose();await delay(50);await fs.rm(dir,{recursive:true,force:true});}
 }
});
test('more than 12 applicable signatures progress in sequential bounded batches, no impossible outcomes charged',async()=>{
 const dir=await fs.mkdtemp(path.join(os.tmpdir(),'bls-smart-batches-'));
 const names='abcdefghijklm'.split('').map(x=>'alias'+x);
 const t=['\\documentclass{article}',...names.map(n=>'\\newcommand{\\'+n+'}[1]{\\textbf{\\textit{#1}}}'),'\\newcommand{\\unusable}[1]{literal #1}', '\\begin{document}',...names.map(n=>'A \\'+n+'{neutral phrase}.\n'),'A \\unusable{neutral}.','\\end{document}'].join('\n');
 const ctx:MacroDocContext={documentUri:'file:///synthetic/batches.tex',documentHash:hashText(t),version:1,sessionEpoch:1,text:t,projectIdentity:'synthetic-project',smartEnabled:true,smartEpoch:'one'};
 const batches:number[]=[];
 const api:MacroCompatibilityHost={current:()=>ctx,notify:()=>{},translate:async()=>{throw Error('unexpected');},revise:async()=>{throw Error('unexpected');},apply:async()=>false,classify:async(_ctx,items,_signal,current)=>{
  assert.ok(await current());batches.push(items.length);
  return items.map(i=>({id:i.id,category:'text-format',confidence:'high',arguments:[{index:1,role:'text',format:'bold'}]} as SmartMacroDecision));
 }};
 const host=new MacroCompatibilityController(dir,api);
 try{
  for(let i=0;i<300;i++){if(host.snapshot(ctx).smart.accepted===13)break;await delay();}
  assert.equal(host.snapshot(ctx).smart.accepted,13);assert.deepEqual(batches,[12,1]);assert.equal(host.snapshot(ctx).smart.pending,0);
 }finally{host.dispose();await delay(50);await fs.rm(dir,{recursive:true,force:true});}
});
