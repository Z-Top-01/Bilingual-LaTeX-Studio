import test from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
import {MacroCompatibilityController,type MacroDocContext} from '../src/host/macroCompatibilityController';
import {macroScopeHash,MacroRuleStore} from '../src/host/macroRuleStore';
import {MacroEditDraftStore} from '../src/host/macroEditDraftStore';
import {hashText,parseSource} from '../src/core/sourcemap';

const source=String.raw`\documentclass{article}
\newcommand{\twosymbols}[2]{\frac{\mathbf{#1}}{\mathbf{#2}}}
\newcommand{\wordstyle}[1]{\textbf{#1}}
\begin{document}
An example $\twosymbols{x}{a}$ and $\twosymbols{x}{a}$.

\wordstyle{Initial phrase} \opaque{x}{y}

Unrelated paragraph.
\end{document}`;
const sleep=(ms:number)=>new Promise<void>(r=>setTimeout(r,ms));
test('compatibility host only dispatches explicit requests and previews exact edits; stale drafts and project rules remain isolated',async()=>{
 const dir=await fs.mkdtemp(path.join(os.tmpdir(),'bls-macro-orchestration-'));
 let ctx:MacroDocContext={documentUri:'file:///synthetic/neutral.tex',documentHash:hashText(source),version:1,sessionEpoch:1,text:source,projectIdentity:'file:///synthetic/main.tex',providerEpoch:0};
 let translations=0,revisions=0,applies=0;
 const replace=(text:string)=>{ctx={...ctx,text,documentHash:hashText(text),version:ctx.version+1};};
 const callbacks={current:(uri?:string)=>!uri||uri===ctx.documentUri?ctx:undefined,notify:()=>{},translate:async(_ctx:MacroDocContext,text:string,_key:string,_signal:AbortSignal,validate:(v:string)=>boolean,isCurrent:()=>Promise<boolean>)=>{assert.equal(text,'Initial phrase');assert.ok(await isCurrent());translations++;assert.ok(validate('初始短语'));return '初始短语';},revise:async(_ctx:MacroDocContext,before:string,cn:string,after:string,_signal:AbortSignal,isCurrent:()=>Promise<boolean>)=>{assert.deepEqual([before,cn,after],['Initial phrase','初始短语','改进短语']);assert.ok(await isCurrent());revisions++;return 'Improved phrase';},apply:async(old:MacroDocContext,validate:(s:string)=>{start:number;end:number;text:string}|undefined)=>{if(old.documentHash!==ctx.documentHash)return false;const e=validate(ctx.text);if(!e)return false;applies++;replace(ctx.text.slice(0,e.start)+e.text+ctx.text.slice(e.end));return true;}};
 let host=new MacroCompatibilityController(dir,callbacks);
 const settled=async()=>{for(let i=0;i<100;i++){const s=host.snapshot(ctx);if(!(s as any).loading)return s as any;await sleep(10);}throw Error('Compatibility state not loaded');};
 const candidate=async(name:string)=>{const s=await settled();const c=s.candidates.find((q:any)=>q.name===name);assert.ok(c);return {s,c};};
 const message=(s:any,c:any,action:string,fields:any={})=>({type:'macroCompatibilityAction',action,documentUri:s.documentUri,documentHash:s.documentHash,sessionEpoch:s.sessionEpoch,revision:s.revision,candidateId:c.id,fingerprint:c.fingerprint,...fields});
 const previews=()=>parseSource(ctx.text,ctx.documentUri).flatMap(b=>host.previews(ctx,b));
 try{
  let {s,c}=await candidate('twosymbols');assert.equal(c.suggestedCategory,'math');assert.equal(c.rule,undefined);assert.match(host.project(ctx,String.raw`\twosymbols{x}{a}`,true),/\\frac/);assert.equal(previews().some(p=>p.name==='twosymbols'),false); // automatic display is not editing authority
  assert.ok((await host.handle(message(s,c,'confirm',{spec:{category:'math',requiredArgs:2,mathTemplate:c.suggestedMathTemplate}}))).ok);
  assert.match(host.project(ctx,String.raw`\twosymbols{x}{a}`,true),/\\frac/);
  ({s,c}=await candidate('twosymbols'));let pair=previews().filter(p=>p.name==='twosymbols');assert.equal(pair.length,2);assert.equal(pair[1].targets.length,2);
  const second=pair[1],target=second.targets[0];const proposed=await host.handle(message(s,c,'editPreview',{occurrenceId:second.id,targetId:target.id,mode:'raw',value:'y+2'}));assert.ok(proposed.ok);assert.equal(ctx.text,source);assert.equal(applies,0);
  pair=previews().filter(p=>p.name==='twosymbols');const proposal=pair[1].targets[0].proposal!;assert.ok(proposal);
  const ok=await host.handle(message(s,c,'applyEdit',{occurrenceId:second.id,targetId:target.id,proposalId:proposal.id}));assert.ok(ok.ok);assert.equal(applies,1);assert.equal(ctx.text,source.replace('and $\\twosymbols{x}{a}$','and $\\twosymbols{y+2}{a}$'));
  ({s,c}=await candidate('wordstyle'));assert.equal(c.suggestedCategory,'text-format');assert.ok((await host.handle(message(s,c,'confirm',{spec:{category:'text-format',requiredArgs:1,textArgs:[1]}}))).ok);
  assert.deepEqual([translations,revisions],[0,0]);({s,c}=await candidate('wordstyle'));let word=previews().find(p=>p.name==='wordstyle')!;assert.ok(word.canTranslate);
  assert.ok((await host.handle(message(s,c,'translatePreview',{occurrenceId:word.id}))).ok);assert.equal(translations,1);word=previews().find(p=>p.name==='wordstyle')!;assert.equal(word.translatedText,'初始短语');
  assert.ok((await host.handle(message(s,c,'editPreview',{occurrenceId:word.id,targetId:word.targets[0].id,mode:'chinese',value:'改进短语'}))).ok);assert.equal(revisions,1);assert.equal(translations,1);assert.equal(applies,1);
  word=previews().find(p=>p.name==='wordstyle')!;const pending=message(s,c,'applyEdit',{occurrenceId:word.id,targetId:word.targets[0].id,proposalId:word.targets[0].proposal!.id});replace(ctx.text.replace('Unrelated paragraph.','Externally changed.'));
  assert.equal((await host.handle(pending)).ok,false);assert.equal(applies,1);assert.match(ctx.text,/Initial phrase/);
  host.dispose();host=new MacroCompatibilityController(dir,callbacks);const reopened=await settled();assert.ok(reopened.retainedDrafts.some((d:any)=>d.value==='改进短语'));assert.ok(reopened.candidates.find((q:any)=>q.name==='wordstyle').rule.state==='active');
  ctx={...ctx,projectIdentity:'file:///other/root.tex',sessionEpoch:2};const other=await settled();assert.equal(other.candidates.find((q:any)=>q.name==='wordstyle').rule,undefined);assert.equal(other.retainedDrafts.length,0);
  assert.deepEqual([translations,revisions,applies],[1,1,1]);
 }finally{host.dispose();await fs.rm(dir,{recursive:true,force:true});}
});

test('another window changing a durable rule while a confirmed write waits prevents writeback and retains the proposal draft',async()=>{
 const dir=await fs.mkdtemp(path.join(os.tmpdir(),'bls-macro-race-'));
 const ctx:MacroDocContext={documentUri:'file:///synthetic/race.tex',documentHash:hashText(source),version:1,sessionEpoch:1,text:source,projectIdentity:'file:///synthetic/race-main.tex'};
 let wrote=false;const scope=macroScopeHash(ctx.projectIdentity);
 const otherRules=new MacroRuleStore(dir);const retainedDrafts=new MacroEditDraftStore(dir);
 const h=new MacroCompatibilityController(dir,{current:()=>ctx,notify:()=>{},translate:async()=>{throw Error('unexpected API');},revise:async()=>{throw Error('unexpected API');},apply:async(_ctx,validate,isCurrent)=>{
  const snap=await otherRules.load(scope);await otherRules.setEnabled(scope,snap.revision,'twosymbols',false);
  assert.equal(await isCurrent(),false);if(await isCurrent()&&validate(ctx.text))wrote=true;return false;
 }});
 try{
  let s:any;for(let i=0;i<100;i++){s=h.snapshot(ctx);if(!s.loading)break;await sleep(10);}let c=s.candidates.find((q:any)=>q.name==='twosymbols')!;
  const msg=(action:string,fields:any={})=>({type:'macroCompatibilityAction',action,documentUri:ctx.documentUri,documentHash:ctx.documentHash,sessionEpoch:ctx.sessionEpoch,revision:s.revision,candidateId:c.id,fingerprint:c.fingerprint,...fields});
  assert.ok((await h.handle(msg('confirm',{spec:{category:'math',requiredArgs:2,mathTemplate:c.suggestedMathTemplate}}))).ok);
  s=h.snapshot(ctx);c=s.candidates.find((q:any)=>q.name==='twosymbols');const block=parseSource(ctx.text,ctx.documentUri).find(b=>h.previews(ctx,b).length)!;
  const occurrence=h.previews(ctx,block)[0],target=occurrence.targets[0];
  assert.ok((await h.handle(msg('editPreview',{occurrenceId:occurrence.id,targetId:target.id,value:'z+3',mode:'raw'}))).ok);
  const proposal=h.previews(ctx,block)[0].targets[0].proposal!;assert.ok(proposal);
  assert.equal((await h.handle(msg('applyEdit',{occurrenceId:occurrence.id,targetId:target.id,proposalId:proposal.id}))).ok,false);assert.equal(wrote,false);assert.equal(ctx.text,source);
  const folders=await fs.readdir(path.join(retainedDrafts.directory,scope));assert.equal(folders.length,1);
  const snapshot=await retainedDrafts.load(scope,folders[0]);assert.ok(snapshot.drafts.some(d=>d.text==='z+3'));assert.equal((await otherRules.load(scope)).entries[0].enabled,false);
 }finally{h.dispose();await fs.rm(dir,{recursive:true,force:true});}
});
