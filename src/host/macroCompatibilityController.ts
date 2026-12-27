import {createHash,randomUUID} from 'node:crypto';
import {scanMacroCompatibility,matchingMacroRule,validateMacroRule,occurrenceAt,previewMacroOccurrence,autoMacroPreview,projectMacroMath,deriveMacroEditTargets,validateMacroArgumentEdit,type MacroCandidate,type MacroRule,type MacroRuleSpec,type MacroOccurrence,type MacroEditableTarget,type MacroPreview} from '../core/macroCompatibility';
import {modelText,parseSource,type SourceBlock} from '../core/sourcemap';
import {allowsMacroOccurrence,allowsSmartMacroOccurrence} from '../core/macroReading';
import {wrapperDiscovery} from '../core/wrapperDiscovery';
import {latexCommentSpans,stripLatexComments} from '../core/comment';
import {storedDirection,type TranslationDirection} from '../core/direction';
import {SmartMacroStore,type SmartMacroRecord} from './smartMacroStore';
import {buildSmartMacroSignature,supportsSmartMacroDecision,verifySmartMacroDecision,validateSmartMacroDecisions,type SmartMacroSignature,type SmartMacroItem,type SmartMacroDecision} from '../core/smartMacro';
import {ProviderError} from '../core/provider';
import {projectDisplayMacros} from '../core/macros';
import {MacroRuleStore,macroScopeHash,type MacroRuleSnapshot,MacroRuleConflict} from './macroRuleStore';
import {MacroEditDraftStore,sameMacroDraftBinding,type MacroEditDraftSnapshot,type MacroEditDraft} from './macroEditDraftStore';
import {translateMacroPreview,isMacroSourceText,isMacroTargetText,isMacroPreviewOutput,macroPreviewCacheKey} from './macroPreviewTranslation';

export interface MacroDocContext {
 documentUri:string;documentHash:string;version:number;sessionEpoch:number;text:string;
 projectIdentity:string;declarationContext?:string;declarationContextHash?:string;providerEpoch?:number;direction?:TranslationDirection;previewOnly?:boolean;smartEnabled?:boolean;smartEpoch?:string;
}
export interface MacroCompatibilityHost {
 current(uri?:string):MacroDocContext|undefined;
 notify():void;
 classify?(ctx:MacroDocContext,items:SmartMacroItem[],signal:AbortSignal,isCurrent:()=>Promise<boolean>):Promise<SmartMacroDecision[]>;
 canonicalTarget?(ctx:MacroDocContext,block:SourceBlock):string|undefined;
 projectDisplayMath?(ctx:MacroDocContext,block:SourceBlock,text:string):string;
 lookupTranslation?(ctx:MacroDocContext,text:string,key:string,validate:(value:string)=>boolean):Promise<string|undefined>;
 translate(ctx:MacroDocContext,text:string,key:string,signal:AbortSignal,validate:(value:string)=>boolean,isCurrent:()=>Promise<boolean>):Promise<string>;
 revise(ctx:MacroDocContext,beforeEnglish:string,beforeChinese:string,afterChinese:string,signal:AbortSignal,isCurrent:()=>Promise<boolean>):Promise<string>;
 apply(ctx:MacroDocContext,validate:(current:string)=>{start:number;end:number;text:string}|undefined,isCurrent:()=>Promise<boolean>):Promise<boolean>;
}
type SmartEntry={candidate:MacroCandidate;key:string;signature:SmartMacroSignature;record?:SmartMacroRecord;spec?:MacroRuleSpec};
type Scan=ReturnType<typeof scanMacroCompatibility>;
type EntryState='active'|'disabled'|'stale';
type Cache={key:string;ctx:MacroDocContext;scope:string;documentKey:string;scan:Scan;rules:MacroRuleSnapshot;drafts:MacroEditDraftSnapshot;corrections:MacroEditDraftSnapshot;
 loading:boolean;error?:string;updated:number;work?:Promise<void>;translations:Map<string,string>;canonicalTargets:Map<string,string>;canonicalSlots:Set<string>;canonicalBlocks?:SourceBlock[];meaningfulCounts?:Map<string,number>;locations?:Located[];recommendations?:Recommended[];automaticMath?:MacroRule[];hydration?:Promise<void>;hydratedRevision?:number;smartEntries?:SmartEntry[];smartWork?:Promise<void>;smartSignal?:AbortController;smartError?:boolean;smartPaused?:boolean;smartAttempted?:boolean};
type EditProposal={id:string;key:string;scope:string;revision:number;draftRevision:number;correctionRevision:number;occurrenceId:string;target:MacroEditableTarget;draft:MacroEditDraft;after:string};
type Located={candidate:MacroCandidate;occ:MacroOccurrence;rule:MacroRule;id:string;candidateId:string};
type Recommended={candidate:MacroCandidate;spec:MacroRuleSpec;preview:MacroPreview};
export interface InlineMacroSegment {kind:'text'|'math'|'unsupported'|'reference';text:string;argument?:number;format?:'bold'|'italic'|'code'|'underline';sourceStart?:number;sourceEnd?:number}
export type InlineMacroMirrorPart=InlineMacroSegment|{kind:'gap';beforeAtomId:string;afterAtomId:string;argument:number;format?:'bold'|'italic'|'code'|'underline'};
export interface InlineMacroProjection {
 id:string;candidateId:string;name:string;fingerprint:string;start:number;end:number;sourceStart:number;sourceEnd:number;source:string;
 mode:'automatic'|'confirmed'|'unsupported';sourceSegments:InlineMacroSegment[];targetSegments:InlineMacroSegment[];segments:InlineMacroSegment[];
 atomIds:string[];lockIds:string[];mirrorParts:InlineMacroMirrorPart[];atomRewrites:Array<{id:string;source:string;segments:InlineMacroSegment[]}>;
}
type MacroCompatibilityResult={type:'macroCompatibilityResult';ok:boolean;message:string;action:string;documentUri:string;direction?:TranslationDirection;candidateId?:string;occurrenceId?:string};
const digest=(...values:unknown[])=>createHash('sha256').update(JSON.stringify(values),'utf8').digest('hex');
const textHash=(s:string)=>createHash('sha256').update(s,'utf8').digest('hex');
const candidateId=(c:Pick<MacroCandidate,'name'|'fingerprint'>)=>digest('macro-candidate-v1',c.name,c.fingerprint);
const directionOf=(ctx:MacroDocContext)=>storedDirection(ctx.direction)!;
// Exact historical forward journal/occurrence identity; separate reverse namespace.
const documentKey=(ctx:MacroDocContext)=>directionOf(ctx)==='en-to-zh'?digest('macro-document-v1',ctx.documentUri):digest('macro-document-v2',ctx.documentUri,directionOf(ctx));
const occurrenceId=(ctx:MacroDocContext,occ:MacroOccurrence)=>directionOf(ctx)==='en-to-zh'?digest('macro-occurrence-v1',ctx.documentHash,occ.name,occ.fingerprint,occ.start,occ.end,occ.source):digest('macro-occurrence-v2',directionOf(ctx),ctx.documentHash,occ.name,occ.fingerprint,occ.start,occ.end,occ.source);
const validValue=(v:unknown):v is string=>typeof v==='string'&&v.length<=4096&&!/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/u.test(v);
const EMPTY_RULES=():MacroRuleSnapshot=>({revision:0,entries:[]});
const EMPTY_DRAFTS=():MacroEditDraftSnapshot=>({revision:0,drafts:[]});
const sameContext=(a:MacroDocContext,b:MacroDocContext)=>a.documentUri===b.documentUri&&a.documentHash===b.documentHash&&a.version===b.version&&a.sessionEpoch===b.sessionEpoch&&a.projectIdentity===b.projectIdentity&&a.providerEpoch===b.providerEpoch&&storedDirection(a.direction)===storedDirection(b.direction)&&!!a.previewOnly===!!b.previewOnly&&!!a.smartEnabled===!!b.smartEnabled&&a.smartEpoch===b.smartEpoch&&(a.declarationContextHash??a.declarationContext)===(b.declarationContextHash??b.declarationContext);
/** Read-only fallback: preserve the complete lexical math envelope. */
function fallbackMathEnvelopes(raw:string):Array<{start:number;end:number;innerStart:number;innerEnd:number}>{
 const clean=wrapperDiscovery(raw);if(clean.uncertain)return [];
 const out:Array<{start:number;end:number;innerStart:number;innerEnd:number}>=[];let open:{start:number;innerStart:number;endToken:string}|undefined;
 for(let i=0;i<clean.text.length;){
  let token:string|undefined;
  if(clean.text[i]==='$'){token=clean.text.startsWith('$$',i)?'$$':'$';}
  else if(clean.text[i]==='\\'){
   const cmd=/^\\(?:[A-Za-z@]+|[\s\S])/u.exec(clean.text.slice(i));if(cmd){if(['\\(','\\)','\\[','\\]'].includes(cmd[0]))token=cmd[0];else{i+=cmd[0].length;continue;}}
  }
  if(!token){i++;continue;}
  if(open){if(token===open.endToken){out.push({start:open.start,end:i+token.length,innerStart:open.innerStart,innerEnd:i});open=undefined;}else return [];}
  else if(token==='\\)'||token==='\\]')return [];
  else open={start:i,innerStart:i+token.length,endToken:token==='\\('? '\\)':token==='\\['?'\\]':token};
  i+=token.length;
 }
 return open?[]:out;
}
class CompatibilityStale extends Error{constructor(){super('Compatibility source changed');}}
class CompatibilityInput extends Error{constructor(){super('Compatibility input is not supported');}}
const offlineMockNoResult=(e:unknown)=>e instanceof ProviderError&&e.code==='SCHEMA'&&e.message==='Offline Mock has no verified example for this phrase. No translation was generated.';
class CompatibilityOrdinarySlot extends Error{constructor(){super('Canonical argument has no verified current target');}}
const ordinarySlotNotice='该参数属于正文翻译槽位，请先同步正文译文。不会单独重复调用宏翻译。';
const mockNoResultNotice='离线模拟仅支持内置示例，本参数没有模拟译文。可配置实际 API，或直接人工编辑。';

/** Preview and edit orchestration. Rule records never modify a SourceBlock or
 * create a writeback permission. A write uses only a separately rederived,
 * exact literal parameter target and an explicit fresh proposal confirmation. */
export class MacroCompatibilityController{
 readonly rules:MacroRuleStore;readonly drafts:MacroEditDraftStore;readonly corrections:MacroEditDraftStore;readonly smartStore:SmartMacroStore;
 private readonly cache=new Map<string,Cache>();
 private readonly proposals=new Map<string,EditProposal>();
 private readonly validatedContexts=new WeakMap<MacroDocContext,{text:string,hash:string}>();
 private queue:Promise<unknown>=Promise.resolve();
 private readonly pendingMessages=new Map<string,number>();
 private running?:{ctx:MacroDocContext,signal:AbortController};private disposed=false;
 constructor(directory:string,private readonly host:MacroCompatibilityHost){this.rules=new MacroRuleStore(directory);this.drafts=new MacroEditDraftStore(directory);this.corrections=new MacroEditDraftStore(directory,'macro-target-corrections-v1');this.smartStore=new SmartMacroStore(directory);}
 private contextKey(ctx:MacroDocContext){return digest('macro-context-v1',ctx.documentUri,ctx.documentHash,ctx.version,ctx.sessionEpoch,ctx.projectIdentity,ctx.providerEpoch,directionOf(ctx),!!ctx.previewOnly,!!ctx.smartEnabled,ctx.smartEpoch,ctx.declarationContextHash??(ctx.declarationContext?textHash(ctx.declarationContext):''));}
 private safeCtx(ctx?:MacroDocContext){if(!ctx||this.disposed||!storedDirection(ctx.direction)||ctx.text.length>1_500_000)return false;const known=this.validatedContexts.get(ctx);if(known?.text===ctx.text&&known.hash===ctx.documentHash)return true;if(ctx.documentHash!==textHash(ctx.text))return false;this.validatedContexts.set(ctx,{text:ctx.text,hash:ctx.documentHash});return true;}
 private ensure(ctx?:MacroDocContext):Cache|undefined{
  if(!ctx||!this.safeCtx(ctx))return;
  const key=this.contextKey(ctx),prior=this.cache.get(ctx.documentUri);
  if(prior?.key===key){if(!prior.loading&&Date.now()-prior.updated>3000)void this.reload(prior);return prior;}
  if(this.running?.ctx.documentUri===ctx.documentUri&&!sameContext(this.running.ctx,ctx))this.running.signal.abort();
  for(const [id,p] of this.proposals)if(p.key===prior?.key)this.proposals.delete(id);
  prior?.smartSignal?.abort();
  const next:Cache={key,ctx,scope:macroScopeHash(ctx.projectIdentity),documentKey:documentKey(ctx),scan:scanMacroCompatibility(ctx.text,ctx.declarationContext),rules:EMPTY_RULES(),drafts:EMPTY_DRAFTS(),corrections:EMPTY_DRAFTS(),updated:0,loading:true,translations:new Map(),canonicalTargets:new Map(),canonicalSlots:new Set()};
  this.cache.set(ctx.documentUri,next);
  // Only small in-memory projections are discarded. Confirmed rules and
  // retained drafts stay in their independent durable stores.
  if(this.cache.size>12){const other=[...this.cache.keys()].find(k=>k!==ctx.documentUri);if(other){this.cache.get(other)?.smartSignal?.abort();this.cache.delete(other);}}
  void this.reload(next);return next;
 }
 private reload(s:Cache):Promise<void>{
  if(s.work)return s.work;
  s.loading=true;
  const beforeRules=s.rules.revision,beforeDrafts=s.drafts.revision,beforeCorrections=s.corrections.revision,beforeError=s.error,initial=s.updated===0;
  s.work=Promise.all([this.rules.load(s.scope),s.ctx.previewOnly?Promise.resolve(EMPTY_DRAFTS()):this.drafts.load(s.scope,s.documentKey),s.ctx.previewOnly?Promise.resolve(EMPTY_DRAFTS()):this.corrections.load(s.scope,s.documentKey)]).then(([rules,drafts,corrections])=>{
   if(this.cache.get(s.ctx.documentUri)!==s||this.disposed)return;
   s.rules=rules;s.drafts=drafts;s.corrections=corrections;s.error=undefined;
   if(beforeCorrections!==corrections.revision)for(const [id,p] of this.proposals)if(p.key===s.key)this.proposals.delete(id);
   if(beforeRules!==rules.revision){s.smartSignal?.abort();s.smartEntries=undefined;s.locations=undefined;s.recommendations=undefined;s.translations.clear();s.canonicalTargets.clear();s.canonicalSlots.clear();s.hydratedRevision=undefined;for(const [id,p] of this.proposals)if(p.key===s.key)this.proposals.delete(id);}
  }).catch(()=>{s.error='兼容规则或草稿记录无法安全读取，已保留原记录并暂停相关操作。';s.locations=undefined;s.recommendations=undefined;s.rules=EMPTY_RULES();s.drafts=EMPTY_DRAFTS();s.corrections=EMPTY_DRAFTS();}).finally(()=>{
   s.updated=Date.now();s.loading=false;s.work=undefined;
   if(!s.error){void this.hydrateTranslations(s);void this.smartRefresh(s);}
   if(!this.disposed&&this.cache.get(s.ctx.documentUri)===s&&(initial||beforeRules!==s.rules.revision||beforeDrafts!==s.drafts.revision||beforeCorrections!==s.corrections.revision||beforeError!==s.error))this.host.notify();
  });return s.work;
 }
 /** Local cache reads only. No model/consent/limiter entry point is reachable
  * from automatic hydration. Every value is scoped to a current confirmed
  * occurrence, exact argument and same provider-mode cache identity. */
 private hydrateTranslations(s:Cache):Promise<void>{
  if(s.ctx.previewOnly||!this.host.lookupTranslation||s.error||s.loading||s.hydratedRevision===s.rules.revision)return Promise.resolve();
  if(s.hydration)return s.hydration;
  const revision=s.rules.revision,lookup=this.host.lookupTranslation,items=new Map<string,{text:string;ids:string[]}>();
  for(const x of this.allLocations(s))for(const n of this.permitsMacroTranslation(s,x)?x.rule.textArgs??[]:[]){
   const text=x.occ.args[n-1],id=x.id+':'+n;
   if(s.translations.has(id)||!isMacroSourceText(text,directionOf(s.ctx))||this.canonicalOwner(s,x,n))continue;
   const key=macroPreviewCacheKey(text,directionOf(s.ctx)),prior=items.get(key);
   if(prior)prior.ids.push(id);else items.set(key,{text,ids:[id]});
  }
  const valid=()=>!this.disposed&&this.cache.get(s.ctx.documentUri)===s&&!s.error&&s.rules.revision===revision;
  s.hydration=(async()=>{
   const results:Array<{ids:string[];value:string}>=[];
   const queue=[...items];
   let next=0;
   await Promise.all(Array.from({length:Math.min(8,queue.length)},async()=>{
    while(valid()&&next<queue.length){
     const [key,item]=queue[next++];
     try{
      this.getFresh(s.ctx);
      const value=await lookup(s.ctx,item.text,key,v=>isMacroPreviewOutput(v,directionOf(s.ctx)));
      if(isMacroPreviewOutput(value,directionOf(s.ctx)))results.push({ids:item.ids,value});
     }catch{/* Cache miss or invalid/corrupt cache remains untranslated. */}
    }
   }));
   if(!valid())return;
   this.getFresh(s.ctx);const current=await this.rules.load(s.scope);
   if(!valid()||current.revision!==revision)return;
   this.getFresh(s.ctx);s.hydratedRevision=revision;
   let changed=false;
   for(const r of results)for(const id of r.ids)if(!s.translations.has(id)){s.translations.set(id,r.value);changed=true;}
   if(changed)this.host.notify();
  })().catch(()=>{}).finally(()=>{
   s.hydration=undefined;
   if(!this.disposed&&this.cache.get(s.ctx.documentUri)===s&&!s.error&&s.rules.revision!==revision)void this.hydrateTranslations(s);
  });
  return s.hydration;
 }
 private smartEligible(s:Cache):SmartEntry[]{
  const entries:SmartEntry[]=[];
  for(const c of s.scan.candidates){
   if(!c.defined||c.ambiguous||s.rules.entries.some(e=>e.rule.name===c.name))continue;
   const signature=buildSmartMacroSignature(c);if(!signature||!supportsSmartMacroDecision(c,signature))continue;
   const occurrence=s.scan.occurrences.find(o=>o.name===c.name&&o.complete&&o.fingerprint===c.fingerprint&&this.meaningfulBlock(s,o.start,o.end)&&allowsSmartMacroOccurrence(this.meaningfulBlock(s,o.start,o.end)!)&&!['figure','table','caption','algorithm'].includes(this.meaningfulBlock(s,o.start,o.end)!.kind));
   if(!occurrence||autoMacroPreview(s.scan,occurrence)?.kind&&autoMacroPreview(s.scan,occurrence)?.kind!=='raw')continue;
   entries.push({candidate:c,key:digest('smart-macro-display-v1',c.fingerprint,signature),signature});
  }return entries.slice(0,64);
 }
 private smartStatus(s:Cache){
  const all=s.smartEntries??[],accepted=all.filter(x=>!!x.spec&&!x.record?.paused).length;
  return {phase:!s.ctx.smartEnabled?'off':s.smartSignal?'running':s.smartPaused?'paused':s.smartError?'error':'idle',pending:all.filter(x=>!x.record?.attempted&&!x.record?.paused).length,accepted,unknown:all.filter(x=>!x.spec&&!!x.record?.attempted).length,cached:accepted,items:all.map(x=>({candidateId:candidateId(x.candidate),name:x.candidate.name,state:x.record?.paused?'paused':x.spec?'cached':x.record?.attempted?'unknown':'pending'}))};
 }
 private smartRefresh(s:Cache):Promise<void>{
  if(s.smartWork)return s.smartWork;
  if(!s.ctx.smartEnabled||!this.host.classify||s.error||this.disposed)return Promise.resolve();
  const revision=s.rules.revision,signal=new AbortController();
  const current=async()=>{try{this.getFresh(s.ctx);return !signal.signal.aborted&&!this.disposed&&this.cache.get(s.ctx.documentUri)===s&&s.rules.revision===revision&&(await this.rules.load(s.scope)).revision===revision&&!!this.getFresh(s.ctx).smartEnabled;}catch{return false;}};
  s.smartSignal=signal;
  s.smartWork=(async()=>{
   const entries=this.smartEligible(s);for(const e of entries){
    e.record=await this.smartStore.load(s.scope,e.key);
    if(e.record.decision&&!e.record.paused&&!e.record.cleared){
     try{const [d]=validateSmartMacroDecisions({decisions:[e.record.decision]},[{id:'m0',signature:e.signature}]);e.spec=verifySmartMacroDecision(e.candidate,e.signature,d);}catch{/* Invalid persisted value is a cache miss with consumed attempt. */}
    }
   }
   if(!await current())return;
   s.smartEntries=entries;
   if(s.smartAttempted||s.smartPaused)return;
   s.smartAttempted=true;
   const pending=entries.filter(e=>!e.record!.attempted&&!e.record!.paused);
   for(let offset=0;offset<pending.length;offset+=12){
   if(!await current())return;
   const claimed:SmartEntry[]=[];
   for(const e of pending.slice(offset,offset+12)){
    if(!await current())break;
    if(await this.smartStore.append(s.scope,e.key,e.record!.revision,'claim')){e.record=await this.smartStore.load(s.scope,e.key);claimed.push(e);}
   }
   if(!await current())return;if(!claimed.length)continue;
   const items:SmartMacroItem[]=claimed.map((x,i)=>({id:'m'+i,signature:x.signature}));
   const authorize=async()=>{if(!await current())return false;for(const e of claimed){const r=await this.smartStore.load(s.scope,e.key);if(r.revision!==e.record!.revision||r.paused||r.cleared)return false;}return current();};
   this.host.notify();
   if(!await authorize())return;
   const decisions=validateSmartMacroDecisions({decisions:await this.host.classify!(s.ctx,items,signal.signal,authorize)},items);
   if(!await authorize())return;
   for(const [i,e] of claimed.entries()){
    if(!await current())break;
    const d=decisions.find(v=>v.id===items[i].id);if(!d)continue;
    const spec=verifySmartMacroDecision(e.candidate,e.signature,d);
    // Persist only a strictly validated enum decision (including rejection).
    const normalized={...d,id:'m0'};
    if(await this.smartStore.append(s.scope,e.key,e.record!.revision,'result',normalized)){e.record=await this.smartStore.load(s.scope,e.key);e.spec=spec;}
   }
   }
  })().catch(()=>{s.smartError=true;}).finally(()=>{s.smartSignal=undefined;s.smartWork=undefined;if(!this.disposed&&this.cache.get(s.ctx.documentUri)===s)this.host.notify();});
  return s.smartWork;
 }
 async smartAction(ctx:MacroDocContext,action:'retry'|'undo'|'cancel'):Promise<boolean>{
  const s=this.ensure(ctx);if(!s)return false;this.getFresh(ctx);
  if(action==='cancel'){s.smartPaused=true;s.smartAttempted=true;s.smartSignal?.abort();this.host.notify();return true;}
  if(action==='undo'){s.smartPaused=true;s.smartAttempted=true;s.smartSignal?.abort();for(const e of s.smartEntries??[]){const r=await this.smartStore.load(s.scope,e.key);if(r.decision&&!r.paused)await this.smartStore.append(s.scope,e.key,r.revision,'pause');}await s.smartWork;await this.smartRefresh(s);return true;}
  // Explicit retry continues unattempted signatures, never resends a consumed paid claim.
  if(!ctx.smartEnabled)return false;await s.smartWork;s.smartPaused=false;s.smartError=false;s.smartAttempted=false;await this.smartRefresh(s);return true;
 }
 private status(s:Cache,c:MacroCandidate){const e=s.rules.entries.find(x=>x.rule.name===c.name);if(!e)return undefined;const state:EntryState=!e.enabled?'disabled':matchingMacroRule(c,e.rule)?'active':'stale';return {...e.rule,enabled:e.enabled,state};}
 private active(s:Cache):MacroRule[]{if(s.error||s.loading&&s.updated===0)return [];return s.rules.entries.filter(e=>e.enabled&&s.scan.candidates.some(c=>matchingMacroRule(c,e.rule))).map(e=>e.rule);}
 /** Declaration discovery remains document-wide; occurrence-level preview,
  * translation and edits require an exact visible canonical source block.
  * Hidden preamble/control/metadata never become fabricated paper content. */
 private canonicalBlocks(s:Cache):SourceBlock[]{return s.canonicalBlocks??=parseSource(s.ctx.text,s.ctx.documentUri);}
 private meaningfulBlock(s:Cache,start:number,end:number):SourceBlock|undefined{
  if(!Number.isSafeInteger(start)||!Number.isSafeInteger(end)||end<=start)return;
  const blocks=this.canonicalBlocks(s);let lo=0,hi=blocks.length-1;
  while(lo<=hi){const mid=(lo+hi)>>>1,b=blocks[mid];if(start<b.start)hi=mid-1;else if(start>=b.end)lo=mid+1;else return end<=b.end&&allowsMacroOccurrence(b)?b:undefined;}
 }
 /** Visual content/captions are local source representations. Even a
  * user-confirmed text rule cannot turn these protected areas into model
  * input. Independent raw source edits and math display remain available. */
 private permitsMacroTranslation(s:Cache,x:Located):boolean{
  const block=this.meaningfulBlock(s,x.occ.start,x.occ.end);
  return !!block&&!['figure','table','caption','algorithm'].includes(block.kind);
 }
 private meaningfulUseCounts(s:Cache):Map<string,number>{
  if(!s.meaningfulCounts){const counts=new Map<string,number>();for(const o of s.scan.occurrences)if(this.meaningfulBlock(s,o.start,o.end))counts.set(o.name,(counts.get(o.name)??0)+1);s.meaningfulCounts=counts;}
  return s.meaningfulCounts;
 }
 private meaningfulClaim(s:Cache,block:SourceBlock):boolean{
  const actual=this.meaningfulBlock(s,block.start,block.end);return !!actual&&actual.start===block.start&&actual.end===block.end&&actual.uri===block.uri&&actual.rawHash===block.rawHash&&actual.source===block.source;
 }
 private allLocations(s:Cache,from=0,to=s.ctx.text.length):Located[]{
  if(s.error||s.loading&&s.updated===0)return [];
  if(!s.locations){const rules=new Map(this.active(s).map(r=>[r.name,r])),candidates=new Map(s.scan.candidates.map(c=>[c.name,c])),out:Located[]=[];
   for(const base of s.scan.occurrences){const candidate=candidates.get(base.name),rule=rules.get(base.name);if(!candidate||!rule||base.fingerprint!==candidate.fingerprint)continue;
    const occ=occurrenceAt(s.scan,base.start,rule);if(!occ||!occ.complete||!this.meaningfulBlock(s,occ.start,occ.end))continue;
    out.push({candidate,rule,occ,id:occurrenceId(s.ctx,occ),candidateId:candidateId(candidate)});
   }s.locations=out;
  }return s.locations.filter(x=>x.occ.start>=from&&x.occ.end<=to);
 }
 private locate(s:Cache,id:unknown,cid:unknown,fp:unknown):Located|undefined{if(typeof id!=='string'||typeof cid!=='string'||typeof fp!=='string')return;return this.allLocations(s).find(x=>x.id===id&&x.candidateId===cid&&x.candidate.fingerprint===fp);}
 private targetProof(t:MacroEditableTarget){return digest('macro-target-proof-v1',t.id,t.name,t.fingerprint,t.occurrenceStart,t.occurrenceEnd,t.argumentIndex,t.start,t.end,t.text,t.kind,t.sourceHash);}
 private draftBinding(s:Cache,x:Located,t:MacroEditableTarget,value:string,mode:'raw'|'chinese'):MacroEditDraft{return {targetKey:t.id,sourceHash:s.ctx.documentHash,occurrenceHash:x.id,targetHash:this.targetProof(t),ruleName:x.rule.name,ruleFingerprint:x.rule.fingerprint,argumentIndex:t.argumentIndex,text:value,mode};}
 private matchDraft(s:Cache,x:Located,t:MacroEditableTarget,d:MacroEditDraft){return d.targetKey===t.id&&d.sourceHash===s.ctx.documentHash&&d.targetHash===this.targetProof(t)&&d.occurrenceHash===x.id&&d.ruleName===x.rule.name&&d.ruleFingerprint===x.rule.fingerprint;}
 /** Corrections are author-owned target-language values, never global model
  * cache writes. A full verified source hash and exact declaration/argument
  * binding intentionally invalidate on unrelated source edits as well. */
 private correction(s:Cache,x:Located,t:MacroEditableTarget):MacroEditDraft|undefined{
  if(s.ctx.previewOnly||!this.permitsMacroTranslation(s,x)||t.kind!=='text'||!isMacroSourceText(t.text,directionOf(s.ctx)))return;
  return s.corrections.drafts.find(d=>this.matchDraft(s,x,t,d)&&d.mode==='chinese'&&isMacroTargetText(d.text,directionOf(s.ctx)));
 }
 private correctionValue(s:Cache,x:Located,n:number):string|undefined{
  const t=deriveMacroEditTargets(s.scan,x.occ,x.rule).find(t=>t.argumentIndex===n);
  return t?this.correction(s,x,t)?.text:undefined;
 }
 private suggestedSpec(c:MacroCandidate):MacroRuleSpec|undefined{
  if(!c.defined||c.ambiguous||!c.suggestedCategory)return;
  try{return validateMacroRule(c,{category:c.suggestedCategory,requiredArgs:c.requiredArgs,optionalDefault:c.optionalDefault,mathTemplate:c.suggestedMathTemplate,textArgs:c.suggestedTextArgs,label:c.suggestedLabel});}catch{return;}
 }
 /** Only independently proven declaration semantics can be recommended for
  * this explicit simple confirmation path. Never rely on guessed UI arity. */
 private recommended(s:Cache):Recommended[]{
  if(s.error||s.loading&&s.updated===0)return [];
  if(s.recommendations)return s.recommendations;
  const seen=new Set<string>(),out:Recommended[]=[];const candidates=new Map(s.scan.candidates.map(c=>[c.name,c]));
  for(const occ of s.scan.occurrences){
   if(seen.has(occ.name)||!this.meaningfulBlock(s,occ.start,occ.end))continue;const c=candidates.get(occ.name);if(!c||c.fingerprint!==occ.fingerprint)continue;
   const existing=s.rules.entries.find(e=>e.rule.name===c.name);if(existing&&(!existing.enabled||matchingMacroRule(c,existing.rule))){seen.add(c.name);continue;}
   const spec=this.suggestedSpec(c);if(!spec){seen.add(c.name);continue;}
   const preview=autoMacroPreview(s.scan,occ);if(!preview||preview.kind==='raw')continue;
   out.push({candidate:c,spec,preview});seen.add(c.name);
  }s.recommendations=out;return out;
 }
 snapshot(ctx?:MacroDocContext){
  const s=this.ensure(ctx);if(!s)return {documentUri:ctx?.documentUri??'',documentHash:ctx?.documentHash??'',sessionEpoch:ctx?.sessionEpoch??0,direction:storedDirection(ctx?.direction)??'en-to-zh',previewOnly:!!ctx?.previewOnly,revision:0,correctionRevision:0,candidates:[],count:0,recommendations:[],recommendedCount:0,smart:{phase:"off",pending:0,accepted:0,unknown:0,cached:0,items:[]}};
  const counts=this.meaningfulUseCounts(s),saved=new Set(s.rules.entries.map(e=>e.rule.name));
  const candidates=s.scan.candidates.filter(c=>(counts.get(c.name)??0)>0||saved.has(c.name)).map(c=>({...c,occurrenceCount:counts.get(c.name)??0,id:candidateId(c),rule:this.status(s,c),suggestedPreview:this.suggestedPreview(s,c)}));
  // Still offer disable/undo for a removed declaration. It can never activate
  // without a current freshly matched candidate.
  for(const e of s.rules.entries)if(!candidates.some(c=>c.name===e.rule.name))candidates.push({name:e.rule.name,fingerprint:e.rule.fingerprint,defined:false,ambiguous:true,requiredArgs:e.rule.requiredArgs,optionalDefault:e.rule.optionalDefault,occurrenceCount:0,reason:'当前文档没有相同的宏声明或调用。',id:candidateId(e.rule),rule:{...e.rule,enabled:e.enabled,state:e.enabled?'stale':'disabled'},suggestedPreview:undefined});
  const activeTargets=new Set<string>();
  if(s.drafts.drafts.length){const pendingOccurrences=new Set(s.drafts.drafts.map(d=>d.occurrenceHash));
   for(const x of this.allLocations(s))if(pendingOccurrences.has(x.id))for(const t of deriveMacroEditTargets(s.scan,x.occ,x.rule))if(s.drafts.drafts.some(d=>this.matchDraft(s,x,t,d)))activeTargets.add(t.id);}
  const retainedDrafts=s.drafts.drafts.filter(d=>!activeTargets.has(d.targetKey)).map(d=>({id:d.targetKey,name:d.ruleName,argument:d.argumentIndex,value:d.text,mode:d.mode,reason:'原始参数或声明已变化；草稿仍保留，不能对新目标自动写回。'}));
  const activeCorrections=new Set<string>();
  if(s.corrections.drafts.length){const occurrences=new Set(s.corrections.drafts.map(d=>d.occurrenceHash));for(const x of this.allLocations(s))if(occurrences.has(x.id))for(const t of deriveMacroEditTargets(s.scan,x.occ,x.rule))if(this.correction(s,x,t))activeCorrections.add(t.id);}
  const retainedCorrections=s.corrections.drafts.filter(d=>!activeCorrections.has(d.targetKey)).map(d=>({id:d.targetKey,name:d.ruleName,argument:d.argumentIndex,value:d.text,reason:'源码或宏声明已变化，人工译文仍保留，不自动绑定新参数。'}));
  const recommendations=this.recommended(s).slice(0,64).map(({candidate:c,spec,preview})=>({candidateId:candidateId(c),name:c.name,fingerprint:c.fingerprint,spec,preview:preview.text.slice(0,2048),previewKind:preview.kind}));
  return {documentUri:s.ctx.documentUri,documentHash:s.ctx.documentHash,sessionEpoch:s.ctx.sessionEpoch,direction:directionOf(s.ctx),previewOnly:!!s.ctx.previewOnly,revision:s.rules.revision,correctionRevision:s.corrections.revision,candidates,count:candidates.length,loading:s.loading&&s.updated===0,error:s.error,retainedDrafts,retainedCorrections,recommendations,recommendedCount:recommendations.length,smart:this.smartStatus(s)};
 }
 private suggestedPreview(s:Cache,c:MacroCandidate):{kind:'math'|'text'|'hidden'|'structure',text:string}|undefined{
  if(!c.defined||c.ambiguous||!c.suggestedCategory)return;
  try{const rule=validateMacroRule(c,{category:c.suggestedCategory,requiredArgs:c.requiredArgs,optionalDefault:c.optionalDefault,mathTemplate:c.suggestedMathTemplate,textArgs:c.suggestedTextArgs,label:c.suggestedLabel});
   const base=s.scan.occurrences.find(o=>o.name===c.name&&this.meaningfulBlock(s,o.start,o.end)),occ=base&&occurrenceAt(s.scan,base.start,rule);if(!occ||!this.meaningfulBlock(s,occ.start,occ.end))return;
   const view=previewMacroOccurrence(occ,rule);return view.kind==='raw'?undefined:{kind:view.kind,text:view.text.slice(0,2048)};
  }catch{return;}
 }
 project(ctx:MacroDocContext|undefined,text:string,math:boolean):string{
  if(!math)return text;const s=this.ensure(ctx);if(!s)return text;
  const rules=this.active(s);
  // Independently proven declarations always control reading display. An old
  // confirmed template is editable metadata, not authority to alter proven math.
  // Retain manual fallback for names whose actual semantics remain unproved.
  if(!s.automaticMath){const inferred:MacroRule[]=[];
   // The declaration template itself is independently safe. Individual
   // occurrence arguments are validated recursively by the core projector;
   // do not exclude a valid outer declaration merely because its raw arg
   // contains a second independently proven alias awaiting expansion.
   for(const c of s.scan.candidates){const spec=this.suggestedSpec(c);if(spec?.category==='math')inferred.push(validateMacroRule(c,spec));}
   s.automaticMath=inferred;
  }
  const proven=new Set(s.scan.candidates.filter(c=>!!c.suggestedCategory).map(c=>c.name));
  const inferred=s.automaticMath,counts=this.meaningfulUseCounts(s),manual=rules.filter(r=>!proven.has(r.name)&&(counts.get(r.name)??0)>0);
  return manual.length||inferred.length?projectMacroMath(text,s.scan,[...manual,...inferred]):text;
 }
 /** Exact source occurrence projection; never changes a SourceBlock, lock
  * identity, model input, or writeback target. Mirror replacement is allowed
  * only when the host proves complete canonical source ownership. */
 inlineProjections(ctx:MacroDocContext|undefined,block:SourceBlock,canonicalTarget?:string):InlineMacroProjection[]{
  const s=this.ensure(ctx);if(!s||block.uri!==s.ctx.documentUri||!this.meaningfulClaim(s,block)||block.kind==='math')return [];
  if(!block.editable&&wrapperDiscovery(block.source).uncertain)return [];
  const visible=stripLatexComments(block.source),comments=latexCommentSpans(block.source),output:InlineMacroProjection[]=[];
  const canonicalLocks=[...modelText(block).matchAll(/\[\[LOCK_([A-Za-z0-9_-]+)\]\]/gu)].map(m=>m[1]);
  const targetLocks=typeof canonicalTarget==='string'?[...canonicalTarget.matchAll(/\[\[LOCK_([A-Za-z0-9_-]+)\]\]/gu)]:[];
  const trusted=!!canonicalTarget&&block.editable&&!s.ctx.previewOnly&&canonicalLocks.length===targetLocks.length&&canonicalLocks.every((id,i)=>id===targetLocks[i][1]);
  const candidates=new Map(s.scan.candidates.map(c=>[c.name,c]));
  const active=new Map(this.active(s).map(r=>[r.name,r]));
  const baseOccurrences=s.scan.occurrences.filter(o=>o.start>=block.start&&o.end<=block.end).sort((a,b)=>a.start-b.start||b.end-a.end);
  let consumed=block.start;const fallbackMath=!block.editable?fallbackMathEnvelopes(block.source):[];
  const visibleOffset=(offset:number)=>offset-comments.reduce((n,c)=>n+(c.end<=offset?block.source.slice(c.start,c.end).replace(/[\r\n]/gu,'').length:0),0);
  for(const base of baseOccurrences){
   if(output.length>=128||base.start<consumed||!this.meaningfulBlock(s,base.start,base.end))continue;
   const c=candidates.get(base.name);if(!c)continue;
   const envelope=fallbackMath.find(r=>block.start+r.innerStart<=base.start&&block.start+r.innerEnd>=base.end);
   if(envelope){
    const start=block.start+envelope.start,end=block.start+envelope.end;if(start<consumed)continue;
    consumed=end;
    if(comments.some(span=>span.start<envelope.end&&span.end>envelope.start))continue;
    const raw=block.source.slice(envelope.start,envelope.end),inner=block.source.slice(envelope.innerStart,envelope.innerEnd);
    // Read-only math envelopes must use the same independently verified
    // display-only registry as canonical formula atoms. No source/writeback
    // permissions are derived from this projection.
    const localProjected=this.host.projectDisplayMath?.(s.ctx,block,inner)??projectDisplayMacros(inner,block.displayMacros,true),projected=this.project(s.ctx,localProjected,true);
    const sourceStart=visibleOffset(envelope.start),sourceEnd=visibleOffset(envelope.end);
    if(projected===inner||projected.length>12000||visible.slice(sourceStart,sourceEnd)!==raw)continue;
    const segments:InlineMacroSegment[]=[{kind:'math',text:projected}];
    output.push({id:occurrenceId(s.ctx,base),candidateId:candidateId(c),name:base.name,fingerprint:base.fingerprint,start,end,sourceStart,sourceEnd,source:raw,mode:'automatic',sourceSegments:segments,targetSegments:segments,segments,atomIds:[],lockIds:[],mirrorParts:[],atomRewrites:[]});
    continue;
   }
   const rule=active.get(c.name),loc=rule&&base.fingerprint===c.fingerprint?occurrenceAt(s.scan,base.start,rule):undefined;
   const localPreview=autoMacroPreview(s.scan,base),localProven=!!localPreview&&localPreview.kind!=='raw';
   const confirmed=loc?.complete&&loc.end<=block.end&&(!localProven||loc.end===base.end&&loc.source===base.source)?loc:undefined;
   const occ=localProven?base:confirmed??base;
   if(occ.start<consumed||occ.end<=occ.start||occ.end>block.end||occ.source.length>4096||s.ctx.text.slice(occ.start,occ.end)!==occ.source||!this.meaningfulBlock(s,occ.start,occ.end))continue;
   // Do not split surrounding math delimiters. The complete mathematical
   // atom/descriptor uses project() and retains its normal SVG renderer.
   if(block.atoms.some(a=>a.kind==='math'&&a.start<=occ.start&&a.end>=occ.end))continue;
   const localStart=occ.start-block.start,localEnd=occ.end-block.start;
   if(comments.some(span=>span.start<localEnd&&span.end>localStart))continue;
   const sourceStart=visibleOffset(localStart),sourceEnd=visibleOffset(localEnd);
   if(visible.slice(sourceStart,sourceEnd)!==occ.source)continue;
   const id=occurrenceId(s.ctx,occ),cid=candidateId(c),located:Located|undefined=confirmed&&rule?{candidate:c,rule,occ,id,candidateId:cid}:undefined;
   let preview=localProven?localPreview:autoMacroPreview(s.scan,occ);
   if((!preview||preview.kind==="raw")&&!rule&&!s.rules.entries.some(e=>e.rule.name===c.name)&&s.ctx.smartEnabled){const smart=s.smartEntries?.find(e=>e.candidate.fingerprint===c.fingerprint&&e.spec&&!e.record?.paused);if(smart?.spec){try{const p=previewMacroOccurrence(occ,validateMacroRule(c,smart.spec));if(p.kind==='text'&&smart.spec.category==='text-format'&&smart.spec.textArgs){preview={...p,segments:smart.spec.textArgs.map(n=>({kind:'text',text:occ.args[n-1],argumentIndex:n,format:smart.record?.decision?.arguments.find(x=>x.index===n)?.format==='none'?undefined:smart.record?.decision?.arguments.find(x=>x.index===n)?.format as 'bold'|'italic'|'code'|'underline'|undefined}))};}else if(p.kind!=="raw"&&p.kind!=="hidden")preview=p;}catch{/* No display authority. */}}}
   // Explicit static mathematical display template is a user-selected preview,
   // but known text/mixed declarations prefer actual independently proven
   // semantics over a generic structure-label card.
   if((!preview||preview.kind==='raw')&&!c.suggestedCategory&&located&&c.defined&&!c.ambiguous&&rule?.category==='math'){
    const rendered=previewMacroOccurrence(occ,rule);if(rendered.kind==='math')preview=rendered;
   }
   const mode:InlineMacroProjection['mode']=preview&&preview.kind!=='raw'?(located?'confirmed':'automatic'):'unsupported';
   const convert=(p:MacroPreview):InlineMacroSegment[]=>{
    if(p.kind==='hidden')return [];
    if(p.segments?.length)return p.segments.map(seg=>({kind:seg.kind==='math'?'math':seg.kind==='reference'?'reference':'text',text:seg.text,...(seg.argumentIndex===undefined?{}:{argument:seg.argumentIndex}),...(seg.format?{format:seg.format}:{}),...(seg.sourceStart===undefined?{}:{sourceStart:seg.sourceStart,sourceEnd:seg.sourceEnd})}));
    return [{kind:p.kind==='math'?'math':p.kind==='raw'?'unsupported':'text',text:p.text}];
   };
   const sourceSegments:InlineMacroSegment[]=mode==='unsupported'?[...(located?.rule.category==='structure'&&located.rule.label?[{kind:'text' as const,text:located.rule.label+' · '}]:[]),{kind:'unsupported',text:occ.source.slice(0,160)}]:convert(preview!);
   // Reject empty/text-too-large projections unless a proven hidden layout.
   if(sourceSegments.some(seg=>typeof seg.text!=='string'||seg.text.length>12000))continue;
   const verified=(arg:number|undefined):string|undefined=>{
    if(s.ctx.previewOnly||!located||arg===undefined||!located.rule.textArgs?.includes(arg))return;
    const value=this.currentArgumentTarget(s,located,arg);
    return isMacroTargetText(value,directionOf(s.ctx))?value:undefined;
   };
   for(const seg of sourceSegments)if(seg.argument!==undefined){s.canonicalTargets.delete(id+':'+seg.argument);s.canonicalSlots.delete(id+':'+seg.argument);}
   // The author may have chosen a local target label for a proven fixed
   // zero-argument declaration. Preserve the real static source presentation
   // on the source side, use the explicit local label on the mirror only.
   const fixedTargetLabel=located&&c.defined&&!c.ambiguous&&occ.args.length===0&&preview?.kind==='text'&&located.rule.label?.trim()&&['text','structure'].includes(located.rule.category)?located.rule.label:undefined;
   const targetSegments:InlineMacroSegment[]=fixedTargetLabel!==undefined?[{kind:'text',text:fixedTargetLabel}]:sourceSegments.map(seg=>seg.kind==='text'&&seg.argument!==undefined&&verified(seg.argument)!==undefined?{...seg,text:verified(seg.argument)!}:seg);
   const parts=[...block.atoms.map(a=>({...a,atom:true as const})),...block.slots.map(slot=>({...slot,atom:false as const}))].filter(p=>p.start<occ.end&&p.end>occ.start).sort((a,b)=>a.start-b.start);
   let at=occ.start,complete=true;
   for(const p of parts){if(p.start!==at||p.end>occ.end||p.text!==s.ctx.text.slice(p.start,p.end)){complete=false;break;}at=p.end;}
   complete=complete&&at===occ.end&&parts.length>0;
   const lockIds=complete&&parts[0].atom&&parts.at(-1)!.atom?parts.filter(p=>p.atom).map(p=>p.id):[];
   const atomIds=complete&&parts.every(p=>p.atom)?lockIds:[];
   const mirrorParts:InlineMacroMirrorPart[]=[];let mirrorValid=lockIds.length>0&&!(mode==='unsupported'&&parts.some(p=>!p.atom));
   const usedSlots=new Set<string>();
   // An unknown complete invocation can be a raw fallback chip when its
   // entire canonical lock sequence is proven (including opaque arg slots).
   if(mirrorValid)for(const seg of fixedTargetLabel!==undefined?targetSegments:sourceSegments){
    if(seg.sourceStart!==undefined&&seg.sourceEnd!==undefined){
     const range={start:seg.sourceStart,end:seg.sourceEnd};
     const covered=parts.filter(p=>p.start<range.end&&p.end>range.start);
     if(seg.kind==='text'&&covered.some(p=>!p.atom)){
      // Rich literal spans may include canonical whitespace locks. Preserve
      // each exact whitespace atom and every translated slot separately;
      // never substitute original prose for a translated gap.
      let cursor=range.start;
      for(const inner of covered){
       if(inner.start!==cursor||inner.end>range.end){mirrorValid=false;break;}
       cursor=inner.end;
       if(inner.atom){
        if(!('kind' in inner)||inner.kind!=='whitespace'||!/^[\s]+$/u.test(inner.text)){mirrorValid=false;break;}
        mirrorParts.push({kind:'text',text:inner.text,...(seg.format?{format:seg.format}:{})});continue;
       }
       const i=parts.indexOf(inner),before=parts[i-1],after=parts[i+1];
       if(!before?.atom||!after?.atom||before.end!==inner.start||after.start!==inner.end||lockIds.indexOf(after.id)!==lockIds.indexOf(before.id)+1){mirrorValid=false;break;}
       usedSlots.add(inner.id);mirrorParts.push({kind:'gap',beforeAtomId:before.id,afterAtomId:after.id,argument:0,...(seg.format?{format:seg.format}:{})});
      }
      if(!mirrorValid||cursor!==range.end){mirrorValid=false;break;}continue;
     }
     if(covered.some(p=>!p.atom)){mirrorValid=false;break;}
    }
    if(seg.kind!=='text'||seg.argument===undefined){mirrorParts.push(seg);continue;}
    const author=located?this.correctionValue(s,located,seg.argument):undefined;
    const range=occ.argRanges?.[seg.argument-1];if(!range?.explicit){const cached=verified(seg.argument);mirrorParts.push(cached!==undefined?{...seg,text:cached}:seg);continue;}
    // Text argument may already be ordinary canonical prose. Preserve the
    // exact translated gap between adjacent protected lock tokens rather than
    // replacing it by original English/Chinese or requesting a duplicate API.
    const inner=parts.filter(p=>p.start<range.end&&p.end>range.start);
    if(!inner.some(p=>!p.atom)){const cached=verified(seg.argument);mirrorParts.push(cached!==undefined?{...seg,text:cached}:seg);continue;}
    if(inner.length!==1||inner[0].atom||inner[0].start!==range.start||inner[0].end!==range.end){mirrorValid=false;break;}
    const i=parts.indexOf(inner[0]),before=parts[i-1],after=parts[i+1];
    if(!before?.atom||!after?.atom||before.end!==range.start||after.start!==range.end||lockIds.indexOf(after.id)!==lockIds.indexOf(before.id)+1){mirrorValid=false;break;}
    usedSlots.add(inner[0].id);const targetKey=id+':'+seg.argument;s.canonicalSlots.add(targetKey);
    if(trusted){const left=canonicalLocks.indexOf(before.id),right=canonicalLocks.indexOf(after.id);
     if(left>=0&&right===left+1){const l=targetLocks[left],r=targetLocks[right],value=canonicalTarget!.slice(l.index!+l[0].length,r.index!).trim();if(isMacroTargetText(value,directionOf(s.ctx)))s.canonicalTargets.set(targetKey,value);}
    }
    // An author correction is exact occurrence-local authority. Otherwise keep
    // the ordinary translated slot rather than substitute a global macro cache.
    if(author!==undefined)mirrorParts.push({...seg,text:author});
    else mirrorParts.push({kind:'gap',beforeAtomId:before.id,afterAtomId:after.id,argument:seg.argument,...(seg.format?{format:seg.format}:{})});
   }
   // Only explicit whole-atom runs are advertised for the mirror. For a
   // wrapper crossing source slots, exact lock order/gap proof is required.
   if(parts.some(p=>!p.atom&&!usedSlots.has(p.id)))mirrorValid=false;
   const provedLocks=mirrorValid?lockIds:[],atomRewrites:InlineMacroProjection['atomRewrites']=[];
   // A single identity wrapper can remove syntax atoms while leaving its
   // existing translated gap untouched if a consumer cannot do run projection.
   if(mirrorValid&&lockIds.length&&mirrorParts.length===1&&mirrorParts[0].kind==='gap'&&mirrorParts[0].argument>0){
    const gap=mirrorParts[0];for(const p of parts)if(p.atom&&(p.end<=occ.argRanges![gap.argument-1].start||p.start>=occ.argRanges![gap.argument-1].end))atomRewrites.push({id:p.id,source:p.text,segments:[]});
   }
   output.push({id,candidateId:cid,name:occ.name,fingerprint:occ.fingerprint,start:occ.start,end:occ.end,sourceStart,sourceEnd,source:occ.source,mode,sourceSegments,targetSegments,segments:sourceSegments,atomIds:mirrorValid?atomIds:[],lockIds:provedLocks,mirrorParts:mirrorValid?mirrorParts:[],atomRewrites});
   consumed=occ.end;
  }
  return output;
 }
 previews(ctx:MacroDocContext|undefined,block:SourceBlock){
  const s=this.ensure(ctx);if(!s||block.uri!==s.ctx.documentUri||!this.meaningfulClaim(s,block))return [];
  return this.allLocations(s,block.start,block.end).slice(0,32).map(x=>{
   const base=s.scan.occurrences.find(o=>o.name===x.occ.name&&o.start===x.occ.start&&o.end===x.occ.end&&o.source===x.occ.source);
   const local=base&&autoMacroPreview(s.scan,base);
   const preview=local&&local.kind!=='raw'?local:previewMacroOccurrence(x.occ,x.rule);
   const selected=x.rule.textArgs??[],plain=selected.filter(n=>isMacroSourceText(x.occ.args[n-1],directionOf(s.ctx)));
   const translated=selected.map(n=>this.currentArgumentTarget(s,x,n)).filter((v):v is string=>typeof v==='string');
   const targets=(s.ctx.previewOnly?[]:deriveMacroEditTargets(s.scan,x.occ,x.rule)).map(t=>{
    const d=s.drafts.drafts.find(d=>this.matchDraft(s,x,t,d)),p=[...this.proposals.values()].find(p=>p.key===s.key&&p.target.id===t.id&&p.revision===s.rules.revision&&p.draftRevision===s.drafts.revision&&p.correctionRevision===s.corrections.revision&&d&&d.text===p.draft.text&&d.mode===p.draft.mode);
    const correction=this.correction(s,x,t),translatedValue=t.kind==='text'?this.currentArgumentTarget(s,x,t.argumentIndex):undefined;
    return {id:t.id,kind:t.kind,argument:t.argumentIndex,value:t.text,localOnly:!this.permitsMacroTranslation(s,x),translatedValue:isMacroTargetText(translatedValue,directionOf(s.ctx))?translatedValue:undefined,translationOrigin:isMacroTargetText(translatedValue,directionOf(s.ctx))?(correction?'author' as const:'model' as const):undefined,draft:d?{value:d.text,mode:d.mode,reason:d.reason}:undefined,proposal:p?{id:p.id,before:t.text,after:p.after}:undefined};
   });
   const coversBlock=!block.editable&&s.ctx.text.slice(block.start,x.occ.start).trim()===''&&s.ctx.text.slice(x.occ.end,block.end).trim()==='';
   return {id:x.id,candidateId:x.candidateId,name:x.rule.name,fingerprint:x.rule.fingerprint,kind:preview.kind,text:preview.text,source:x.occ.source.slice(0,1024),coversBlock,canTranslate:!s.ctx.previewOnly&&this.permitsMacroTranslation(s,x)&&(x.rule.category==='text'||x.rule.category==='text-format')&&plain.length>0&&plain.length===selected.length,translatedText:translated.length===selected.length&&translated.length?translated.join(' · '):undefined,targets};
  });
 }
 private getFresh(ctx:MacroDocContext){const live=this.host.current(ctx.documentUri);if(!live||!sameContext(live,ctx)||!this.safeCtx(live))throw new CompatibilityStale();return live;}
 private translationTarget(s:Cache,located:Located,argumentIndex:number){
  try{this.getFresh(s.ctx);const x=this.locate(s,located.id,located.candidateId,located.candidate.fingerprint);if(!x||!this.permitsMacroTranslation(s,x))return;const argument=x?.occ.args[argumentIndex-1];if(!x||typeof argument!=='string')return;return {candidate:x.candidate,argument,argumentIndex,sourceHash:s.ctx.documentHash,direction:directionOf(s.ctx)};}catch{return;}
 }
 /** Independently derive ownership from the current canonical source map,
  * not whether a webview happened to render a projection. Even a partially
  * intersecting editable slot refuses a redundant macro provider call. */
 private canonicalOwner(s:Cache,x:Located,n:number):SourceBlock|undefined{
  const range=x.occ.argRanges?.[n-1];if(!range?.explicit||range.end<=range.start||s.ctx.text.slice(range.start,range.end)!==x.occ.args[n-1])return;
  return this.canonicalBlocks(s).find(b=>b.editable&&allowsMacroOccurrence(b)&&b.start<=x.occ.start&&b.end>=x.occ.end&&b.slots.some(slot=>slot.start<range.end&&slot.end>range.start));
 }
 private currentArgumentTarget(s:Cache,x:Located,n:number):string|undefined{
  if(!this.permitsMacroTranslation(s,x))return;
  const own=this.canonicalOwner(s,x,n),author=this.correctionValue(s,x,n);if(author!==undefined)return author;
  return own?s.canonicalTargets.get(x.id+':'+n):s.translations.get(x.id+':'+n);
 }
 private async canonicalValue(s:Cache,x:Located,n:number,additionalCurrent?:()=>Promise<boolean>):Promise<{owned:boolean;value?:string}>{
  this.getFresh(s.ctx);const owner=this.canonicalOwner(s,x,n);if(!owner)return {owned:false};
  const revision=s.rules.revision,rules=await this.rules.load(s.scope);this.getFresh(s.ctx);
  if(rules.revision!==revision||!rules.entries.some(e=>e.enabled&&matchingMacroRule(x.candidate,e.rule))||additionalCurrent&&!await additionalCurrent())throw new CompatibilityStale();
  this.getFresh(s.ctx);
  // Actual Studio always supplies this live host callback; legacy standalone
  // tests may instead provide a same-context verified projection beforehand.
  if(this.host.canonicalTarget){const target=this.host.canonicalTarget(s.ctx,owner);this.inlineProjections(s.ctx,owner,target);}
  this.getFresh(s.ctx);
  const value=this.currentArgumentTarget(s,x,n);
  return {owned:true,value:isMacroTargetText(value,directionOf(s.ctx))?value:undefined};
 }
 private async translateOne(s:Cache,x:Located,n:number,signal:AbortSignal,additionalCurrent?:()=>Promise<boolean>){
  if(signal.aborted)throw new CompatibilityStale();
  if(!this.permitsMacroTranslation(s,x))throw new CompatibilityInput();
  const canonical=await this.canonicalValue(s,x,n,additionalCurrent);
  if(canonical.owned){if(signal.aborted||!canonical.value)throw new CompatibilityOrdinarySlot();return canonical.value;}

  const value=await translateMacroPreview({explicit:true,scopeHash:s.scope,expectedRevision:s.rules.revision,signal,direction:directionOf(s.ctx)},this.rules,()=>this.translationTarget(s,x,n),input=>this.host.translate(s.ctx,input.text,input.key,signal,input.validate,async()=>await input.isCurrent()&&(!additionalCurrent||await additionalCurrent())));
  this.getFresh(s.ctx);
  // Identical approved argument text shares this context-free cache value.
  const text=x.occ.args[n-1];for(const candidate of this.allLocations(s))for(const index of candidate.rule.textArgs??[])if(candidate.occ.args[index-1]===text)s.translations.set(candidate.id+':'+index,value);
  return value;
 }
 private async draftCurrent(s:Cache,x:Located,draft:MacroEditDraft,ruleRevision:number,draftRevision:number,correctionRevision:number){
  try{this.getFresh(s.ctx);const [r,d,c]=await Promise.all([this.rules.load(s.scope),this.drafts.load(s.scope,s.documentKey),this.corrections.load(s.scope,s.documentKey)]);this.getFresh(s.ctx);
   return r.revision===ruleRevision&&d.revision===draftRevision&&c.revision===correctionRevision&&r.entries.some(e=>e.enabled&&matchingMacroRule(x.candidate,e.rule))&&d.drafts.some(v=>sameMacroDraftBinding(v,draft)&&v.text===draft.text&&v.mode===draft.mode);
  }catch{return false;}
 }
 private response(msg:any,ok:boolean,message:string):MacroCompatibilityResult{return {type:'macroCompatibilityResult',ok,message,action:typeof msg?.action==='string'?msg.action:'',documentUri:typeof msg?.documentUri==='string'?msg.documentUri:'',direction:storedDirection(msg?.direction),candidateId:typeof msg?.candidateId==='string'?msg.candidateId:undefined,occurrenceId:typeof msg?.occurrenceId==='string'?msg.occurrenceId:undefined};}
 handle(msg:any):Promise<MacroCompatibilityResult>{if(msg?.type==='macroCompatibilityAction'&&msg.action==='cancel'){const r=this.running;if(r&&r.ctx.documentUri===msg.documentUri&&r.ctx.documentHash===msg.documentHash&&r.ctx.sessionEpoch===msg.sessionEpoch&&directionOf(r.ctx)===storedDirection(msg.direction)){r.signal.abort();return Promise.resolve(this.response(msg,true,'已取消请求；草稿仍保留。'));}return Promise.resolve(this.response(msg,false,'当前没有可取消的兼容请求。'));}const key=typeof msg?.documentUri==='string'?msg.documentUri:'';this.pendingMessages.set(key,(this.pendingMessages.get(key)??0)+1);const work=this.queue.catch(()=>{}).then(()=>this.dispatch(msg)).finally(()=>{const n=(this.pendingMessages.get(key)??1)-1;if(n>0)this.pendingMessages.set(key,n);else this.pendingMessages.delete(key);});this.queue=work;return work;}
 private async dispatch(msg:any):Promise<MacroCompatibilityResult>{
  const response=(ok:boolean,message:string)=>this.response(msg,ok,message);
  let s:Cache|undefined,request:AbortController|undefined;
  try{
   if(this.disposed||!msg||typeof msg!=='object'||msg.type!=='macroCompatibilityAction'||typeof msg.documentUri!=='string'||typeof msg.action!=='string')throw new CompatibilityInput();
   const ctx=this.host.current(msg.documentUri);if(!ctx||ctx.previewOnly||ctx.documentHash!==msg.documentHash||ctx.sessionEpoch!==msg.sessionEpoch||storedDirection(msg.direction)!==storedDirection(ctx.direction)||!this.safeCtx(ctx))throw new CompatibilityStale();
   s=this.ensure(ctx);if(!s)throw new CompatibilityStale();await this.reload(s);this.getFresh(ctx);if(s.error)throw new CompatibilityInput();
   if(msg.revision!==s.rules.revision)throw new CompatibilityStale();
   if(['smartPause','smartResume','smartClear'].includes(msg.action)){
    const e=s.smartEntries?.find(x=>candidateId(x.candidate)===msg.candidateId);if(!e)throw new CompatibilityInput();
    s.smartSignal?.abort();const r=await this.smartStore.load(s.scope,e.key);this.getFresh(ctx);
    const kind=msg.action==='smartPause'?'pause':msg.action==='smartResume'?'resume':'clear';
    if(!await this.smartStore.append(s.scope,e.key,r.revision,kind))throw new CompatibilityStale();
    await s.smartWork;await this.smartRefresh(s);return response(true,'Local display preference saved.');
   }
   if(msg.action==='discardDraft'&&typeof msg.draftId==='string'){
    if(!s.drafts.drafts.some(d=>d.targetKey===msg.draftId))throw new CompatibilityInput();
    s.drafts=await this.drafts.discard(s.scope,s.documentKey,s.drafts.revision,msg.draftId);for(const [id,p] of this.proposals)if(p.target.id===msg.draftId)this.proposals.delete(id);this.host.notify();return response(true,'已放弃此宏参数草稿，未修改原文。');
   }
   if(msg.action==='confirmSafeBatch'||msg.action==='confirmRecommended'){
    const available=this.recommended(s).slice(0,64);
    const requested=msg.action==='confirmRecommended'?[msg.candidateId]:msg.candidateIds===undefined?available.map(r=>candidateId(r.candidate)):msg.candidateIds;
    if(!Array.isArray(requested)||requested.length<1||requested.length>64||new Set(requested).size!==requested.length||requested.some(id=>typeof id!=='string'))throw new CompatibilityInput();
    const selected=requested.map(id=>available.find(r=>candidateId(r.candidate)===id));
    if(selected.some(r=>!r)||msg.action==='confirmRecommended'&&selected[0]?.candidate.fingerprint!==msg.fingerprint)throw new CompatibilityStale();
    // Entire selection independently prevalidated before the first write.
    for(const r of selected)validateMacroRule(r!.candidate,r!.spec);
    let saved=0,expected=s.rules.revision;
    try{
     for(const r of selected){this.getFresh(ctx);if(s.rules.revision!==expected)throw new CompatibilityStale();const next=await this.rules.confirm(s.scope,expected,r!.candidate,r!.spec);saved++;if(next.revision!==expected+1)throw new CompatibilityStale();expected=next.revision;s.rules=next;}
    }catch(e){this.rulesChanged(s);await this.reload(s);return response(false,'已确认 '+saved+' / '+selected.length+' 个安全建议；源文或规则版本已变化，请刷新后确认剩余项。');}
    this.rulesChanged(s);return response(true,'已确认 '+saved+' 个安全建议，原稿未修改。');
   }
   const candidate=s.scan.candidates.find(c=>candidateId(c)===msg.candidateId&&c.fingerprint===msg.fingerprint);
   const removed=s.rules.entries.find(e=>candidateId(e.rule)===msg.candidateId&&e.rule.fingerprint===msg.fingerprint&&!s!.scan.candidates.some(c=>c.name===e.rule.name));
   const name=candidate?.name??removed?.rule.name;if(!name)throw new CompatibilityStale();
   if(msg.action==='confirm'){
    if(!candidate||!(this.meaningfulUseCounts(s).get(candidate.name)??0)||!msg.spec||typeof msg.spec!=='object')throw new CompatibilityInput();
    s.rules=await this.rules.confirm(s.scope,s.rules.revision,candidate,msg.spec as MacroRuleSpec);this.rulesChanged(s);return response(true,'已确认本项目的兼容规则。源码和翻译记录保持不变。');
   }
   if(msg.action==='disable'||msg.action==='enable'||msg.action==='undo'){
    if(msg.action==='enable'&&(!candidate||!s.rules.entries.some(e=>matchingMacroRule(candidate,e.rule))))throw new CompatibilityStale();
    s.rules=msg.action==='undo'?await this.rules.undo(s.scope,s.rules.revision,name):await this.rules.setEnabled(s.scope,s.rules.revision,name,msg.action==='enable');this.rulesChanged(s);return response(true,'兼容规则已更新，未改动 LaTeX。');
   }
   const x=this.locate(s,msg.occurrenceId,msg.candidateId,msg.fingerprint);if(!x)throw new CompatibilityStale();
   if(msg.action==='translatePreview'){
    if(!this.permitsMacroTranslation(s,x))throw new CompatibilityInput();
    const selected=x.rule.textArgs??[];if(!selected.length||!selected.every(n=>isMacroSourceText(x.occ.args[n-1],directionOf(ctx))))throw new CompatibilityInput();
    request=new AbortController();this.running={ctx,signal:request};
    // Preflight all owned slots before any separate macro request so a
    // multi-argument action never incurs a partial redundant lookup.
    for(const n of selected){const local=await this.canonicalValue(s,x,n);if(local.owned&&!local.value)throw new CompatibilityOrdinarySlot();}
    for(const n of selected)await this.translateOne(s,x,n,request.signal);this.host.notify();return response(true,'已更新只读中文预览，未改动英文原文。');
   }
   const target=deriveMacroEditTargets(s.scan,x.occ,x.rule).find(t=>t.id===msg.targetId);if(!target)throw new CompatibilityStale();
   if(msg.action==='saveTranslationCorrection'||msg.action==='discardTranslationCorrection'){
    if(!this.permitsMacroTranslation(s,x))throw new CompatibilityInput();
    if(msg.correctionRevision!==s.corrections.revision)throw new CompatibilityStale();
    // This explicit operation only changes a document-local target translation.
    // Never route it through the provider, global translation memory or source edit.
    if(target.kind!=='text'||!isMacroSourceText(target.text,directionOf(ctx)))throw new CompatibilityInput();
    const rules=await this.rules.load(s.scope);this.getFresh(ctx);
    if(rules.revision!==s.rules.revision||!rules.entries.some(e=>e.enabled&&matchingMacroRule(x.candidate,e.rule)))throw new CompatibilityStale();
    if(msg.action==='saveTranslationCorrection'){
     if(!isMacroTargetText(msg.value,directionOf(ctx)))throw new CompatibilityInput();
     const value=this.draftBinding(s,x,target,msg.value,'chinese');
     s.corrections=await this.corrections.save(s.scope,s.documentKey,s.corrections.revision,value);
     // Retire only a same-value, same-binding target-mode draft. A concurrent
     // edit or unrelated raw draft is never deleted.
     const d=s.drafts.drafts.find(d=>this.matchDraft(s!,x,target,d)&&d.mode==='chinese'&&d.text===value.text);
     if(d)try{s.drafts=await this.drafts.discard(s.scope,s.documentKey,s.drafts.revision,target.id);}catch{}
    }else{
     if(!this.correction(s,x,target))throw new CompatibilityStale();
     s.corrections=await this.corrections.discard(s.scope,s.documentKey,s.corrections.revision,target.id);
    }
    for(const [id,p] of this.proposals)if(p.key===s.key)this.proposals.delete(id);
    this.host.notify();return response(true,msg.action==='saveTranslationCorrection'?'已仅保存人工译文；原文未修改，未调用模型。':'已移除针对本参数的人工译文，原文和模型缓存未修改。');
   }
   if(msg.action==='discardDraft'){
    if(!s.drafts.drafts.some(d=>this.matchDraft(s!,x,target,d)))throw new CompatibilityStale();s.drafts=await this.drafts.discard(s.scope,s.documentKey,s.drafts.revision,target.id);for(const [id,p] of this.proposals)if(p.target.id===target.id)this.proposals.delete(id);this.host.notify();return response(true,'已放弃该草稿。');
   }
   if(msg.action==='editPreview'){
    if(!validValue(msg.value)||!['raw','chinese'].includes(msg.mode)||msg.mode==='chinese'&&(target.kind!=='text'||!this.permitsMacroTranslation(s,x)))throw new CompatibilityInput();
    for(const [id,p] of this.proposals)if(p.target.id===target.id)this.proposals.delete(id);
    const draft=this.draftBinding(s,x,target,msg.value,msg.mode);s.drafts=await this.drafts.save(s.scope,s.documentKey,s.drafts.revision,draft);const ruleRevision=s.rules.revision,draftRevision=s.drafts.revision,correctionRevision=s.corrections.revision;this.host.notify();
    const currentDraft=()=>this.draftCurrent(s!,x,draft,ruleRevision,draftRevision,correctionRevision);
    try{
     let after=draft.text;
     if(draft.mode==='chinese'){
      if(!isMacroTargetText(draft.text,directionOf(ctx))||!isMacroSourceText(target.text,directionOf(ctx))||!x.rule.textArgs?.includes(target.argumentIndex))throw new CompatibilityInput();
      request=new AbortController();this.running={ctx,signal:request};const canonical=await this.canonicalValue(s,x,target.argumentIndex,currentDraft);
      if(canonical.owned&&!canonical.value)throw new CompatibilityOrdinarySlot();
      const cached=canonical.value??this.currentArgumentTarget(s,x,target.argumentIndex);
      const beforeChinese=isMacroTargetText(cached,directionOf(ctx))?cached:await this.translateOne(s,x,target.argumentIndex,request.signal,currentDraft);
      if(!isMacroTargetText(beforeChinese,directionOf(ctx)))throw new CompatibilityInput();
      const isCurrent=async()=>!request!.signal.aborted&&await currentDraft();
      after=await this.host.revise(ctx,target.text,beforeChinese,draft.text,request.signal,isCurrent);if(!isMacroSourceText(after,directionOf(ctx)))throw new CompatibilityInput();
     }
     if(!await currentDraft())throw new CompatibilityStale();const live=this.getFresh(ctx);
     const validated=validateMacroArgumentEdit(live.text,live.declarationContext,target,after);
     if(!validated.edits.length){s.drafts=await this.drafts.discard(s.scope,s.documentKey,s.drafts.revision,target.id);this.host.notify();return response(true,'参数内容没有变化，无须写回。');}
     const proposal:EditProposal={id:randomUUID(),key:s.key,scope:s.scope,revision:ruleRevision,draftRevision,correctionRevision,occurrenceId:x.id,target,draft,after};this.proposals.set(proposal.id,proposal);this.host.notify();return response(true,'请核对参数修改前后内容；确认后才写回。');
    }catch(e){try{s.drafts=await this.drafts.save(s.scope,s.documentKey,draftRevision,{...draft,reason:e instanceof CompatibilityStale?'stale':'failed'});}catch{}this.host.notify();return response(false,e instanceof CompatibilityOrdinarySlot?ordinarySlotNotice+' 草稿已保留。':offlineMockNoResult(e)?mockNoResultNotice+' 草稿已保留。':'无法生成安全的参数修改建议，草稿已保留，原文未修改。');}
   }
   if(msg.action==='applyEdit'){
    const p=typeof msg.proposalId==='string'?this.proposals.get(msg.proposalId):undefined;
    if(!p||p.draft.mode==='chinese'&&!this.permitsMacroTranslation(s,x)||p.key!==s.key||p.revision!==s.rules.revision||p.draftRevision!==s.drafts.revision||p.correctionRevision!==s.corrections.revision||p.occurrenceId!==x.id||p.target.id!==target.id||!s.drafts.drafts.some(d=>this.matchDraft(s!,x,target,d)&&d.text===p.draft.text&&d.mode===p.draft.mode))throw new CompatibilityStale();
    const applied=await this.host.apply(ctx,current=>{try{const live=this.getFresh(ctx);if(live.text!==current||current!==ctx.text)return;const validated=validateMacroArgumentEdit(current,live.declarationContext,target,p.after);if(validated.edits.length!==1)return;return validated.edits[0];}catch{return;}},()=>this.draftCurrent(s!,x,p.draft,p.revision,p.draftRevision,p.correctionRevision));
    this.proposals.delete(p.id);
    if(!applied){try{s.drafts=await this.drafts.save(s.scope,s.documentKey,p.draftRevision,{...p.draft,reason:'stale'});}catch{}this.host.notify();return response(false,'无法确认精确写回结果；草稿仍保留，请核对英文原文与当前参数位置。');}
    try{s.drafts=await this.drafts.discard(s.scope,s.documentKey,p.draftRevision,target.id);}catch{/* Do not erase an asynchronously changed draft. */}
    this.host.notify();return response(true,'已精确写回此参数，原始宏壳及其他参数不变。可使用 VS Code 撤销。');
   }
   throw new CompatibilityInput();
  }catch(e){if(s){await this.reload(s);this.host.notify();}return response(false,e instanceof CompatibilityOrdinarySlot?ordinarySlotNotice:offlineMockNoResult(e)?mockNoResultNotice:e instanceof CompatibilityStale||e instanceof MacroRuleConflict?'文档、宏声明或规则已变化，请重新核对；没有执行写回。':'此操作无法安全验证。请检查声明、参数形式或兼容规则；没有执行写回。');}
  finally{if(request&&this.running?.signal===request)this.running=undefined;}
 }
 /** Direction switching must never reinterpret a pending draft or active request.
  * Errors/stale contexts fail closed; both direction journals stay durable. */
 async hasPendingDrafts(ctx:MacroDocContext):Promise<boolean>{
  if(!this.safeCtx(ctx))return true;
  if(ctx.previewOnly)return false; // No mutation/job can originate from this context.
  const pending=()=>!!this.pendingMessages.get(ctx.documentUri)||this.running?.ctx.documentUri===ctx.documentUri||[...this.proposals.values()].some(p=>p.key===this.contextKey(ctx));
  if(pending())return true;
  try{
   const current=this.host.current(ctx.documentUri);if(!current||!sameContext(current,ctx))return true;
   const durable=await this.drafts.load(macroScopeHash(ctx.projectIdentity),documentKey(ctx));
   const after=this.host.current(ctx.documentUri);
   return !after||!sameContext(after,ctx)||pending()||durable.drafts.length>0;
  }catch{return true;}
 }
 private rulesChanged(s:Cache){for(const c of this.cache.values())if(c.scope===s.scope){c.translations.clear();c.canonicalTargets.clear();c.canonicalSlots.clear();c.locations=undefined;c.recommendations=undefined;c.hydratedRevision=undefined;if(c!==s){c.updated=0;void this.reload(c);}}for(const [id,p] of this.proposals)if(p.scope===s.scope)this.proposals.delete(id);void this.hydrateTranslations(s);this.host.notify();}
 dispose(){this.disposed=true;this.running?.signal.abort();for(const s of this.cache.values())s.smartSignal?.abort();this.cache.clear();this.proposals.clear();}
}
