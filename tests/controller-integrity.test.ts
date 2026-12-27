import test from 'node:test';
import assert from 'node:assert/strict';
import {parseSource,modelText,hashText,type SourceBlock} from '../src/core/sourcemap';
import {bindDraft,intactDraft,matchesBase,researchBinding,bindCommitted,matchesCommitted} from '../src/host/draftIdentity';
import {tableViews} from '../src/core/table';
import {inlineTargets} from '../src/core/inlineEdit';
import {LocalStore,type StoredDraft,type CommittedTranslation} from '../src/host/store';
import {createManualTranslation} from '../src/host/manualTranslation';

// Exercise actual controller prototype methods using a vscode module stub.
// No user filesystem, extension profile, model or API is touched.
const loader=require('node:module') as { _load:(name:string,...args:any[])=>any };
const original=loader._load;
loader._load=function(name,...args){return name==='vscode'?{}:original.call(this,name,...args);};
let Controller:any;
try{Controller=require('../src/host/controller').StudioController;}finally{loader._load=original;}
const uri='file:///synthetic-integrity.tex';
const source='\\begin{document}\nA \\href{https://example.invalid}{\\emph{word}} followed by $x$ then $y$ then $k$.\n\\end{document}';
const block=parseSource(source,uri).find(b=>b.editable)!;
const mask=modelText(block);
const tokens=(value:string)=>value.match(/\[\[LOCK_[A-Za-z0-9_-]+\]\]/g)??[];
const OLD_MASK='Old historical text '+Array.from({length:13},(_,i)=>'[[LOCK_a'+(i+1)+']]').join(' ');
function draft(text:string,b:SourceBlock,fields:Partial<StoredDraft>={}):StoredDraft {
 return {uri,id:'synthetic-draft',kind:b.kind,source:b.source,sourceStart:b.start,sourceEnd:b.end,baseHash:b.rawHash,baseDocumentHash:hashText(text),
   baseChinese:modelText(b),text:modelText(b),revision:1,savedAt:0,operationType:'revise',...fields};
}
function mockHost(text:string,b:SourceBlock,record?:StoredDraft,committed:CommittedTranslation[]=[]){
 const h=Object.create(Controller.prototype),s:any={uri,text,version:1,doc:{getText:()=>text,isClosed:false,version:1},blocks:[],diskConflict:false,diskPending:false,initializing:false,partialMode:false,direction:'en-to-zh',sourceEditPolicy:'sync',directionRequiresChoice:false,directionCacheOnly:false,directionTransition:false,manualRecoveryPending:false};
 let persists=0,modelCalls=0,drains=0;
 h.store=Object.assign(Object.create(LocalStore.prototype),{data:{version:1,drafts:record?[record]:[],operations:[],committed,manualTranslationRecords:[],documentDirections:{},sourceEditPolicies:{},history:[],translations:[],annotations:[],researchRevisions:[],projectGlossaries:{}}});
 h.current=()=>s;h.persist=async()=>{persists++;};h.sendSnapshot=()=>{};h.sendTranslationSnapshot=()=>{};h.provider=()=>{modelCalls++;throw Error('Unexpected model');};
 h.files=new Map([[uri,s]]);h.providerGeneration=0;h.translationQueue=[];h.visibleBlocks=new Set();h.offline=()=>false;h.drain=()=>{drains++;};h.usage={recordCacheHit:async()=>{}};
 h.configProjection=()=>({mode:'openai',baseUrl:'https://example.invalid',model:'synthetic',apiKey:'',timeoutMs:1000});
 s.blocks=h.newBlocks(s,[b]);h.restoreDrafts(s);
 return {h,s,b:s.blocks[0],counts:()=>({persists,modelCalls,drains})};
}
function assertUnverified(h:any,b:any,d:StoredDraft,text:string) {
 assert.equal(b.status,'conflict');assert.equal(b.unverified,true);assert.equal(b.proposal,undefined);assert.equal(b.draft,d);
 assert.equal(h.verifiedProposal(b,{operationType:d.operationType},d,text),false);
}
test('old formula and old prepared research records cannot restore a proposal for a shifted ID',()=>{
 assert.equal(tokens(mask).length,16);assert.equal(block.atoms.find(a=>a.id==='a9')?.text,'$x$');
 // The v0.2.4 mapper used ID a9 for y; the revised wrapper parser uses it for x.
 const legacyFormula=draft(source,block,{operationType:'formula',formulaId:'a9',baseChinese:OLD_MASK,text:'u+1'});
 const a=mockHost(source,block,legacyFormula);assertUnverified(a.h,a.b,legacyFormula,source);
 const p='A \\href{https://example.invalid}{word} followed by word.',pb=parseSource(p,uri)[0];
 assert.equal(pb.slots.find(x=>x.id==='s2')?.text,'word');
 const legacyResearch=draft(p,pb,{baseChinese:OLD_MASK,preparedResearch:{id:'prior',summary:'synthetic',baseHash:pb.rawHash,documentHash:hashText(p),start:pb.start,end:pb.end,changes:[{slotId:'s2',expectedOldText:'word',replacement:'improved'}]}});
 const r=mockHost(p,pb,legacyResearch);assertUnverified(r.h,r.b,legacyResearch,p);
});
test('ready pending-draft replay and direct save never bind an old unverified target; restart retains exact bytes',async()=>{
 const old=draft(source,block,{baseChinese:OLD_MASK,text:OLD_MASK,atomEdits:[{id:'a9',text:'u+1'}]});
 const before=JSON.stringify(old),a=mockHost(source,block,old);
 assertUnverified(a.h,a.b,old,source);
 const message={documentUri:uri,blockId:old.id,baseHash:old.baseHash,baseDocumentHash:old.baseDocumentHash,text:old.text,revision:2};
 await a.h.handleMessage({type:'ready',pendingDrafts:[message]});
 assert.equal(await a.h.saveDraft(a.s,a.b,message),false);
 assert.equal(JSON.stringify(a.h.store.data.drafts[0]),before);assert.equal(a.counts().persists,0);
 const reopen=mockHost(source,block,JSON.parse(before));assertUnverified(reopen.h,reopen.b,reopen.b.draft,source);
});
test('a corrupted same-map atom target cannot be re-signed on ready replay or enter local review',async()=>{
 const text='A synthetic expression $x$ precedes another $y$.',b=parseSource(text,uri)[0];
 const x=b.atoms.find(a=>a.text==='$x$')!,y=b.atoms.find(a=>a.text==='$y$')!;
 const d=draft(text,b,{atomEdits:[{id:y.id,text:'u+1'}]});bindDraft(d,b);
 d.atomEdits=[{id:x.id,text:'u+1'}]; // synthetic durable mismatch; original target digest remains.
 assert.equal(intactDraft(d),false);const before=JSON.stringify(d),a=mockHost(text,b,d);assertUnverified(a.h,a.b,d,text);
 await a.h.handleMessage({type:'ready',pendingDrafts:[{documentUri:uri,blockId:d.id,baseHash:d.baseHash,baseDocumentHash:d.baseDocumentHash,text:d.text,revision:2}]});
 assert.equal(JSON.stringify(a.h.store.data.drafts[0]),before);
 const reload=mockHost(text,b,JSON.parse(before));await reload.h.revise(reload.s,reload.b);assertUnverified(reload.h,reload.b,reload.b.draft,text);
 assert.equal(reload.counts().modelCalls,0);
});
test('bound current draft may recover legitimate higher-revision replay; repeated local formula/number/symbol edits stay exact',async()=>{
 const text='The expression $x$ precedes $x$. We measure 12 ms and 12 ms, with bounds < and <.',b=parseSource(text,uri)[0];
 const selected=['formula','number','symbol'].map(k=>inlineTargets(b).filter(t=>t.kind===k)[1]);
 const d=draft(text,b,{atomEdits:selected.map((t,i)=>({id:t.id,text:['u+1','13 ms','>'][i]}))});bindDraft(d,b);
 const a=mockHost(text,b,d);
 await a.h.handleMessage({type:'ready',pendingDrafts:[{documentUri:uri,blockId:d.id,baseHash:d.baseHash,baseDocumentHash:d.baseDocumentHash,text:d.text,revision:2}]});
 assert.equal(a.b.draft.revision,2);assert.ok(matchesBase(a.b.draft,b));
 const reload=mockHost(text,b,JSON.parse(JSON.stringify(a.b.draft)));await reload.h.revise(reload.s,reload.b);
 assert.equal(reload.b.status,'review');assert.ok(reload.h.verifiedProposal(reload.b,reload.b.proposal,reload.b.draft,text));
 assert.equal(reload.b.proposal.englishAfter,'The expression $x$ precedes $u+1$. We measure 12 ms and 13 ms, with bounds < and >.');
 assert.equal(reload.counts().modelCalls,0);
});
test('bound current formula, table, and repeated prepared text restore the selected target only',()=>{
 const f=draft(source,block,{operationType:'formula',formulaId:block.atoms.find(a=>a.text==='$y$')!.id,text:'u+1'});bindDraft(f,block);
 const a=mockHost(source,block,f);assert.equal(a.b.status,'review');assert.match(a.b.proposal.englishAfter,/\$x\$ then \$u\+1\$/);
 const tableText='\\begin{tabular}{cc}\nSame & Same \\\\\n\\end{tabular}',tb=parseSource(tableText,uri)[0],view=tableViews(tb)[0],cell=view.rows.flatMap(row=>row.cells).filter(x=>x.editable)[1];
 const td=draft(tableText,tb,{operationType:'table',tableId:view.id,cellId:cell.id,text:'New'});bindDraft(td,tb);
 const t=mockHost(tableText,tb,td);assert.equal(t.b.status,'review');assert.match(t.b.proposal.englishAfter,/Same & New/);
 const p='A \\href{https://example.invalid}{word} followed by word.',pb=parseSource(p,uri)[0],slot=pb.slots.find(s=>s.text==='followed by word.')!;
 const pd=draft(p,pb,{preparedResearch:{id:'current',summary:'synthetic',baseHash:pb.rawHash,documentHash:hashText(p),start:pb.start,end:pb.end,changes:[{slotId:slot.id,expectedOldText:'word',replacement:'improved'}]}});
 bindDraft(pd,pb);pd.preparedResearch!.binding=researchBinding(pd,pb);const r=mockHost(p,pb,pd);
 assert.equal(r.b.status,'review');assert.match(r.b.proposal.englishAfter,/\{word\} followed by improved/);
 assert.ok(r.h.verifiedProposal(r.b,r.b.proposal,pd,p));
});
function committed(chinese:string):CommittedTranslation{return {uri,hash:block.rawHash,start:block.start,end:block.end,documentHash:hashText(source),chinese,at:1};}
test('unproven old author history cannot hydrate stale locks, only exact local cache may recover, no automatic paid queue',async()=>{
 const old=committed(OLD_MASK),before=JSON.stringify(old),a=mockHost(source,block,undefined,[old]);
 assert.equal(a.b.historicalAuthorConflict,true);assert.equal(a.b.chinese,'');assert.equal(a.b.status,'conflict');assert.equal(a.b.retainedAuthorText,OLD_MASK);
 let lookups=0;const key=a.h.translationKey(a.h.configProjection(),a.b);
 a.h.memory={get:async(k:string,valid:(v:string)=>boolean)=>{lookups++;assert.equal(k,key);assert.equal(valid(OLD_MASK),false);return undefined;}};
 await a.h.hydrateHistoricalAuthors(a.s);assert.equal(lookups,1);assert.equal(JSON.stringify(old),before);
 a.h.queueTranslations(a.s,false);a.h.queueTranslations(a.s,true,new Set([a.b.id]),'bulk');
 assert.equal(a.h.translationQueue.length,0);assert.equal(a.counts().modelCalls,0);
 const good='\u8bd1'+mask;
 a.h.memory={get:async(k:string,valid:(v:string)=>boolean)=>{assert.equal(k,key);assert.ok(valid(good));return {value:good};}};
 await a.h.hydrateHistoricalAuthors(a.s);assert.equal(a.b.historicalAuthorConflict,undefined);assert.equal(a.b.chinese,good);assert.equal(a.b.status,'synced');
 assert.equal(JSON.stringify(old),before);assert.equal(a.counts().modelCalls,0);
});
test('explicit single historical retranslation queues only that block, successful exact result clears flag, reload uses local hit',async()=>{
 const old=committed(OLD_MASK),before=JSON.stringify(old),a=mockHost(source,block,undefined,[old]);
 await a.h.handleMessage({type:'retranslateHistorical',documentUri:uri,blockId:a.b.id,baseHash:block.rawHash});
 assert.equal(a.h.translationQueue.length,1);assert.ok(a.b.historicalRefresh);await a.h.handleMessage({type:'retranslateHistorical',documentUri:uri,blockId:a.b.id,baseHash:block.rawHash});
 assert.equal(a.h.translationQueue.length,1);
 const q=a.h.translationQueue.shift(),controller=new AbortController(),active={controller,generation:0,attempts:0};
 a.b.request=controller;a.b.status='translating';const good='\u8bd1'+mask;let generated=0;
 a.h.generateIncremental=async()=>{generated++;return good;};a.h.memory={resolve:async(_opts:any,generator:()=>Promise<string>)=>({value:await generator(),cacheHit:false})};
 await a.h.runTranslation(q,a.b,active,a.h.configProjection());assert.equal(generated,1);assert.equal(a.b.status,'synced');assert.equal(a.b.historicalAuthorConflict,undefined);assert.equal(JSON.stringify(old),before);
 const reopen=mockHost(source,block,undefined,[old]);reopen.h.memory={get:async()=>({value:good})};await reopen.h.hydrateHistoricalAuthors(reopen.s);
 assert.equal(reopen.b.status,'synced');assert.equal(reopen.b.chinese,good);assert.equal(reopen.counts().modelCalls,0);
});
test('current author history direct restore requires matching map and ordered marker identity',()=>{
 const record=committed('\u8bd1'+mask);bindCommitted(record,block);assert.ok(matchesCommitted(record,block));
 const a=mockHost(source,block,undefined,[record]);assert.equal(a.b.status,'synced');assert.equal(a.b.translationOrigin,'author');
 const bad={...record,chinese:record.chinese.replace('[[LOCK_a9]]','[[LOCK_a8]]')};assert.equal(matchesCommitted(bad,block),false);
 const b=mockHost(source,block,undefined,[bad]);assert.equal(b.b.historicalAuthorConflict,true);assert.equal(b.b.chinese,'');
});

test('failed explicit historical request retains old copy and permits only another deliberate targeted retry',async()=>{
 const old=committed(OLD_MASK),a=mockHost(source,block,undefined,[old]);
 await a.h.handleMessage({type:'retranslateHistorical',documentUri:uri,blockId:a.b.id,baseHash:block.rawHash});
 const q=a.h.translationQueue.shift(),controller=new AbortController(),active={controller,generation:0,attempts:0};
 a.h.providerGeneration=0;a.b.request=controller;a.b.status='translating';
 a.h.memory={resolve:async()=>{throw Error('synthetic provider rejection');}};
 a.h.failWaitingDuplicates=()=>{};
 await a.h.runTranslation(q,a.b,active,a.h.configProjection());
 assert.equal(a.b.status,'failed');assert.equal(a.b.retainedAuthorText,OLD_MASK);
 assert.equal(a.b.historicalRefresh,false);assert.equal(a.b.historicalAuthorConflict,true);
 a.h.queueTranslations(a.s,false);assert.equal(a.h.translationQueue.length,0);
 await a.h.handleMessage({type:'retranslateHistorical',documentUri:uri,blockId:a.b.id,baseHash:block.rawHash});
 assert.equal(a.h.translationQueue.length,1);
});
test('verified recovered live translation survives unchanged paragraph across unrelated edit and reload without implicit generation',async()=>{
 const old=committed(OLD_MASK),good='\u8bd1'+mask,a=mockHost(source,block,undefined,[old]);
 a.h.memory={get:async()=>({value:good})};await a.h.hydrateHistoricalAuthors(a.s);
 assert.equal(a.b.status,'synced');const key=a.h.translationKey(a.h.configProjection(),a.b);
 const at=0,added='% Unrelated synthetic preamble.\n';
 const changed=source.slice(0,at)+added+source.slice(at),doc={...a.s.doc,getText:()=>changed,version:2};
 a.h.scheduleLint=()=>{};a.h.updateFigures=()=>{};a.h.projectFiles=[];
 a.h.reconcile(a.s,doc,[{rangeOffset:at,rangeLength:0,text:added}]);
 const live=a.s.blocks.find((b:any)=>b.id===a.b.id);
 assert.ok(live);assert.equal(live.status,'synced');assert.equal(live.chinese,good);assert.equal(live.historicalAuthorConflict,undefined);
 assert.equal(a.h.translationKey(a.h.configProjection(),live),key);
 assert.equal(JSON.stringify(a.h.store.data.committed[0]),JSON.stringify(old));
 const newBlock=parseSource(changed,uri).find(b=>b.rawHash===block.rawHash)!;
 const reopened=mockHost(changed,newBlock,undefined,[old]),reopenedKey=reopened.h.translationKey(reopened.h.configProjection(),reopened.b);
 assert.equal(reopenedKey,key);
 const ctrl=new AbortController(),active={controller:ctrl,generation:0,attempts:0};
 reopened.b.request=ctrl;reopened.b.status='translating';
 reopened.h.memory={resolve:async(opts:any,_generate:()=>Promise<string>)=>{assert.equal(opts.key,key);assert.equal(opts.refreshId,undefined);return {value:good,cacheHit:true};}};
 reopened.h.generateIncremental=()=>{throw Error('Unexpected paid generation');};
 await reopened.h.runTranslation({direction:'en-to-zh',state:reopened.s,blockId:reopened.b.id,hash:newBlock.rawHash},reopened.b,active,reopened.h.configProjection());
 assert.equal(reopened.b.status,'synced');assert.equal(reopened.b.chinese,good);assert.equal(reopened.counts().modelCalls,0);
});

test('untrusted external duplicate change cannot synthesize authority for manual record',()=>{
 const text='Same paragraph.\n\nSame paragraph.',parsed=parseSource(text,uri);
 const a=mockHost(text,parsed[0]);const record=createManualTranslation(parsed[1],hashText(text),'en-to-zh','第二段人工译文');
 a.h.store.putManualTranslation(record);a.s.blocks=a.h.newBlocks(a.s,parsed);
 assert.equal(a.s.blocks[1].manualRecord?.id,record.id);
 const changed='Same paragraph.\n\n'+text,doc={...a.s.doc,getText:()=>changed,version:2};
 a.h.scheduleLint=()=>{};a.h.updateFigures=()=>{};a.h.projectFiles=[];
 // No actual editor rangeOffset/rangeLength was supplied. The file bytes
 // cannot tell which duplicate was inserted, so retain only copy evidence.
 a.h.reconcile(a.s,doc);
 assert.equal(a.s.blocks.filter((b:any)=>b.manualRecord).length,0);
 assert.equal(a.h.retainedCorrections(a.s).length,1);
 assert.equal(a.h.retainedCorrections(a.s)[0].text,'第二段人工译文');
 assert.equal(a.s.manualRecoveryPending,true);
 assert.equal(a.counts().modelCalls,0);
 assert.equal(a.h.store.manualTranslationHistory(uri,'en-to-zh').length,1);
});
test('trusted own patch to an unrelated paragraph keeps original manual record and flag',()=>{
 const text='First source paragraph.\n\nSecond source paragraph.',parsed=parseSource(text,uri);
 const a=mockHost(text,parsed[0]),record=createManualTranslation(parsed[0],hashText(text),'en-to-zh','第一段人工译文');
 a.h.store.putManualTranslation(record);a.s.blocks=a.h.newBlocks(a.s,parsed);
 assert.equal(a.s.blocks[0].manualCorrection,true);
 const second=a.s.blocks[1],at=text.indexOf('Second'),changed=text.replace('Second','Updated second'),nextBlock=parseSource(changed,uri)[1];
 a.s.commit={id:'own',blockId:second.id,afterHash:hashText(changed),targetStart:nextBlock.start,targetEnd:nextBlock.end,targetKind:nextBlock.kind};
 a.h.scheduleLint=()=>{};a.h.updateFigures=()=>{};a.h.projectFiles=[];
 a.h.reconcile(a.s,{...a.s.doc,getText:()=>changed,version:2},[{rangeOffset:at,rangeLength:'Second'.length,text:'Updated second'}]);
 assert.equal(a.s.blocks[0].manualCorrection,true);
 assert.equal(a.s.blocks[0].manualRecord?.id,record.id);
 assert.equal(a.s.blocks[0].manualRecord?.revision,2);
 assert.equal(a.s.blocks[0].manualRecord?.documentHash,hashText(changed));
 assert.equal(a.s.blocks[0].chinese,'第一段人工译文');
 assert.equal(a.h.retainedCorrections(a.s).length,0);
 assert.equal(a.h.store.manualTranslationHistory(uri,'en-to-zh').length,2);
});
test('direction choice that becomes stale while persisting rolls back before rebuilding or requesting',async()=>{
 const text='Neutral source sentence.',b=parseSource(text,uri)[0],a=mockHost(text,b);
 const responses:any[]=[];a.h.panel={webview:{postMessage:(v:any)=>{responses.push(v);return Promise.resolve(true);}}};
 a.h.sessionEpoch=1;a.h.compatibilityCurrent=()=>undefined;
 let release!:()=>void,entered!:()=>void;
 const waiting=new Promise<void>(r=>{entered=r;});
 let writes=0;a.h.persist=async()=>{writes++;if(writes===1){entered();await new Promise<void>(r=>{release=r;});}};
 const work=a.h.changeDirection({direction:'zh-to-en',documentUri:uri,documentHash:hashText(text),sessionEpoch:1});
 await waiting;
 a.s.text='Changed neutral source.';a.s.doc={...a.s.doc,getText:()=>a.s.text,version:2};a.s.version=2;
 release();await work;
 assert.equal(a.s.direction,'en-to-zh');assert.equal(a.h.store.documentDirection(uri),undefined);
 assert.equal(a.s.directionTransition,false);assert.equal(a.h.translationQueue.length,0);assert.equal(a.counts().modelCalls,0);
 assert.ok(responses.some(x=>x.type==='translationDirectionResult'&&!x.ok));
 assert.equal(writes,2);
});
