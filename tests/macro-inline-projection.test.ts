import test from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
import {MacroCompatibilityController,type MacroDocContext,type MacroCompatibilityHost} from '../src/host/macroCompatibilityController';
import {hashText,modelText,parseSource} from '../src/core/sourcemap';
import {stripLatexComments} from '../src/core/comment';

const preamble=['\\documentclass{article}','\\newcommand{\\sysname}{Sample name}','\\newcommand{\\termx}[1]{\\textbf{#1}}','\\newcommand{\\mixed}[2]{\\textit{#1} ($#2$)}','\\newcommand{\\vx}[1]{\\mathbf{#1}}','\\newcommand{\\normx}[1]{\\left|#1\\right|}','\\begin{document}'];
const source=[...preamble,'A \\sysname{} uses \\termx{smooth sample} in a sentence.','','% invisible note','A \\sysname{} with \\mixed{generic example}{x+y}, unknown \\opaque{not known}, and $\\vx{x}$.','\\end{document}'].join('\n');
const pause=(ms=10)=>new Promise<void>(r=>setTimeout(r,ms));
test('automatic exact inline projections before choice and bounded recommended confirmation; canonical target gaps survive without model calls',async()=>{
 const dir=await fs.mkdtemp(path.join(os.tmpdir(),'bls-inline-macro-'));
 let ctx:MacroDocContext={documentUri:'file:///synthetic/inline.tex',documentHash:hashText(source),version:1,sessionEpoch:1,text:source,projectIdentity:'file:///synthetic/inline.tex',previewOnly:true};
 let lookups=0,network=0,writes=0;
 const callbacks:MacroCompatibilityHost={current:()=>ctx,notify:()=>{},lookupTranslation:async()=>{lookups++;return undefined;},translate:async()=>{network++;throw Error('unexpected provider');},revise:async()=>{network++;throw Error('unexpected provider');},apply:async()=>{writes++;return false;}};
 const host=new MacroCompatibilityController(dir,callbacks);
 const blocks=()=>parseSource(ctx.text,ctx.documentUri).filter(b=>b.kind==='paragraph');
 const snapshot=()=>host.snapshot(ctx);
 const wait=async(predicate:()=>boolean)=>{for(let i=0;i<200;i++){snapshot();if(predicate())return;await pause();}throw Error('No settled state');};
 const action=(action:string,extra:any={})=>{const p=snapshot();return host.handle({type:'macroCompatibilityAction',action,documentUri:ctx.documentUri,documentHash:ctx.documentHash,sessionEpoch:ctx.sessionEpoch,direction:ctx.direction,revision:p.revision,...extra});};
 try{
  await wait(()=>!snapshot().loading);
  assert.equal(snapshot().previewOnly,true);assert.equal(await host.hasPendingDrafts(ctx),false);
  const [editable,readonly]=blocks();assert.ok(editable.editable);assert.ok(!readonly.editable);
  const first=host.inlineProjections(ctx,editable),second=host.inlineProjections(ctx,readonly);
  const label=first.find(p=>p.name==='sysname')!,term=first.find(p=>p.name==='termx')!;
  assert.equal(label.source,'\\sysname{}');assert.equal(label.sourceSegments[0].text,'Sample name');assert.equal(label.atomIds.length,1);
  assert.equal(term.sourceSegments[0].text,'smooth sample');assert.equal(term.sourceSegments[0].format,'bold');
  assert.ok(term.mirrorParts.some(p=>p.kind==='gap'&&p.format==='bold'));assert.equal(term.lockIds.length,2);
  for(const p of [...first,...second]){const b=p.start>=readonly.start?readonly:editable;assert.equal(stripLatexComments(b.source).slice(p.sourceStart,p.sourceEnd),p.source);}
  const mix=second.find(p=>p.name==='mixed')!;assert.ok(mix.sourceSegments.some(p=>p.kind==='math'&&p.text==='x+y'));assert.ok(mix.sourceSegments.some(p=>p.kind==='text'&&p.text==='generic example'&&p.format==='italic'));
  assert.equal(second.find(p=>p.name==='opaque')?.mode,'unsupported');assert.ok(second.some(p=>p.source.startsWith('$')&&p.source.endsWith('$')&&p.sourceSegments[0].kind==='math'));
  assert.equal(snapshot().revision,0);assert.equal(lookups,0);assert.equal(network,0);assert.equal(writes,0);
  assert.ok(!(await action('confirmSafeBatch')).ok);assert.equal(snapshot().revision,0);
  ctx={...ctx,previewOnly:false,direction:'en-to-zh'};await wait(()=>!snapshot().loading);
  const recommendations=snapshot().recommendations;assert.ok(recommendations.some(r=>r.name==='sysname'));assert.ok(recommendations.some(r=>r.name==='termx'));assert.ok(!recommendations.some(r=>r.name==='opaque'));
  const chosen=recommendations.map(r=>r.candidateId);
  assert.ok(!(await action('confirmSafeBatch',{candidateIds:[...chosen,'forged']})).ok);assert.equal(snapshot().revision,0);
  assert.ok((await action('confirmSafeBatch',{candidateIds:chosen})).ok);assert.equal(snapshot().revision,chosen.length);
  // Exact lock adjacency supplies ordinary translated argument without a second model call.
  const masked=modelText(editable).replace('smooth sample','\u5e73\u6ed1\u793a\u4f8b');
  const after=host.inlineProjections(ctx,editable,masked),confirmed=after.find(p=>p.name==='termx')!;assert.equal(confirmed.mode,'confirmed');
  const translated=host.previews(ctx,editable).find(p=>p.name==='termx')!;assert.equal(translated.targets[0].translatedValue,'\u5e73\u6ed1\u793a\u4f8b');
  assert.ok(!host.inlineProjections(ctx,editable,masked.replace(confirmed.lockIds[0],'forged')).find(p=>p.name==='termx')?.mirrorParts.some(p=>p.kind==='gap')||host.previews(ctx,editable).find(p=>p.name==='termx')?.targets[0].translatedValue===undefined);
  assert.equal(ctx.text,source);assert.equal(network,0);assert.equal(writes,0);
  // Disable removes local translation permission, not independently proven static display.
  const c=snapshot().candidates.find(x=>x.name==='termx')!;assert.ok((await action('disable',{candidateId:c.id,fingerprint:c.fingerprint})).ok);
  assert.equal(host.inlineProjections(ctx,editable).find(p=>p.name==='termx')?.mode,'automatic');
  assert.equal(host.previews(ctx,editable).some(p=>p.name==='termx'),false);
 }finally{host.dispose();await fs.rm(dir,{recursive:true,force:true});}
});

test('legacy v1 wrong structure label remains readable but independently proven actual label renders inline',async()=>{
 const dir=await fs.mkdtemp(path.join(os.tmpdir(),'bls-inline-legacy-rule-'));
 const ctx:MacroDocContext={documentUri:'file:///synthetic/legacy.tex',documentHash:hashText(source),version:1,sessionEpoch:1,text:source,projectIdentity:'file:///synthetic/legacy.tex'};
 const callbacks:MacroCompatibilityHost={current:()=>ctx,notify:()=>{},translate:async()=>{throw Error('unexpected provider');},revise:async()=>{throw Error('unexpected provider');},apply:async()=>false};
 let host=new MacroCompatibilityController(dir,callbacks);
 const wait=async()=>{for(let i=0;i<100;i++){const s=host.snapshot(ctx);if(!s.loading)return s;await pause();}throw Error('No settled state');};
 try{const s=await wait(),c=s.candidates.find(x=>x.name==='sysname')!;
  assert.ok((await host.handle({type:'macroCompatibilityAction',action:'confirm',documentUri:ctx.documentUri,documentHash:ctx.documentHash,sessionEpoch:ctx.sessionEpoch,revision:s.revision,candidateId:c.id,fingerprint:c.fingerprint,spec:{category:'structure',requiredArgs:0,label:'\u672c\u5730\u540d\u79f0'}})).ok);
  host.dispose();host=new MacroCompatibilityController(dir,callbacks);const reopened=await wait();assert.equal(reopened.candidates.find(x=>x.name==='sysname')?.rule?.category,'structure');
  const b=parseSource(source,ctx.documentUri).find(b=>b.kind==='paragraph')!,p=host.inlineProjections(ctx,b).find(p=>p.name==='sysname')!;
  assert.equal(p.source,'\\sysname{}');assert.equal(p.sourceSegments[0].text,'Sample name');assert.equal(p.targetSegments[0].text,'\u672c\u5730\u540d\u79f0');assert.equal(p.mode,'confirmed');assert.equal(host.previews(ctx,b).find(p=>p.name==='sysname')?.targets.length,0);
 }finally{host.dispose();await fs.rm(dir,{recursive:true,force:true});}
});

import {ProviderError} from '../src/core/provider';
test('explicit revision reuses exact canonical gap, corrupted/missing gap does not request baseline; mock missing phrase localized without fake target',async()=>{
 const dir=await fs.mkdtemp(path.join(os.tmpdir(),'bls-inline-gap-authority-'));
 const ctx:MacroDocContext={documentUri:'file:///synthetic/gap.tex',documentHash:hashText(source),version:1,sessionEpoch:1,text:source,projectIdentity:'file:///synthetic/gap.tex'};
 let translations=0,revisions=0,writes=0;
 const expected='\u5e73\u6ed1\u793a\u4f8b',edited='\u6e05\u6670\u793a\u4f8b';
 let liveTarget:string|undefined;
 const callbacks:MacroCompatibilityHost={current:()=>ctx,notify:()=>{},canonicalTarget:()=>liveTarget,translate:async()=>{translations++;throw new ProviderError('SCHEMA','Offline Mock has no verified example for this phrase. No translation was generated.');},revise:async(_ctx,before,anchor,after)=>{revisions++;assert.deepEqual([before,anchor,after],['smooth sample',expected,edited]);return 'clear sample';},apply:async()=>{writes++;return false;}};
 let host=new MacroCompatibilityController(dir,callbacks);
 const block=parseSource(source,ctx.documentUri).find(b=>b.kind==='paragraph')!;
 const wait=async()=>{for(let i=0;i<100;i++){const s=host.snapshot(ctx);if(!s.loading)return s;await pause();}throw Error('No settled state');};
 try{let s=await wait(),c=s.candidates.find(q=>q.name==='termx')!;
  const action=(action:string,extra:any={})=>{const now=host.snapshot(ctx),candidate=now.candidates.find(q=>q.name==='termx')!;return host.handle({type:'macroCompatibilityAction',action,documentUri:ctx.documentUri,documentHash:ctx.documentHash,sessionEpoch:ctx.sessionEpoch,revision:now.revision,candidateId:candidate.id,fingerprint:candidate.fingerprint,...extra});};
  assert.ok((await action('confirmRecommended')).ok);
  liveTarget=modelText(block).replace('smooth sample',expected);
  // No prior inline projection: explicit action must independently resolve current gap.
  let p=host.previews(ctx,block).find(x=>x.name==='termx')!;
  assert.ok((await action('translatePreview',{occurrenceId:p.id})).ok);assert.equal(translations,0);
  p=host.previews(ctx,block).find(x=>x.name==='termx')!;
  assert.equal(p.targets[0].translatedValue,expected);
  assert.ok((await action('editPreview',{occurrenceId:p.id,targetId:p.targets[0].id,mode:'chinese',value:edited})).ok);
  assert.equal(revisions,1);assert.equal(translations,0);assert.equal(writes,0);
  p=host.previews(ctx,block).find(x=>x.name==='termx')!;assert.equal(p.targets[0].proposal?.after,'clear sample');
  assert.ok((await action('discardDraft',{occurrenceId:p.id,targetId:p.targets[0].id})).ok);
  // Missing/corrupted canonical target cannot authorize an automatic baseline.
  liveTarget=modelText(block).replace('[[LOCK_a1]]','[[LOCK_forged]]').replace('smooth sample',expected);
  host.inlineProjections(ctx,block,liveTarget);
  p=host.previews(ctx,block).find(x=>x.name==='termx')!;assert.equal(p.targets[0].translatedValue,undefined);
  assert.ok(!(await action('editPreview',{occurrenceId:p.id,targetId:p.targets[0].id,mode:'chinese',value:edited})).ok);
  assert.equal(translations,0);assert.equal(revisions,1);assert.equal(writes,0);
  p=host.previews(ctx,block).find(x=>x.name==='termx')!;assert.ok((await action('discardDraft',{occurrenceId:p.id,targetId:p.targets[0].id})).ok);
  const explicit=await action('translatePreview',{occurrenceId:p.id});assert.equal(explicit.ok,false);assert.match(explicit.message,/\u6b63\u6587/);assert.equal(translations,0);
  host.dispose();host=new MacroCompatibilityController(dir,callbacks);await wait();liveTarget=undefined;
  p=host.previews(ctx,block).find(x=>x.name==='termx')!;
  assert.ok(!(await action('translatePreview',{occurrenceId:p.id})).ok);assert.equal(translations,0);
  liveTarget=modelText(block).replace('smooth sample',expected);
  assert.ok((await action('translatePreview',{occurrenceId:p.id})).ok);assert.equal(translations,0);
  // Genuine opaque/read-only occurrence still uses the explicit macro path.
  const mixed=host.snapshot(ctx).candidates.find(x=>x.name==='mixed')!;
  assert.ok((await action('confirm',{candidateId:mixed.id,fingerprint:mixed.fingerprint,spec:{category:'text-format',requiredArgs:2,textArgs:[1]}})).ok);
  const opaqueBlock=parseSource(source,ctx.documentUri).filter(b=>b.kind==='paragraph')[1],m=host.previews(ctx,opaqueBlock).find(x=>x.name==='mixed')!;
  const missing=await action('translatePreview',{candidateId:mixed.id,fingerprint:mixed.fingerprint,occurrenceId:m.id});assert.equal(missing.ok,false);assert.match(missing.message,/\u79bb\u7ebf\u6a21\u62df/);
  assert.equal(translations,1);assert.equal(host.previews(ctx,opaqueBlock).find(x=>x.name==='mixed')!.targets[0].translatedValue,undefined);assert.equal(ctx.text,source);
 }finally{host.dispose();await fs.rm(dir,{recursive:true,force:true});}
});

import {createHash} from 'node:crypto';
test('hidden declaration/control occurrences and protected visual captions cannot dispatch macro translation; real body and saved rule management remain',async()=>{
 const dir=await fs.mkdtemp(path.join(os.tmpdir(),'bls-hidden-reading-macro-'));
 const raw=['\\documentclass{article}','\\newcommand{\\wrapx}[1]{\\textbf{#1}}','\\newcommand{\\unseen}{Example}','\\hypersetup{pdftitle=\\wrapx{Hidden sample},pdfsubject=\\hiddenonly{Metadata}}','\\setlength{\\parindent}{0pt}','\\begin{document}','A \\wrapx{Visible sample} and text.','\\begin{figure}','\\caption{\\wrapx{Figure sample}}','\\end{figure}','\\begin{table}','\\caption{\\wrapx{Table sample}}','\\begin{tabular}{l}','\\wrapx{Cell sample} \\\\','\\end{tabular}','\\end{table}','\\caption{\\wrapx{Caption sample}}','\\end{document}'].join('\n');
 let ctx:MacroDocContext={documentUri:'file:///synthetic/hidden.tex',documentHash:hashText(raw),version:1,sessionEpoch:1,text:raw,projectIdentity:'file:///synthetic/hidden.tex'};
 const lookups:string[]=[],provider:string[]=[];let writes=0;
 const host=new MacroCompatibilityController(dir,{current:()=>ctx,notify:()=>{},lookupTranslation:async(_ctx,text)=>{lookups.push(text);return undefined;},translate:async(_ctx,text)=>{provider.push(text);throw Error('unexpected provider');},revise:async(_ctx,text)=>{provider.push(text);throw Error('unexpected provider');},apply:async()=>{writes++;return false;}});
 const digest=(...values:unknown[])=>createHash('sha256').update(JSON.stringify(values),'utf8').digest('hex');
 const wait=async()=>{for(let i=0;i<100;i++){const s=host.snapshot(ctx);if(!s.loading)return s;await pause();}throw Error('No settled state');};
 const action=(action:string,extra:any={})=>{const s=host.snapshot(ctx),c=s.candidates.find(c=>c.name==='wrapx')!;return host.handle({type:'macroCompatibilityAction',action,documentUri:ctx.documentUri,documentHash:ctx.documentHash,sessionEpoch:ctx.sessionEpoch,revision:s.revision,correctionRevision:s.correctionRevision,candidateId:c.id,fingerprint:c.fingerprint,...extra});};
 try{const s=await wait(),c=s.candidates.find(c=>c.name==='wrapx')!;assert.ok(c);
  assert.equal(c.occurrenceCount,5);assert.ok(!s.candidates.some(c=>['unseen','hiddenonly','parindent'].includes(c.name)));
  assert.ok((await action('confirmRecommended')).ok);
  const blocks=parseSource(raw,ctx.documentUri),hidden=blocks.filter(b=>b.presentation?.hidden||b.presentation?.role==='structure'||b.kind==='comment');
  assert.ok(hidden.some(b=>b.source.includes('Hidden sample')));
  for(const b of hidden){assert.deepEqual(host.inlineProjections(ctx,b),[]);assert.deepEqual(host.previews(ctx,b),[]);}
  const visible=blocks.find(b=>b.source.includes('Visible sample'))!;
  assert.equal(host.inlineProjections(ctx,visible).find(p=>p.name==='wrapx')?.sourceSegments[0].text,'Visible sample');
  const hiddenCall='\\wrapx{Hidden sample}',at=raw.indexOf(hiddenCall),forged=digest('macro-occurrence-v1',ctx.documentHash,'wrapx',c.fingerprint,at,at+hiddenCall.length,hiddenCall);
  assert.equal((await action('translatePreview',{occurrenceId:forged})).ok,false);
  for(const b of blocks.filter(b=>['figure','table','caption'].includes(b.kind))){
   const previews=host.previews(ctx,b);assert.ok(previews.length>0);
   for(const p of previews){assert.equal(p.canTranslate,false);assert.equal(p.translatedText,undefined);assert.equal((await action('translatePreview',{occurrenceId:p.id})).ok,false);
    for(const target of p.targets){assert.equal(target.localOnly,true);assert.equal(target.translatedValue,undefined);
     if(target.kind==='text'){assert.equal((await action('editPreview',{occurrenceId:p.id,targetId:target.id,mode:'chinese',value:'\u6d4b\u8bd5\u8bd1\u6587'})).ok,false);assert.equal((await action('saveTranslationCorrection',{occurrenceId:p.id,targetId:target.id,value:'\u6d4b\u8bd5\u8bd1\u6587'})).ok,false);}
    }
   }
  }
  await pause(50);assert.deepEqual(lookups,[]);assert.deepEqual(provider,[]);assert.equal(writes,0);assert.equal(ctx.text,raw);
  // A saved rule remains explicitly manageable after all meaningful calls
  // are removed; the hidden declaration cannot fabricate a live target.
  const next=raw.slice(0,raw.indexOf('\\begin{document}'))+'\\begin{document}\nOrdinary paragraph.\n\\end{document}';
  ctx={...ctx,text:next,documentHash:hashText(next),version:ctx.version+1};const after=await wait(),saved=after.candidates.find(c=>c.name==='wrapx')!;assert.ok(saved.rule);assert.equal(saved.occurrenceCount,0);
  assert.ok((await action('disable')).ok);assert.ok((await action('undo')).ok);assert.deepEqual(provider,[]);
 }finally{host.dispose();await fs.rm(dir,{recursive:true,force:true});}
});
test('rich nested wrapper preserves canonical translated slots separated by whitespace locks and exact inline math',async()=>{
 const dir=await fs.mkdtemp(path.join(os.tmpdir(),'bls-inline-rich-gap-'));
 const t=String.raw`\documentclass{article}
\newcommand{\vecx}[1]{\boldsymbol{#1}}
\newcommand{\termx}[1]{\textbf{#1}}
\begin{document}
An ordinary neutral sample has \termx{a literal phrase, \emph{nested phrase}, and inline math $\dot{\vecx{x}}$}.
\end{document}`;
 const ctx:MacroDocContext={documentUri:'file:///synthetic/rich-gap.tex',documentHash:hashText(t),version:1,sessionEpoch:1,text:t,projectIdentity:'synthetic'};
 const host=new MacroCompatibilityController(dir,{current:()=>ctx,notify:()=>{},translate:async()=>{throw Error('unexpected');},revise:async()=>{throw Error('unexpected');},apply:async()=>false});
 try{
  const b=parseSource(t,ctx.documentUri).find(b=>b.kind==='paragraph'&&b.source.includes('literal phrase'))!;
  const target=modelText(b).replace('a literal phrase,','\u77ed\u8bed\uff0c').replace('nested phrase','\u5d4c\u5957\u77ed\u8bed').replace(', and inline math','\uff0c\u548c\u516c\u5f0f');
  const p=host.inlineProjections(ctx,b,target).find(x=>x.name==='termx')!;
  assert.equal(p.lockIds.length,7);const gaps=p.mirrorParts.filter(x=>x.kind==='gap');assert.equal(gaps.length,3);
  assert.deepEqual(gaps.map(g=>g.format),['bold','italic','bold']);
  const locks=[...target.matchAll(/\[\[LOCK_([A-Za-z0-9_-]+)\]\]/gu)];
  assert.deepEqual(gaps.map(g=>{const before=locks.find(l=>l[1]===g.beforeAtomId)!,after=locks.find(l=>l[1]===g.afterAtomId)!;return target.slice(before.index!+before[0].length,after.index!);}),['\u77ed\u8bed\uff0c','\u5d4c\u5957\u77ed\u8bed','\uff0c\u548c\u516c\u5f0f']);
  assert.equal(p.mirrorParts.filter(x=>x.kind==='math').length,1);assert.match(p.mirrorParts.find(x=>x.kind==='math'&&'text' in x&&x.text)?.kind==='math'?(p.mirrorParts.find(x=>x.kind==='math') as {text:string}).text:'',/\\dot.*\\boldsymbol/);
  assert.equal(p.mirrorParts.filter(x=>x.kind==='text').map(x=>'text' in x?x.text:'').join(''),'  ');
 }finally{host.dispose();await pause(100);await fs.rm(dir,{recursive:true,force:true});}
});

test('readonly math envelope composes proven advanced display registry without granting edit or model authority',async()=>{
 const dir=await fs.mkdtemp(path.join(os.tmpdir(),'bls-readonly-math-envelope-'));
 const text=String.raw`\documentclass{article}
\newcommand{\opaque}[1]{#1}
\begin{document}
Anonymous example $\opaque{x_i+\alpha}$ and \unknownwrapper{literal text}.
\end{document}`;
 const uri='file:///synthetic/readonly-advanced.tex',ctx:MacroDocContext={documentUri:uri,documentHash:hashText(text),version:1,sessionEpoch:1,text,projectIdentity:uri,previewOnly:true};
 let calls=0,writes=0;const host=new MacroCompatibilityController(dir,{current:()=>ctx,notify:()=>{},translate:async()=>{calls++;throw Error('unexpected model')},revise:async()=>{calls++;throw Error('unexpected model')},apply:async()=>{writes++;return false}});
 try{
  for(let i=0;i<100&&host.snapshot(ctx).loading;i++)await pause();
  const block=parseSource(text,uri).find(b=>b.source.includes('Anonymous example'))!;assert.ok(block&&!block.editable);
  const projected=host.inlineProjections(ctx,block).find(p=>p.source===String.raw`$\opaque{x_i+\alpha}$`)!;
  assert.ok(projected);assert.equal(projected.mode,'automatic');assert.equal(projected.sourceSegments.length,1);assert.equal(projected.sourceSegments[0].kind,'math');
  assert.ok(projected.sourceSegments[0].text.includes(String.raw`x_i+\alpha`));assert.ok(!projected.sourceSegments[0].text.includes(String.raw`\opaque`));
  assert.equal(stripLatexComments(block.source).slice(projected.sourceStart,projected.sourceEnd),projected.source);
  assert.deepEqual(projected.atomIds,[]);assert.deepEqual(projected.lockIds,[]);assert.deepEqual(projected.mirrorParts,[]);
  assert.equal(host.previews(ctx,block).flatMap(p=>p.targets).length,0);assert.equal(calls,0);assert.equal(writes,0);assert.equal(ctx.text,text);
 }finally{host.dispose();await fs.rm(dir,{recursive:true,force:true});}
});
test('historic exact-fingerprint but incompatible templates never override provable local display, rule and edit metadata remain',async()=>{
 const dir=await fs.mkdtemp(path.join(os.tmpdir(),'bls-historic-rule-proof-'));
 const t=String.raw`\documentclass{article}
\newcommand{\vecz}[1]{\boldsymbol{#1}}
\DeclarePairedDelimiter{\absz}{\lvert}{\rvert}
\newcommand{\statusz}[2][Stable]{\textbf{#1}: #2}
\newcommand{\emptyz}[2][]{#1#2}
\begin{document}
The formula is $\vecz{x}+\absz*{y}$.
A \statusz{neutral phrase} and \emptyz{ordinary text}.
\end{document}`;
 const ctx:MacroDocContext={documentUri:'file:///synthetic/historic.tex',documentHash:hashText(t),version:1,sessionEpoch:1,text:t,projectIdentity:'synthetic'};
 let calls=0,writes=0;const callbacks:MacroCompatibilityHost={current:()=>ctx,notify:()=>{},translate:async()=>{calls++;throw Error('unexpected');},revise:async()=>{calls++;throw Error('unexpected');},apply:async()=>{writes++;return false;}};
 let host=new MacroCompatibilityController(dir,callbacks);
 const wait=async()=>{for(let i=0;i<100;i++){const s=host.snapshot(ctx);if(!s.loading)return s;await pause();}throw Error('No settled state');};
 const action=(action:string,extra:any={})=>{const p=host.snapshot(ctx);return host.handle({type:'macroCompatibilityAction',action,documentUri:ctx.documentUri,documentHash:ctx.documentHash,sessionEpoch:ctx.sessionEpoch,revision:p.revision,...extra});};
 try{
  await wait();
  for(const [name,spec] of [['vecz',{category:'math',requiredArgs:1,mathTemplate:'\\mathbf{#1}'}],['absz',{category:'math',requiredArgs:1,mathTemplate:'(#1)'}],['statusz',{category:'structure',requiredArgs:1,optionalDefault:'Stable',label:'Old description'}],['emptyz',{category:'structure',requiredArgs:1,optionalDefault:'',label:'Old description'}]] as const){
   const c=host.snapshot(ctx).candidates.find(c=>c.name===name)!;assert.ok((await action('confirm',{candidateId:c.id,fingerprint:c.fingerprint,spec})).ok,name);
  }
  const revision=host.snapshot(ctx).revision;
  const before=host.snapshot(ctx).candidates.map(c=>[c.name,c.rule]);
  host.dispose();host=new MacroCompatibilityController(dir,callbacks);await wait();
  const projected=host.project(ctx,'\\vecz{x}+\\absz*{y}',true);
  assert.match(projected,/\\boldsymbol/);assert.match(projected,/\\left\\lvert/);assert.doesNotMatch(projected,/\\mathbf|\\absz/);
  const b=parseSource(t,ctx.documentUri).find(b=>b.kind==='paragraph'&&b.source.includes('neutral phrase'))!;
  const p=host.inlineProjections(ctx,b);
  assert.equal(p.find(x=>x.name==='statusz')?.sourceSegments.map(x=>x.text).join(''),'Stable: neutral phrase');
  assert.equal(p.find(x=>x.name==='emptyz')?.sourceSegments.map(x=>x.text).join(''),'ordinary text');
  assert.equal(host.snapshot(ctx).revision,revision);assert.deepEqual(host.snapshot(ctx).candidates.map(c=>[c.name,c.rule]),before);
  assert.equal(calls,0);assert.equal(writes,0);assert.equal(ctx.text,t);
 }finally{host.dispose();await pause(50);await fs.rm(dir,{recursive:true,force:true});}
});
test('protected-island xparse and delimited macro target retain local default/punctuation/styles and exact translated gaps',async()=>{
 const dir=await fs.mkdtemp(path.join(os.tmpdir(),'bls-special-target-'));
 const t=String.raw`\documentclass{article}
\NewDocumentCommand{\starz}{s m}{\IfBooleanTF{#1}{\textbf{#2}}{\emph{#2}}}
\NewDocumentCommand{\optz}{O{Default note} m o}{\textbf{#1}: #2\IfValueT{#3}{ (#3)}}
\NewDocumentCommand{\parz}{d() m}{\IfValueT{#1}{\textit{#1}: }#2}
\def\splitz#1|#2;{\textbf{#1}: #2}
\newcommand{\statusz}[2][Stable]{\textbf{#1}: #2}
\newcommand{\emptyz}[2][]{#1#2}
\begin{document}
A \starz{Ordinary phrase}. \starz*{Bold phrase}. \optz{Bare note}. \optz[New note]{Other note}[Final note]. \parz(Parenthetical note){Main note}. \splitz First|Second;. \statusz{Plain words}. \emptyz{Another note}.
\end{document}`;
 const ctx:MacroDocContext={documentUri:'file:///synthetic/special-target.tex',documentHash:hashText(t),version:1,sessionEpoch:1,text:t,projectIdentity:'synthetic'};
 const host=new MacroCompatibilityController(dir,{current:()=>ctx,notify:()=>{},translate:async()=>{throw Error('unexpected');},revise:async()=>{throw Error('unexpected');},apply:async()=>false});
 try{
  const b=parseSource(t,ctx.documentUri).find(b=>b.kind==='paragraph')!;assert.ok(b.editable);
  let target=modelText(b);for(const [i,v] of ['Ordinary phrase','Bold phrase','Bare note','New note','Other note','Final note','Parenthetical note','Main note','First','Second','Plain words','Another note'].entries())target=target.replace(v,'\u8bd1'+(i+1));
  const p=host.inlineProjections(ctx,b,target);
  const locks=[...target.matchAll(/\[\[LOCK_([A-Za-z0-9_-]+)\]\]/gu)];
  const view=(m:typeof p[number])=>m.mirrorParts.map(x=>x.kind==='gap'?(()=>{const l=locks.find(y=>y[1]===x.beforeAtomId)!,r=locks.find(y=>y[1]===x.afterAtomId)!;assert.ok(l&&r);return target.slice(l.index!+l[0].length,r.index!);})():x.text).join('');
  assert.deepEqual(p.map(m=>[m.name,view(m)]),[['starz','\u8bd11'],['starz','\u8bd12'],['optz','Default note: \u8bd13'],['optz','\u8bd14: \u8bd15 (\u8bd16)'],['parz','\u8bd17: \u8bd18'],['splitz','\u8bd19: \u8bd110'],['statusz','Stable: \u8bd111'],['emptyz','\u8bd112']]);
  assert.equal(p[0].mirrorParts[0].format,'italic');assert.equal(p[1].mirrorParts[0].format,'bold');assert.equal(p[4].mirrorParts[0].format,'italic');
  assert.ok(p.every(m=>m.lockIds.length>0));assert.equal(host.previews(ctx,b).length,0);
 }finally{host.dispose();await pause(50);await fs.rm(dir,{recursive:true,force:true});}
});
test('keypanel target keeps literal labels, translated visible slots and distinct locked nested value',async()=>{
 const dir=await fs.mkdtemp(path.join(os.tmpdir(),'bls-keypanel-target-'));
 const t=String.raw`\documentclass{article}
\ExplSyntaxOn
\keys_define:nn { neutral / panel } { title .tl_set:N = \l_tmpa_tl, title .initial:n = { Default~title }, note .tl_set:N = \l_tmpb_tl, note .initial:n = { Default~note } }
\NewDocumentCommand{\keypanel}{m}{\group_begin: \keys_set:nn { neutral / panel } {#1} \textbf{\tl_use:N \l_tmpa_tl}:~\tl_use:N \l_tmpb_tl \group_end:}
\ExplSyntaxOff
\begin{document}
A \keypanel{title={Neutral title words},note={A literal phrase has {nested evidence} and further words}}.
\end{document}`;
 const ctx:MacroDocContext={documentUri:'file:///synthetic/keypanel-target.tex',documentHash:hashText(t),version:1,sessionEpoch:1,text:t,projectIdentity:'synthetic'};
 const host=new MacroCompatibilityController(dir,{current:()=>ctx,notify:()=>{},translate:async()=>{throw Error('unexpected');},revise:async()=>{throw Error('unexpected');},apply:async()=>false});
 try{
  const b=parseSource(t,ctx.documentUri).find(b=>b.kind==='paragraph')!;assert.ok(b.editable);
  const target=modelText(b).replace('Neutral title words','\u6807\u9898').replace('A literal phrase has','\u8bd1\u6587\u524d\u7f00').replace('and further words','\u8bd1\u6587\u540e\u7f00');
  const p=host.inlineProjections(ctx,b,target).find(x=>x.name==='keypanel')!;
  const locks=[...target.matchAll(/\[\[LOCK_([A-Za-z0-9_-]+)\]\]/gu)];
  const rendered=p.mirrorParts.map(x=>x.kind==='gap'?(()=>{const l=locks.find(y=>y[1]===x.beforeAtomId)!,r=locks.find(y=>y[1]===x.afterAtomId)!;assert.ok(l&&r);return target.slice(l.index!+l[0].length,r.index!);})():x.text).join('');
  assert.equal(rendered,'title: \u6807\u9898; note: \u8bd1\u6587\u524d\u7f00 nested evidence \u8bd1\u6587\u540e\u7f00');
  assert.equal(p.lockIds.length,6);assert.equal(p.mirrorParts.filter(x=>x.kind==='gap').length,3);assert.equal(host.previews(ctx,b).length,0);
 }finally{host.dispose();await pause(50);await fs.rm(dir,{recursive:true,force:true});}
});
test('paired or readonly metadata is gated; editable standalone title and same-name body remain independently visible',async()=>{
 const dir=await fs.mkdtemp(path.join(os.tmpdir(),'bls-meta-macro-'));
 const preamble=String.raw`\documentclass{article}
\newcommand{\tagx}[1]{\textbf{#1}}
\newcommand{\nestedx}[1]{\textbf{\textit{#1}}}
\title{\tagx{Neutral title}}
\author{\nestedx{Neutral author}}
\begin{document}
`;
 const t=preamble+String.raw`A \tagx{Neutral body}. \unknownmark{Body visible}.
\end{document}`;
 let ctx:MacroDocContext={documentUri:'file:///synthetic/meta.tex',documentHash:hashText(t),version:1,sessionEpoch:1,text:t,projectIdentity:'synthetic',smartEnabled:true,smartEpoch:'synthetic'};
 let calls=0,writes=0;const lookedUp:string[]=[];
 const host=new MacroCompatibilityController(dir,{current:()=>ctx,notify:()=>{},classify:async()=>{calls++;throw Error('unexpected');},translate:async()=>{calls++;throw Error('unexpected');},revise:async()=>{calls++;throw Error('unexpected');},lookupTranslation:async(_ctx,text)=>{lookedUp.push(text);return undefined;},apply:async()=>{writes++;return false;}});
 const wait=async()=>{for(let i=0;i<150;i++){const s=host.snapshot(ctx);if(!s.loading&&s.smart.phase!=='running')return s;await pause();}throw Error('No settled state');};
 const act=(action:string,extra:any={})=>{const p=host.snapshot(ctx);return host.handle({type:'macroCompatibilityAction',action,documentUri:ctx.documentUri,documentHash:ctx.documentHash,sessionEpoch:ctx.sessionEpoch,revision:p.revision,...extra});};
 try{
  const s=await wait(),c=s.candidates.find(c=>c.name==='tagx')!;assert.equal(c.occurrenceCount,2);
  assert.ok(!s.candidates.some(c=>c.name==='nestedx'));assert.ok(s.candidates.some(c=>c.name==='unknownmark'));
  assert.ok((await act('confirmRecommended',{candidateId:c.id,fingerprint:c.fingerprint})).ok);
  const blocks=parseSource(ctx.text,ctx.documentUri);const title=blocks.find(b=>b.kind==='title')!;assert.ok(title.editable);assert.ok(host.inlineProjections(ctx,title).some(p=>p.name==='tagx'&&p.sourceSegments[0].text==='Neutral title'));for(const b of blocks.filter(b=>b.kind==='author')){
   assert.deepEqual(host.inlineProjections(ctx,b),[]);assert.deepEqual(host.previews(ctx,b),[]);
  }
  const body=blocks.find(b=>b.kind==='paragraph')!;
  assert.ok(host.inlineProjections(ctx,body).some(p=>p.name==='tagx'&&p.sourceSegments[0].text==='Neutral body'));
  assert.ok(host.inlineProjections(ctx,body).some(p=>p.name==='unknownmark'&&p.mode==='unsupported'));
  const legacyRevision=host.snapshot(ctx).revision;
  const noBody=preamble.replace('\\title{\\tagx{Neutral title}}','\\title{Neutral title}').replace('\\author{\\nestedx{Neutral author}}','\\author{\\tagx{Neutral author}}')+'A neutral paragraph.\n\\end{document}';
  ctx={...ctx,text:noBody,documentHash:hashText(noBody),version:2};
  const restored=await wait(),old=restored.candidates.find(c=>c.name==='tagx')!;assert.equal(old.occurrenceCount,0);assert.equal(restored.revision,legacyRevision);assert.equal(old.rule?.enabled,true);
  assert.equal(restored.recommendations.length,0);assert.equal(restored.smart.pending,0);
  assert.deepEqual(host.previews(ctx,parseSource(noBody,ctx.documentUri).find(b=>b.kind==='title')!),[]);
  assert.equal(calls,0);assert.ok(lookedUp.every(t=>t==='Neutral body'||t==='Neutral title'));assert.equal(writes,0);
 }finally{host.dispose();await pause(50);await fs.rm(dir,{recursive:true,force:true});}
});
test('paired journal fixture excludes all verified metadata, old stress standalone title still projects actual declared label',async()=>{
 const {allowsMacroOccurrence,allowsSmartMacroOccurrence}=await import('../src/core/macroReading');
 const paired=await fs.readFile(path.join(process.cwd(),'tests/fixtures/paired-journal-reader/main.tex'),'utf8');
 const blocks=parseSource(paired,'file:///synthetic/paired.tex');const metas=blocks.filter(b=>b.presentation?.metadata);
 assert.ok(metas.length>=10);assert.ok(metas.every(b=>!allowsMacroOccurrence(b)&&!allowsSmartMacroOccurrence(b)));
 assert.ok(blocks.some(b=>b.kind==='paragraph'&&allowsMacroOccurrence(b)&&allowsSmartMacroOccurrence(b)));
 const t=await fs.readFile(path.join(process.cwd(),'tests/fixtures/compatibility-matrix/main.tex'),'utf8');
 const dir=await fs.mkdtemp(path.join(os.tmpdir(),'bls-title-regression-')),ctx:MacroDocContext={documentUri:'file:///synthetic/matrix.tex',documentHash:hashText(t),version:1,sessionEpoch:1,text:t,projectIdentity:'synthetic',previewOnly:true};
 const host=new MacroCompatibilityController(dir,{current:()=>ctx,notify:()=>{},translate:async()=>{throw Error('unexpected');},revise:async()=>{throw Error('unexpected');},apply:async()=>false});
 try{
  const title=parseSource(t,ctx.documentUri).find(b=>b.kind==='title')!;assert.ok(title.editable&&allowsMacroOccurrence(title)&&!allowsSmartMacroOccurrence(title));
  const p=host.inlineProjections(ctx,title).find(p=>p.name==='labelz');assert.ok(p&&p.mode==='automatic'&&p.sourceSegments.every(x=>!x.text.includes('\\labelz')));
 }finally{host.dispose();await pause(50);await fs.rm(dir,{recursive:true,force:true});}
});
