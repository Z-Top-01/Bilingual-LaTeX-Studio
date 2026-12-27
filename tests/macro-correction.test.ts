import test from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
import {MacroCompatibilityController,type MacroCompatibilityHost,type MacroDocContext} from '../src/host/macroCompatibilityController';
import {parseSource,hashText} from '../src/core/sourcemap';

const phrase='Sample phrase',human='\u4eba\u5de5\u8bd1\u6587',cached='\u673a\u5668\u8bd1\u6587',zh='\u7814\u7a76\u793a\u4f8b';
const source=['\\documentclass{article}','\\newcommand{\\wordstyle}[1]{\\textbf{#1}}','\\begin{document}','\\wordstyle{'+phrase+'} \\opaque{x}{y}','','\\wordstyle{'+phrase+'} \\opaque{x}{y}','','\\wordstyle{'+zh+'} \\opaque{x}{y}','\\end{document}'].join('\n');
const delay=(ms=10)=>new Promise<void>(r=>setTimeout(r,ms));

test('explicit local argument correction overrides only one occurrence; persistent, direction-safe, stale copyable, exact undo restores, zero provider or source edits',async()=>{
 const dir=await fs.mkdtemp(path.join(os.tmpdir(),'bls-macro-correction-'));
 let ctx:MacroDocContext={documentUri:'file:///synthetic/correction.tex',documentHash:hashText(source),version:1,sessionEpoch:1,text:source,projectIdentity:'file:///synthetic/correction.tex'};
 let network=0,writes=0,lookups=0;
 const callbacks:MacroCompatibilityHost={current:()=>ctx,notify:()=>{},lookupTranslation:async(c,text,_key,validate)=>{lookups++;const v=c.direction==='zh-to-en'?'Research example':text===phrase?cached:undefined;return v&&validate(v)?v:undefined;},
  translate:async()=>{network++;throw Error('unexpected translation');},revise:async()=>{network++;throw Error('unexpected revision');},apply:async()=>{writes++;throw Error('unexpected source write');}};
 let host=new MacroCompatibilityController(dir,callbacks);
 const previews=()=>parseSource(ctx.text,ctx.documentUri).flatMap(b=>host.previews(ctx,b)).filter(p=>p.name==='wordstyle');
 const wait=async(predicate:()=>boolean)=>{for(let i=0;i<200;i++){host.snapshot(ctx);if(predicate())return;await delay();}throw Error('State did not settle');};
 const action=(action:string,extra:any={})=>{const s=host.snapshot(ctx),c=s.candidates.find(x=>x.name==='wordstyle')!;return host.handle({type:'macroCompatibilityAction',action,documentUri:ctx.documentUri,documentHash:ctx.documentHash,sessionEpoch:ctx.sessionEpoch,direction:ctx.direction,revision:s.revision,correctionRevision:s.correctionRevision,candidateId:c.id,fingerprint:c.fingerprint,...extra});};
 const correct=(view:ReturnType<typeof previews>[number],value:string)=>action('saveTranslationCorrection',{occurrenceId:view.id,targetId:view.targets[0].id,value});
 try{
  await wait(()=>!host.snapshot(ctx).loading);
  assert.ok((await action('confirm',{spec:{category:'text-format',requiredArgs:1,textArgs:[1]}})).ok);
  await wait(()=>previews().length===3&&previews()[0].targets[0].translatedValue===cached&&previews()[1].targets[0].translatedValue===cached);
  const original=previews()[0],second=previews()[1];assert.notEqual(original.id,second.id);
  assert.ok(!(await correct(original,'Only English')).ok);
  assert.ok((await correct(original,human)).ok);
  assert.equal(ctx.text,source);assert.equal(network,0);assert.equal(writes,0);
  assert.equal(previews()[0].targets[0].translatedValue,human);assert.equal(previews()[0].targets[0].translationOrigin,'author');
  assert.equal(previews()[1].targets[0].translatedValue,cached);assert.equal(previews()[1].targets[0].translationOrigin,'model');
  assert.ok(!(await action('saveTranslationCorrection',{occurrenceId:original.id,targetId:original.targets[0].id,value:cached,correctionRevision:0})).ok);assert.equal(previews()[0].targets[0].translatedValue,human);
  assert.equal(previews()[0].translatedText,human);assert.equal(previews()[1].translatedText,cached);
  assert.equal(await host.hasPendingDrafts(ctx),false);
  host.dispose();host=new MacroCompatibilityController(dir,callbacks);
  await wait(()=>previews().length===3&&previews()[0].targets[0].translatedValue===human&&previews()[1].targets[0].translatedValue===cached);
  // Any source change retains the old correction as copyable history, not a
  // fuzzy remap to either occurrence (even the unchanged repeated phrase).
  const next=source.replace(phrase,'Different phrase');ctx={...ctx,text:next,documentHash:hashText(next),version:ctx.version+1};
  await wait(()=>previews().length===3&&!host.snapshot(ctx).loading&&host.snapshot(ctx).retainedCorrections?.length===1);
  assert.equal(host.snapshot(ctx).retainedCorrections?.[0].value,human);
  assert.equal(previews()[0].targets[0].translatedValue,undefined);assert.notEqual(previews()[1].targets[0].translatedValue,human);
  assert.ok(!(await correct(original,human)).ok);
  ctx={...ctx,text:source,documentHash:hashText(source),version:ctx.version+1};await wait(()=>previews().length===3&&previews()[0].targets[0].translatedValue===human);
  assert.equal(host.snapshot(ctx).retainedCorrections?.length,0);
  // Same bytes reverse direction, independent author correction journal.
  ctx={...ctx,direction:'zh-to-en'};await wait(()=>previews().length===3&&previews()[2].targets[0].translatedValue==='Research example');
  assert.equal(previews()[0].targets[0].translatedValue,undefined);
  assert.ok((await correct(previews()[2],'Author example')).ok);assert.equal(previews()[2].targets[0].translatedValue,'Author example');
  assert.equal(previews()[2].targets[0].translationOrigin,'author');assert.ok(!(await correct(previews()[2],human)).ok);
  assert.ok((await action('discardTranslationCorrection',{occurrenceId:previews()[2].id,targetId:previews()[2].targets[0].id})).ok);
  assert.equal(previews()[2].targets[0].translatedValue,'Research example');assert.equal(previews()[2].targets[0].translationOrigin,'model');
  ctx={...ctx,direction:'en-to-zh'};await wait(()=>previews().length===3&&previews()[0].targets[0].translatedValue===human);
  assert.equal(previews()[2].targets[0].translatedValue,undefined);
  assert.equal(network,0);assert.equal(writes,0);assert.equal(ctx.text,source);assert.ok(lookups>0);
 }finally{host.dispose();await fs.rm(dir,{recursive:true,force:true});}
});
