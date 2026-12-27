import test from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
import {createHash} from 'node:crypto';
import {MacroCompatibilityController,type MacroDocContext,type MacroCompatibilityHost} from '../src/host/macroCompatibilityController';
import {macroPreviewCacheKey,isMacroTargetText,isMacroSourceText} from '../src/host/macroPreviewTranslation';
import {PersistentTranslationMemory} from '../src/host/translationMemory';
import {hashText,parseSource} from '../src/core/sourcemap';
import {macroScopeHash} from '../src/host/macroRuleStore';

const han='\u5e73\u6ed1\u793a\u4f8b',revisedHan='\u6e05\u6670\u793a\u4f8b',en='Gentle example',revisedEn='Clear example';
const zhTranslation='\u6e29\u548c\u793a\u4f8b';
const source=['\\documentclass{article}','\\newcommand{\\wordstyle}[1]{\\textbf{#1}}','\\begin{document}','\\wordstyle{'+en+'} \\opaque{x}{y}','','\\wordstyle{'+han+'} \\opaque{x}{y}','\\end{document}'].join('\n');
const digest=(...x:unknown[])=>createHash('sha256').update(JSON.stringify(x),'utf8').digest('hex');
const pause=(ms=10)=>new Promise<void>(r=>setTimeout(r,ms));

test('direction keeps exact legacy macro key, separates cache and language authority',()=>{
 const old=createHash('sha256').update('bls-macro-preview-v1\0'+JSON.stringify([en])).digest('hex');
 assert.equal(macroPreviewCacheKey(en),old);assert.equal(macroPreviewCacheKey(en,'en-to-zh'),old);
 assert.notEqual(macroPreviewCacheKey(en,'zh-to-en'),old);
 assert.ok(isMacroSourceText(en,'en-to-zh'));assert.ok(!isMacroSourceText(han,'en-to-zh'));
 assert.ok(isMacroSourceText(han,'zh-to-en'));assert.ok(!isMacroSourceText(en,'zh-to-en'));
 assert.ok(isMacroTargetText(zhTranslation,'en-to-zh'));assert.ok(!isMacroTargetText(en,'en-to-zh'));
 assert.ok(isMacroTargetText(en,'zh-to-en'));assert.ok(!isMacroTargetText(han,'zh-to-en'));
 assert.ok(!isMacroTargetText('English \u041f\u0440\u0438\u043c\u0435\u0440','zh-to-en'));
});

test('same source direction switch, exact reverse preview/revision, retained separate draft and late response rejection',async()=>{
 const dir=await fs.mkdtemp(path.join(os.tmpdir(),'bls-macro-direction-'));
 let ctx:MacroDocContext={documentUri:'file:///synthetic/direction.tex',documentHash:hashText(source),version:1,sessionEpoch:1,text:source,projectIdentity:'file:///synthetic/direction.tex',providerEpoch:0};
 const memory=new PersistentTranslationMemory(dir),calls:{phase:string;direction:string;text:string}[]=[];
 const identity=(key:string,text:string)=>hashText(JSON.stringify(['macro-compatibility-preview-v1','openai',key,text]));
 let block=false,started=false,release:()=>void=()=>{};
 const callbacks:MacroCompatibilityHost={current:()=>ctx,notify:()=>{},lookupTranslation:async(_ctx,text,key,validate)=>(await memory.get(identity(key,text),validate))?.value,
  translate:async(c,text,key,signal,validate,isCurrent)=>memory.resolve({key:identity(key,text),signal,validate},async()=>{
   calls.push({phase:'translate',direction:c.direction??'en-to-zh',text});assert.ok(await isCurrent());
   if(block){started=true;await new Promise<void>(r=>release=r);}
   return c.direction==='zh-to-en'?'Smooth example':zhTranslation;
  }).then(x=>x.value),
  revise:async(c,beforeSource,beforeTarget,afterTarget,_signal,isCurrent)=>{assert.ok(await isCurrent());calls.push({phase:'revise',direction:c.direction??'en-to-zh',text:afterTarget});assert.equal(c.direction,'zh-to-en');assert.equal(beforeSource,han);assert.equal(beforeTarget,'Smooth example');assert.equal(afterTarget,revisedEn);return revisedHan;},
  apply:async(c,validate,isCurrent)=>{if(!await isCurrent()||ctx.text!==c.text)return false;const p=validate(ctx.text);if(!p)return false;const text=ctx.text.slice(0,p.start)+p.text+ctx.text.slice(p.end);ctx={...ctx,text,documentHash:hashText(text),version:ctx.version+1};return true;}};
 let host=new MacroCompatibilityController(dir,callbacks);
 const preview=()=>parseSource(ctx.text,ctx.documentUri).flatMap(b=>host.previews(ctx,b)).filter(p=>p.name==='wordstyle');
 const find=(v:string)=>preview().find(x=>x.targets[0]?.value===v)!;
 const wait=async(predicate:()=>boolean)=>{for(let i=0;i<200;i++){host.snapshot(ctx);if(predicate())return;await pause();}throw Error('State did not settle');};
 const command=(action:string,extra:any={})=>{const s=host.snapshot(ctx),c=s.candidates.find(x=>x.name==='wordstyle')!;return host.handle({type:'macroCompatibilityAction',action,documentUri:ctx.documentUri,documentHash:ctx.documentHash,sessionEpoch:ctx.sessionEpoch,direction:ctx.direction,revision:s.revision,candidateId:c.id,fingerprint:c.fingerprint,...extra});};
 try{
  await wait(()=>!host.snapshot(ctx).loading);
  assert.equal(host.snapshot(ctx).direction,'en-to-zh');
  assert.ok((await command('confirm',{spec:{category:'text-format',requiredArgs:1,textArgs:[1]}})).ok);
  await wait(()=>preview().length===2);
  assert.equal(calls.length,0);assert.equal(await host.hasPendingDrafts(ctx),false);
  assert.ok(find(en).canTranslate);assert.ok(!find(han).canTranslate);
  assert.ok(!(await command('translatePreview',{occurrenceId:find(han).id})).ok);assert.equal(calls.length,0);
  const forwardId=find(en).id,forwardTarget=find(en).targets[0].id;
  assert.ok((await command('translatePreview',{occurrenceId:forwardId})).ok);
  await wait(()=>find(en).targets[0].translatedValue===zhTranslation);
  assert.equal(calls.length,1);assert.ok(!find(han).targets[0].translatedValue);
  // Direction-independent rule is retained; exact same document bytes but the
  // reverse namespace must not hydrate the forward cache or accept old actions.
  ctx={...ctx,direction:'zh-to-en'};await wait(()=>preview().length===2&&!host.snapshot(ctx).loading);
  assert.equal(host.snapshot(ctx).direction,'zh-to-en');assert.notEqual(find(en).id,forwardId);
  assert.ok(!find(en).canTranslate);assert.ok(find(han).canTranslate);assert.ok(!find(en).targets[0].translatedValue);
  assert.ok(!(await command('translatePreview',{direction:undefined,occurrenceId:forwardId})).ok);assert.equal(calls.length,1);
  assert.ok((await command('translatePreview',{occurrenceId:find(han).id})).ok);
  await wait(()=>find(han).targets[0].translatedValue==='Smooth example');assert.equal(calls.length,2);
  // Reverse Chinese-source, English-target edit. Draft exists before confirmation.
  const b=find(han),target=b.targets[0];
  assert.ok((await command('editPreview',{occurrenceId:b.id,targetId:target.id,mode:'chinese',value:revisedEn})).ok);
  assert.equal(ctx.text,source);assert.equal(calls.length,3);assert.equal(await host.hasPendingDrafts(ctx),true);
  const proposal=find(han).targets[0].proposal!;assert.ok(proposal);assert.equal(proposal.after,revisedHan);
  const scope=macroScopeHash(ctx.projectIdentity),legacyJournal=digest('macro-document-v1',ctx.documentUri),reverseJournal=digest('macro-document-v2',ctx.documentUri,'zh-to-en');
  assert.equal((await host.drafts.load(scope,legacyJournal)).drafts.length,0);
  assert.equal((await host.drafts.load(scope,reverseJournal)).drafts[0].text,revisedEn);
  // Forced external direction change retains the old draft, cannot present or apply it.
  ctx={...ctx,direction:'en-to-zh'};await wait(()=>preview().length===2&&find(en).targets[0].translatedValue===zhTranslation);
  assert.equal(calls.length,3);assert.equal(find(en).targets[0].id,forwardTarget);assert.equal(await host.hasPendingDrafts(ctx),false);
  assert.ok(!(await command('applyEdit',{direction:'zh-to-en',occurrenceId:b.id,targetId:target.id,proposalId:proposal.id})).ok);assert.equal(ctx.text,source);
  ctx={...ctx,direction:'zh-to-en'};await wait(()=>preview().length===2&&find(han).targets[0].draft?.value===revisedEn&&find(han).targets[0].translatedValue==='Smooth example');
  assert.equal(await host.hasPendingDrafts(ctx),true);assert.equal(find(han).targets[0].proposal,undefined);
  assert.ok((await command('editPreview',{occurrenceId:find(han).id,targetId:find(han).targets[0].id,mode:'chinese',value:revisedEn})).ok);
  const ready=find(han),p=ready.targets[0].proposal!;
  assert.ok((await command('applyEdit',{occurrenceId:ready.id,targetId:ready.targets[0].id,proposalId:p.id})).ok);
  assert.equal(ctx.text,source.replace(han,revisedHan));assert.equal((await host.drafts.load(scope,reverseJournal)).drafts.length,0);
  // Return to original bytes; reverse persisted cache restores, no API.
  ctx={...ctx,text:source,documentHash:hashText(source),version:ctx.version+1};await wait(()=>preview().length===2&&find(han).targets[0].translatedValue==='Smooth example');
  assert.equal(await host.hasPendingDrafts(ctx),false);
  // New uncached literal. Late reverse response after direction switch must not be exposed or applied.
  const lateHan='\u65b0\u7684\u5b9e\u4f8b',lateText=source.replace(han,lateHan);
  ctx={...ctx,text:lateText,documentHash:hashText(lateText),version:ctx.version+1};await wait(()=>preview().length===2);
  block=true;const late=command('translatePreview',{occurrenceId:find(lateHan).id});await wait(()=>started);assert.equal(await host.hasPendingDrafts(ctx),true);
  ctx={...ctx,direction:'en-to-zh'};host.snapshot(ctx);release();assert.ok(!(await late).ok);await wait(()=>preview().length===2&&find(en).targets[0].translatedValue===zhTranslation);
  assert.ok(!find(lateHan).targets[0].translatedValue);assert.equal(ctx.text,lateText);
  assert.equal((await host.drafts.load(scope,legacyJournal)).drafts.length,0);assert.equal((await host.drafts.load(scope,reverseJournal)).drafts.length,0);
 }finally{release();host.dispose();await fs.rm(dir,{recursive:true,force:true});}
});
