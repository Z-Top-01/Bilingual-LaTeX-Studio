import test from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
import {MacroCompatibilityController,type MacroDocContext,type MacroCompatibilityHost} from '../src/host/macroCompatibilityController';
import {macroPreviewCacheKey} from '../src/host/macroPreviewTranslation';
import {PersistentTranslationMemory} from '../src/host/translationMemory';
import {hashText,parseSource} from '../src/core/sourcemap';

const source=String.raw`\documentclass{article}
\newcommand{\wordstyle}[1]{\textbf{#1}}
\begin{document}
\wordstyle{Initial phrase} \opaque{x}{y}

\wordstyle{Initial phrase} \opaque{x}{y}
\end{document}`;
const pause=(ms=10)=>new Promise<void>(r=>setTimeout(r,ms));
test('exact macro target translations restore after undo, redo, restart without invoking provider',async()=>{
 const dir=await fs.mkdtemp(path.join(os.tmpdir(),'bls-macro-cache-'));
 let ctx:MacroDocContext={documentUri:'file:///synthetic/cache.tex',documentHash:hashText(source),version:1,sessionEpoch:1,text:source,projectIdentity:'file:///synthetic/cache-main.tex',providerEpoch:0};
 const memory=new PersistentTranslationMemory(dir);let paid=0,lookups=0;
 const identity=(key:string,text:string)=>hashText(JSON.stringify(['macro-compatibility-preview-v1','openai',key,text]));
 const callbacks:MacroCompatibilityHost={current:()=>ctx,notify:()=>{},lookupTranslation:async(_ctx,text,key,validate)=>{lookups++;return (await memory.get(identity(key,text),validate))?.value;},
  translate:async(_ctx,text,key,signal,validate,isCurrent)=>{assert.ok(await isCurrent());return (await memory.resolve({key:identity(key,text),signal,validate},async()=>{paid++;return text==='Initial phrase'?'初始词组':'改进词组';})).value;},
  revise:async()=>{throw Error('unexpected revision');},apply:async()=>false};
 let host=new MacroCompatibilityController(dir,callbacks);
 const replace=(text:string)=>{ctx={...ctx,text,documentHash:hashText(text),version:ctx.version+1};};
 const preview=()=>parseSource(ctx.text,ctx.documentUri).flatMap(b=>host.previews(ctx,b)).filter(p=>p.name==='wordstyle');
 const wait=async(predicate:()=>boolean)=>{for(let i=0;i<200;i++){host.snapshot(ctx);if(predicate())return;await pause();}throw Error('State did not settle');};
 const command=(action:string,extra:any={})=>{const s=host.snapshot(ctx),c=s.candidates.find(x=>x.name==='wordstyle')!;return host.handle({type:'macroCompatibilityAction',action,documentUri:ctx.documentUri,documentHash:ctx.documentHash,sessionEpoch:ctx.sessionEpoch,revision:s.revision,candidateId:c.id,fingerprint:c.fingerprint,...extra});};
 try{
  await wait(()=>!host.snapshot(ctx).loading);
  assert.ok((await command('confirm',{spec:{category:'text-format',requiredArgs:1,textArgs:[1]}})).ok);
  await wait(()=>preview().length===2);
  assert.equal(paid,0);assert.equal(preview()[0].targets[0].translatedValue,undefined);
  assert.ok((await command('translatePreview',{occurrenceId:preview()[0].id})).ok);
  assert.equal(paid,1);assert.ok(preview().every(x=>x.targets[0].translatedValue==='初始词组'));
  // Source edit to a new phrase. The unchanged repeated argument is still
  // a cache hit; the new phrase is a miss until explicitly translated.
  const modified=source.replace('Initial phrase','Improved phrase');replace(modified);
  await wait(()=>preview().length===2&&preview()[1].targets[0].translatedValue==='初始词组');
  assert.equal(preview()[0].targets[0].translatedValue,undefined);assert.equal(paid,1);
  assert.ok((await command('translatePreview',{occurrenceId:preview()[0].id})).ok);assert.equal(paid,2);
  replace(source);await wait(()=>preview().length===2&&preview().every(x=>x.targets[0].translatedValue==='初始词组'));
  assert.equal(paid,2);
  replace(modified);await wait(()=>preview().length===2&&preview()[0].targets[0].translatedValue==='改进词组');assert.equal(paid,2);
  host.dispose();host=new MacroCompatibilityController(dir,callbacks);
  await wait(()=>preview().length===2&&preview()[0].targets[0].translatedValue==='改进词组');
  assert.equal(paid,2);assert.ok(lookups>=3);
  // Project with no confirmed rule must never expose text or hydrate.
  const before=lookups;ctx={...ctx,projectIdentity:'file:///synthetic/different.tex',sessionEpoch:2};await wait(()=>!host.snapshot(ctx).loading);assert.equal(preview().length,0);assert.equal(lookups,before);
  assert.ok((await command('confirm',{spec:{category:'text-format',requiredArgs:1,textArgs:[1]}})).ok);
  await wait(()=>preview().length===2&&preview()[0].targets[0].translatedValue==='改进词组');assert.equal(paid,2);
  // Changed macro definition invalidates the approved rule before cache lookup.
  const priorLookups=lookups;replace(ctx.text.replace('\\textbf{#1}','\\emph{#1}'));await wait(()=>!host.snapshot(ctx).loading);
  assert.equal(preview().length,0);assert.equal(lookups,priorLookups);
  // Plain English/proper-name values are permitted by the existing preview
  // protocol, but are not represented as verified Chinese for edit prefill.
  const raw=source.replaceAll('Initial phrase','Sample Name');
  await memory.resolve({key:identity(macroPreviewCacheKey('Sample Name'),'Sample Name')},async()=> 'Sample Name');
  replace(raw);await wait(()=>preview().length===2&&preview()[0].translatedText==='Sample Name');
  assert.ok(preview().every(x=>x.targets[0].translatedValue===undefined));assert.equal(paid,2);
  // Even a stored value containing protected/malformed markup cannot surface
  // through the stricter read-only argument validation.
  await memory.resolve({key:identity(macroPreviewCacheKey('Corrupt phrase'),'Corrupt phrase')},async()=>String.raw`\unsafe{中文}`);
  replace(raw.replaceAll('Sample Name','Corrupt phrase'));await wait(()=>preview().length===2);
  await pause(50);assert.ok(preview().every(x=>x.translatedText===undefined&&x.targets[0].translatedValue===undefined));assert.equal(paid,2);
 }finally{host.dispose();await fs.rm(dir,{recursive:true,force:true});}
});
