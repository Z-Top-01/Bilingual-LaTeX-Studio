import * as vscode from 'vscode';
import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import { randomUUID } from 'node:crypto';
import { parseSource,modelText,hashText,SourceBlock } from '../core/sourcemap';
import { isNonReadingSource,isPreambleReadingMetadata } from '../core/reading';
import { allowsMacroOccurrence } from '../core/macroReading';
import { stripLatexComments,extractLatexComments } from '../core/comment';
import { projectDisplayMacros } from '../core/macros';
import { algorithmViews,type AlgorithmView } from '../core/algorithm';
import { parseCompiledReferences,MAX_AUX_BYTES,type CompiledReferences } from '../core/references';
import { validateRevision } from '../core/safety';
import { inlineTargets,validateInlineRevision,validateExplicitRichEdit,isExplicitRichParagraph,type InlineEdit } from '../core/inlineEdit';
import { formulaTargets,validateFormulaEdit } from '../core/formula';
import { tableViews,validateTableCellEdit } from '../core/table';
import { validateInsertParagraph,validateDeleteParagraph } from '../core/structure';
import { createProvider,ProviderConfig,TranslationProvider,RevisionResult,ProviderError,formatSegmentDiagnostic,revisionModelInput,createProseModelInput,removeSourceCommentsFromMirrorText,isDirectionallyValidTranslation } from '../core/provider';
import { cacheKey } from '../core/cache';
import { storedDirection,type TranslationDirection } from '../core/direction';
import { bindDraft, intactDraft, matchesBase, matchesResearch, researchBinding, sourceMapHash,bindCommitted,matchesCommitted } from './draftIdentity';
import { LocalStore,StoredDraft,StoredOperation,CommittedTranslation } from './store';
import {createManualTranslation,matchesManualTranslation,rebindManualTranslation,retireManualTranslation,manualTranslationPreview,type ManualTranslationRecord} from './manualTranslation';
import { secretForEndpoint } from './secrets';
import { EndpointConsent,endpointIdentity,endpointConsentId } from './endpointConsent';
import { SmartMacroConsent,type SmartConsentState } from './smartMacroConsent';
import { validateSmartMacroItems,validateSmartMacroDecisions,type SmartMacroItem,type SmartMacroDecision } from '../core/smartMacro';
declare const __BLS_TEST_BUILD__:boolean;
import { PersistentTranslationMemory } from './translationMemory';
import { GlobalTranslationLimiter,type LimiterStatus } from './translationLimiter';
import { LegacyTranslationArchive } from './legacyTranslations';
import { figureView,graphicsContext,type FigureView } from '../core/figures';
import { FigureAssetResolver,type ResolvedGraphic } from './figureAssets';
import { getStudioHtml } from '../webview';
import { Diagnostics } from './diagnostics';
import { revisionFragments,inverseRevision,validTerm,type ResearchRevision } from './researchState';
import { planSentences,resolveSentenceTranslation,OfflineTranslationMiss } from '../core/sentence';
import { UsageStore } from './usage';
import { mergeRevision } from '../core/merge';
import { lintLatex } from '../core/lint';
import { checkScientificConsistency } from '../core/consistency';
import { loadProject,type ProjectSnapshot } from '../core/project';
import { compareProjects } from '../core/versionCompare';
import { buildResearchIndex,lookupResearch } from '../core/researchIndex';
import { writeBilingualHtml,writeBilingualPdf,type ExportRow } from './export';
import { MacroCompatibilityController,type MacroDocContext } from './macroCompatibilityController';
type Status='idle'|'translating'|'synced'|'draft'|'revising'|'review'|'applying'|'conflict'|'failed'|'readonly';
type Proposal={explicitRich?:boolean;refreshAfter?:boolean;atomEdits?:InlineEdit[];operationType:'revise'|'insert'|'delete'|'formula'|'table';formulaId?:string;tableId?:string;cellId?:string;newEnglish?:string;operationId:string;summary:string;englishBefore:string;englishAfter:string;uncertain:boolean;changes:RevisionResult['changes'];baseHash:string;revision:number;draft:string};
type Mirror={manualConflict?:boolean;manualRecord?:ManualTranslationRecord;manualCorrection?:boolean;translationStale?:boolean;retainedMirrorText?:string;retainedMirrorCompatible?:boolean;syncingStale?:boolean;correctionPending?:boolean;direction:TranslationDirection;unverified?:boolean;historicalAuthorConflict?:boolean;retainedAuthorText?:string;historicalRefresh?:boolean;mergeCandidate?:Proposal;id:string;source:SourceBlock;chinese:string;translationOrigin?:'mock'|'openai'|'author';autoTracked?:boolean;status:Status;reason?:string;draft?:StoredDraft;proposal?:Proposal;request?:AbortController;orphan?:boolean};
type FigurePreview={signature:string;view:FigureView;images:ResolvedGraphic[];pending:boolean};
type State={sourceEditPolicy:'sync'|'keep';policyTransition?:boolean;refreshTransition?:boolean;manualRecoveryPending?:boolean;direction:TranslationDirection;directionRequiresChoice:boolean;directionCacheOnly:boolean;directionTransition?:boolean;uri:string;doc:vscode.TextDocument;text:string;version:number;incarnation:string;blocks:Mirror[];diskHash?:string;diskConflict:boolean;diskPending?:boolean;initializing?:boolean;ready?:Promise<void>;diskEpoch?:number;timer?:NodeJS.Timeout;notice?:string;translationPaused?:string;urgentBlocks?:Set<string>;references?:CompiledReferences;referenceVersion?:string;referenceEpoch?:number;partialMode?:boolean;viewportMode?:boolean;figurePreviews?:Map<string,FigurePreview>;commit?:{id:string;blockId:string;afterHash:string;targetStart:number;targetEnd:number;targetKind:string}};
type Delta={rangeOffset:number;rangeLength:number;text:string};
type TranslationTask={direction:TranslationDirection;state:State;blockId:string;hash:string;refreshId?:string;priority:number};
type ActiveTranslation={controller:AbortController;groupKey:string;generation:number;dispatched:boolean;attempts:number;resultReady:boolean};
type ReadingProjection={comments:string[];source:string;displaySource:string;atoms:Array<{id:string;text:string;displayText:string;kind:string;start:number;end:number;nativeTerminator?:string}>;sourceMathProjections:Array<{sourceStart:number;sourceEnd:number;source:string;displayText:string}>;algorithms:AlgorithmView[]};
// The webview may propose raw values, never ranges. Keep a bounded, exact,
// independently versioned list; the core validator re-derives every target.
function normalizedInlineEdits(value:unknown):InlineEdit[]|undefined{
  if(value===undefined)return [];
  if(!Array.isArray(value)||value.length>250)return;
  const seen=new Set<string>(),out:InlineEdit[]=[];let total=0;
  for(const item of value){
    if(!item||typeof item!=='object'||typeof item.id!=='string'||!/^a[1-9]\d{0,5}$/.test(item.id)||seen.has(item.id)||typeof item.text!=='string'||item.text.length>16384||(total+=item.text.length)>100000)return;
    seen.add(item.id);out.push({id:item.id,text:item.text});
  }
  return out.sort((a,b)=>a.id.localeCompare(b.id));
}
const sameInlineEdits=(a:InlineEdit[]|undefined,b:InlineEdit[]|undefined)=>JSON.stringify(a??[])===JSON.stringify(b??[]);
const tokenRx=/\[\[LOCK_[A-Za-z0-9_-]+\]\]/g;
const atomsPreserved=(a:string,b:string)=>JSON.stringify(a.match(tokenRx)||[])===JSON.stringify(b.match(tokenRx)||[]);
const numOrClaim=/\b(?:not|never|only|significantly|statistically|at least|at most|up to|may|might|must|always|increase|decrease|reduce|greater|less|higher|lower|outperform|because|causes?|prove)\b/i;
const directionOf=(value:unknown):TranslationDirection|undefined=>storedDirection(value);
const directionMatches=(s:State,d:unknown)=>directionOf(d)===s.direction;
const validTarget=(input:ReturnType<StudioController['translationInput']>,value:string)=>!!value.trim()&&atomsPreserved(input.text,value)&&(input.direction!=='zh-to-en'||isDirectionallyValidTranslation(input,value));
const hasHanProse=(blocks:readonly SourceBlock[])=>blocks.some(b=>b.editable&&b.slots.some(x=>/\p{Script=Han}/u.test(x.text)));
const allowedSource=(doc:vscode.TextDocument)=>doc.uri.scheme==='file'&&/\.tex$/i.test(doc.uri.fsPath)&&!doc.isUntitled;
const safeError=(e:unknown)=>e instanceof Error?e.message:'操作未完成';
const connectionFailure=(e:unknown)=>e instanceof ProviderError&&(['CONFIG','NETWORK','TIMEOUT'].includes(e.code)||(e.code==='HTTP'&&([400,401,403,404,429].includes(e.status??0)||(e.status??0)>=500)));
const textSizeLimit=1500000;
// VS Code normalizes the editor buffer to document.eol even for mixed-EOL
// files. Compare clean-buffer semantics without writing or changing disk bytes.
const editorEol=(disk:string,doc:vscode.TextDocument)=>disk.replace(/\r\n|\n|\r/gu,doc.eol===vscode.EndOfLine.CRLF?'\r\n':'\n');
function spanAfter(s:number,e:number,changes:readonly Delta[],allowInside:boolean):{start:number,end:number,touched:boolean}|undefined{
  let start=s,end=e,touched=false;
  for(const d of [...changes].sort((a,b)=>a.rangeOffset-b.rangeOffset)){
    const a=d.rangeOffset,b=a+d.rangeLength,dd=d.text.length-d.rangeLength;
    if(b<=s&&!(a===s&&b===s)){start+=dd;end+=dd;continue;}
    if(a>=e&&!(a===e&&b===e))continue;
    // Boundary edits are ambiguous; never let them impersonate a known old block.
    if(!allowInside||a<=s||b>=e)return undefined;
    end+=dd;touched=true;
  }
  return {start,end,touched};
}
function sourceOfDraft(d:StoredDraft):SourceBlock {
  return {id:d.id,kind:d.kind,uri:d.uri,start:d.sourceStart,end:d.sourceEnd,source:d.source,rawHash:d.baseHash,slots:[],atoms:[],editable:false,reason:'原始段落无法唯一定位'};
}
export class StudioController implements vscode.Disposable {
  readonly store:LocalStore;
  private readonly memory:PersistentTranslationMemory;
  private readonly legacyTranslations:LegacyTranslationArchive;
  private readonly figureAssets:FigureAssetResolver;
  private readonly files=new Map<string,State>();
  private readonly subscriptions:vscode.Disposable[]=[];
  private activeUri?:string;
  private panel?:vscode.WebviewPanel;
  private projectRoot?:string;
  private projectFiles:Array<{uri:string,label:string}>=[];
  private projectSnapshot?:ProjectSnapshot;
  private continuous=false;
  private projectEpoch=0;
  private projectIntent=0;
  private visibleBlocks=new Set<string>();
  private readonly researchTargets=new Map<string,{uri:string,start:number,end:number,hash:string}>();
  private readonly usage:UsageStore;
  private researchBusy=false;
  private selectedBlockId?:string;
  private mode:'confirm'|'auto'='confirm';
  private testProvider?:TranslationProvider;
  private providerOverride?:ProviderConfig;
  private started=false;
  private initWork?:Promise<void>;
  private disposed=false;
  private providerRefreshTimer?:NodeJS.Timeout;
  private providerGeneration=0;
  private translationQueue:TranslationTask[]=[];
  private readonly activeTranslations=new Map<TranslationTask,ActiveTranslation>();
  private readonly activeKeys=new Set<string>();
  private readingProjections=new WeakMap<SourceBlock,ReadingProjection>();
  private readonly compatibility:MacroCompatibilityController;
  private readonly compatibilityJobs=new Map<AbortController,string>();
  private readonly smartConsent:SmartMacroConsent;
  private smartGrant?:SmartConsentState;
  private smartConsentWork?:Promise<void>;
  private smartConsentCheckedAt=0;
  private smartError?:string;
  private readonly smartJobs=new Map<AbortController,string>();
  private compatibilityContextHash=new WeakMap<ProjectSnapshot,string>();
  private compatibilityContexts=new WeakMap<State,MacroDocContext>();
  private readonly translationLimiter:GlobalTranslationLimiter;
  private limiterState?:LimiterStatus;
  private limiterConfigWork:Promise<void>=Promise.resolve();
  private limiterStatusPending=false;
  private progressPoll?:NodeJS.Timeout;
  private translationSnapshotTimer?:NodeJS.Timeout;
  private pumping=false;
  private commitQueue=Promise.resolve();
  private sessionEpoch=0;
  constructor(readonly context:vscode.ExtensionContext,private readonly diagnostics?:Diagnostics){
    this.store=new LocalStore(path.join((context.storageUri??context.globalStorageUri).fsPath,'bilingual-studio'));
    this.memory=new PersistentTranslationMemory(context.globalStorageUri.fsPath);
    this.usage=new UsageStore(context.globalStorageUri.fsPath);
    this.smartConsent=new SmartMacroConsent(context.globalStorageUri.fsPath);
    this.translationLimiter=new GlobalTranslationLimiter(context.globalStorageUri.fsPath);
    this.compatibility=new MacroCompatibilityController(context.globalStorageUri.fsPath,{
      current:uri=>this.compatibilityCurrent(uri),
      canonicalTarget:(ctx,block)=>this.compatibilityCanonicalTarget(ctx,block),
      projectDisplayMath:(_ctx,block,text)=>projectDisplayMacros(text,this.effectiveDisplayMacros(block),true),
      classify:(ctx,items,signal,isCurrent)=>this.classifySmartMacros(ctx,items,signal,isCurrent),
      notify:()=>{this.readingProjections=new WeakMap();this.sendSnapshot();},
      lookupTranslation:(ctx,text,key,validate)=>this.compatibilityLookupTranslation(ctx,text,key,validate),
      translate:(ctx,text,key,signal,validate,isCurrent?:()=>Promise<boolean>)=>this.compatibilityTranslate(ctx,text,key,signal,validate,isCurrent),
      revise:(ctx,beforeEnglish,beforeChinese,afterChinese,signal,isCurrent?:()=>Promise<boolean>)=>this.compatibilityRevise(ctx,beforeEnglish,beforeChinese,afterChinese,signal,isCurrent),
      apply:(ctx,validate,isCurrent?:()=>Promise<boolean>)=>this.compatibilityApply(ctx,validate,isCurrent??(()=>Promise.resolve(false))),
    });
    this.legacyTranslations=new LegacyTranslationArchive(context.globalStorageUri.fsPath,context.storageUri?.fsPath);
    this.figureAssets=new FigureAssetResolver(context.globalStorageUri.fsPath);
    // Public edition always starts in confirmation mode.
    this.subscriptions.push(this.staticDiagnostics,vscode.workspace.onDidChangeTextDocument(event=>{
      if(event.contentChanges.length===0)return;this.abortCompatibility(event.document.uri.toString());this.invalidateProjectDisplay(event.document.uri.toString());
      const s=this.files.get(event.document.uri.toString());if(!s)return;
      this.reconcile(s,event.document,event.contentChanges);
      // VS Code also emits this event when it reloads a clean file changed by
      // an external editor. Verify the corresponding disk state first.
      if(!event.document.isDirty)void this.diskChanged(event.document.uri);
      else this.schedule(s);
    }),vscode.workspace.onDidSaveTextDocument(doc=>{
      const s=this.files.get(doc.uri.toString());if(!s)return;
      s.diskEpoch=(s.diskEpoch??0)+1;
      s.diskHash=hashText(doc.getText());s.diskConflict=false;s.diskPending=false;
      if(s.notice?.startsWith('磁盘')||s.notice?.startsWith('已安全回写'))s.notice=undefined;
      this.reconcile(s,doc);
      // Ctrl+S is the user's explicit synchronization boundary: cancel the
      // editing debounce and immediately submit only unsynced changed blocks.
      this.flushTranslations(s);void this.updateReferences(s);if(s.sourceEditPolicy==='keep'||this.store.manualTranslations(s.uri,s.direction).length)void this.persist(false);this.sendSnapshot();
    }),vscode.workspace.onDidCloseTextDocument(doc=>{
      this.abortCompatibility(doc.uri.toString());
      const s=this.files.get(doc.uri.toString());if(!s)return;
      s.diskEpoch=(s.diskEpoch??0)+1;if(s.timer){clearTimeout(s.timer);s.timer=undefined;}
      this.translationQueue=this.translationQueue.filter(q=>q.state!==s);
      for(const b of s.blocks){b.request?.abort();if(b.draft){b.status='conflict';b.reason='英文文件已关闭，重新打开后核对草稿';}}
      s.notice='源文档已关闭；已保留译文草稿。';this.staticDiagnostics.delete(doc.uri);this.sendSnapshot();
    }),vscode.window.onDidChangeTextEditorSelection(e=>{
      const s=this.files.get(e.textEditor.document.uri.toString());if(!s||s.uri!==this.activeUri&&!this.continuous)return;
      const offset=s.doc.offsetAt(e.selections[0].active);
      const b=s.blocks.find(x=>!x.orphan&&x.source.start<=offset&&offset<=x.source.end);
      if(b&&this.selectedBlockId!==b.id){this.selectedBlockId=b.id;void this.panel?.webview.postMessage({type:'reveal',blockId:b.id});void this.panel?.webview.postMessage({type:'focusBlock',documentUri:s.uri,blockId:b.id,query:e.textEditor.document.getText(e.selections[0]).slice(0,200)});}
    }),vscode.workspace.onDidChangeConfiguration(e=>{
      if(e.affectsConfiguration('bilingualStudio.offlineMode')){this.applyOfflineChange();}
      if(e.affectsConfiguration('bilingualStudio.translationConcurrency')){
        void this.configureTranslationLimiter().catch(()=>{}).finally(()=>this.drain());
        this.sendSnapshot();
      }
      if(['providerMode','baseUrl','model','timeoutMs','glossary','styleRules'].some(key=>e.affectsConfiguration('bilingualStudio.'+key)))this.providerConfigChanged();
    }),context.secrets.onDidChange(event=>{
      // A key-only repair can leave the global settings unchanged. Recover
      // failed blocks when the exact configured endpoint's secret changes.
      const config=vscode.workspace.getConfiguration('bilingualStudio');
      if(event.key===secretForEndpoint(config.get('baseUrl','https://api.openai.com/v1')))this.providerConfigChanged();
    }));
    const watcher=vscode.workspace.createFileSystemWatcher('**/*.tex');
    this.subscriptions.push(watcher,watcher.onDidChange(uri=>void this.diskChanged(uri)),watcher.onDidCreate(uri=>void this.diskChanged(uri)),watcher.onDidDelete(uri=>void this.diskChanged(uri,true)));
    const auxWatcher=vscode.workspace.createFileSystemWatcher('**/*.aux');
    const onAux=(uri:vscode.Uri)=>{
      if(uri.scheme!=='file')return;
      const source=vscode.Uri.file(uri.fsPath.replace(/\.aux$/i,'.tex')).toString();
      const state=this.files.get(source);if(state)void this.updateReferences(state);
    };
    this.subscriptions.push(auxWatcher,auxWatcher.onDidChange(onAux),auxWatcher.onDidCreate(onAux),auxWatcher.onDidDelete(onAux));
  }
  async init(){
    if(this.started)return;
    if(!this.initWork)this.initWork=(async()=>{
      await this.store.load();
      await this.refreshSmartConsent(false);
      // Preserve the opaque v1 records and remember the pre-switch configuration
      // without accessing SecretStorage. Known legacy entries migrate on lookup.
      await this.legacyTranslations.init();
      await this.legacyTranslations.observe(this.configProjection());
      await this.configureTranslationLimiter().catch(()=>{});
      this.started=true;
    })();
    try{await this.initWork;}catch(e){this.initWork=undefined;throw e;}
  }
  private providerConfigChanged(){
    if(this.disposed)return;
    this.providerGeneration++;this.abortCompatibility();this.readingProjections=new WeakMap();
    // Changing a model or endpoint is NOT a reason to discard a translation or
    // cancel a useful ongoing paid request. Only new/missing content uses the new
    // provider. Wait until settings updates have settled (including temporary Mock).
    if(this.providerRefreshTimer)clearTimeout(this.providerRefreshTimer);
    this.providerRefreshTimer=setTimeout(()=>{
      this.providerRefreshTimer=undefined;if(this.disposed)return;
      void this.legacyTranslations.observe(this.configProjection()).catch(()=>{});
      for(const s of this.files.values()){
        const cfg=this.configProjection(s.doc);
        void this.legacyTranslations.observe(cfg).catch(()=>{});
        if(s.translationPaused!=='用户暂停'){s.translationPaused=undefined;if(s.notice?.startsWith('翻译暂停：'))s.notice=undefined;}
        for(const b of s.blocks){
          if(b.draft||b.orphan||!b.source.editable||b.historicalAuthorConflict)continue;
          // Mock simulations are deliberately never accepted as real translations.
          if(cfg.mode==='openai'&&b.translationOrigin==='mock'){
            b.chinese='';b.translationOrigin=undefined;
            if(b.status!=='translating')b.status='idle';b.reason=undefined;
          }else if(b.status==='failed'&&!b.chinese){b.status='idle';b.reason=undefined;}
        }
      }
      for(const s of this.files.values())if(!s.doc.isClosed){void this.hydrateHistoricalAuthors(s);this.queueTranslations(s,false);}this.sendSnapshot();
    },250);
  }
  async authorizeEndpointForTests(url:string){if(typeof __BLS_TEST_BUILD__==='undefined'||!__BLS_TEST_BUILD__)throw Error('Test hook disabled');await new EndpointConsent(this.context.globalStorageUri.fsPath).authorize(url);this.providerConfigChanged();}
  setTestProvider(provider:TranslationProvider){if(typeof __BLS_TEST_BUILD__==='undefined'||!__BLS_TEST_BUILD__)throw Error('Test hook disabled');this.testProvider=provider;this.providerOverride={mode:'mock',baseUrl:'',model:'integration-test',apiKey:'',timeoutMs:30000};}
  private current(){return this.activeUri?this.files.get(this.activeUri):undefined;}
  private configProjection(doc?:vscode.TextDocument):ProviderConfig{
    if(this.providerOverride)return {...this.providerOverride,apiKey:''};
    const c=vscode.workspace.getConfiguration('bilingualStudio',doc?.uri);
    const baseUrl=c.get('baseUrl','https://api.openai.com/v1');
    return {mode:c.get<'mock'|'openai'>('providerMode','mock'),baseUrl,model:c.get('model',''),apiKey:'',timeoutMs:c.get('timeoutMs',60000),glossary:{...c.get<Record<string,string>>('glossary',{}),...this.privateGlossary(doc)},styleRules:c.get<string[]>('styleRules',[])};
  }
  private offline(){return vscode.workspace.getConfiguration('bilingualStudio').get<boolean>('offlineMode',false);}
  private projectKey(doc?:vscode.TextDocument){return this.projectRoot&&this.projectFiles.some(f=>f.uri===doc?.uri.toString())?this.projectRoot:(vscode.workspace.getWorkspaceFolder(doc?.uri??this.current()?.doc.uri??vscode.Uri.file(this.context.extensionPath))?.uri.toString()??doc?.uri.toString()??this.activeUri??'');}
  private privateGlossary(doc?:vscode.TextDocument){return this.store.data.projectGlossaries[this.projectKey(doc)]??{};}
  /** Compatibility context is host-only. A selected document or explicitly
   * opened project is the scope; no arbitrary workspace or webview URI reads. */
  private async refreshSmartConsent(notify=true):Promise<void>{
    if(this.smartConsentWork)return this.smartConsentWork;
    this.smartConsentCheckedAt=Date.now();
    this.smartConsentWork=(async()=>{let next:SmartConsentState|undefined;try{next=await this.smartConsent.load();}catch{/* Corrupt grants fail closed. */}
      const prior=this.smartGrant;if(prior&&next&&next.revision<prior.revision)next=undefined;if(prior?.revision===next?.revision&&prior?.endpointId===next?.endpointId&&prior?.enabled===next?.enabled)return;
      this.smartGrant=next;
      for(const job of this.smartJobs.keys())job.abort();
      this.compatibilityContexts=new WeakMap();this.readingProjections=new WeakMap();
      if(notify&&!this.disposed)this.sendSnapshot();
    })().finally(()=>{this.smartConsentWork=undefined;});return this.smartConsentWork;
  }
  private smartConfig(s:State){
    const c=vscode.workspace.getConfiguration('bilingualStudio',s.doc.uri),cfg=this.providerOverride?{mode:this.providerOverride.mode,baseUrl:this.providerOverride.baseUrl,model:this.providerOverride.model}:{mode:c.get<'mock'|'openai'>('providerMode','mock'),baseUrl:c.get('baseUrl','https://api.openai.com/v1'),model:c.get<string>('model','')};
    const id=cfg.mode==='mock'?hashText('smart-macro-mock-v1'):cfg.mode==='openai'?endpointConsentId(cfg.baseUrl):'';
    const service=cfg.mode==='mock'?'Mock（离线模拟）':endpointIdentity(cfg.baseUrl);
    const bound=!!id&&this.smartGrant?.endpointId===id;
    const available=!!this.smartGrant&&!!id&&!!service&&!this.offline()&&vscode.workspace.isTrusted&&!s.doc.isClosed&&(cfg.mode==='mock'||typeof cfg.model==='string'&&!!cfg.model.trim());
    const active=!!(bound&&this.smartGrant?.enabled&&available);
    const epoch=hashText(JSON.stringify(['smart-macro-consent-v1',id,this.smartGrant?.revision??-1,!!this.smartGrant?.enabled,this.providerGeneration,available]));
    return {cfg,id,service,bound,available,active,epoch};
  }
  private smartToken(s:State){const c=this.smartConfig(s);return hashText(JSON.stringify(['smart-action-v1',c.epoch,s.uri,s.version,this.sessionEpoch,hashText(s.text)]));}
  private smartMatches(ctx:MacroDocContext){
    const live=this.compatibilityCurrent(ctx.documentUri);
    return !!live&&!!ctx.smartEnabled&&!!live.smartEnabled&&live.smartEpoch===ctx.smartEpoch&&
      live.documentUri===ctx.documentUri&&live.version===ctx.version&&live.documentHash===ctx.documentHash&&live.sessionEpoch===ctx.sessionEpoch&&live.providerEpoch===ctx.providerEpoch&&live.projectIdentity===ctx.projectIdentity&&live.declarationContextHash===ctx.declarationContextHash&&live.text===ctx.text&&!!live.previewOnly===!!ctx.previewOnly&&directionOf(live.direction)===directionOf(ctx.direction);
  }
  private async classifySmartMacros(ctx:MacroDocContext,items:SmartMacroItem[],outer:AbortSignal,isCurrent:()=>Promise<boolean>):Promise<SmartMacroDecision[]>{
    const s=this.files.get(ctx.documentUri),safeItems=validateSmartMacroItems(items);
    if(!s||!this.smartMatches(ctx)||outer.aborted)throw new ProviderError('ABORTED','Smart compatibility is paused or outdated.');
    const job=new AbortController(),cancel=()=>job.abort();outer.addEventListener('abort',cancel,{once:true});if(outer.aborted)cancel();this.smartJobs.set(job,s.uri);
    const valid=()=>!job.signal.aborted&&this.smartMatches(ctx);
    const requireGrant=async()=>{await this.refreshSmartConsent();if(!valid()||!await isCurrent()||!valid())throw new ProviderError('ABORTED','Smart compatibility consent or source changed.');};
    try{
      await requireGrant();if(!await this.compatibilityDiskReady(ctx,valid))throw new ProviderError('ABORTED','Smart compatibility source changed.');
      const {p}=await this.provider(s.doc,requireGrant);if(!p.classifyMacroStructures)throw new ProviderError('CONFIG','Current provider does not support structural classification.');
      const decisions=await this.withModelPermit(s,job.signal,valid,async()=>{await requireGrant();if(!await this.compatibilityDiskReady(ctx,valid)||!valid())throw new ProviderError('ABORTED','Smart compatibility source changed.');return p.classifyMacroStructures!(safeItems,job.signal);});
      await requireGrant();if(!await this.compatibilityDiskReady(ctx,valid)||!valid())throw new ProviderError('ABORTED','Smart compatibility response is stale.');
      return validateSmartMacroDecisions({decisions},safeItems);
    }finally{outer.removeEventListener('abort',cancel);this.smartJobs.delete(job);}
  }
  private async handleSmartCompatibility(msg:any){
    const s=this.current(),known=['enable','resume','pause','cancel','retry','undo'];
    if(!s||!known.includes(msg.action)||msg.documentUri!==s.uri||msg.documentHash!==hashText(s.text)||msg.sessionEpoch!==this.sessionEpoch||msg.consentToken!==this.smartToken(s))return;
    this.smartError=undefined;
    try{
      await this.refreshSmartConsent(false);if(this.current()!==s||msg.documentHash!==hashText(s.text)||msg.sessionEpoch!==this.sessionEpoch||msg.consentToken!==this.smartToken(s))throw Error('stale');
      const c=this.smartConfig(s),grant=this.smartGrant;
      if(!grant)throw Error('storage');
      if(msg.action==='enable'||msg.action==='resume'){
        if(msg.confirmed!==true||!c.available||!c.id||c.cfg.mode==='openai'&&!await new EndpointConsent(this.context.globalStorageUri.fsPath).isAuthorized(c.cfg.baseUrl))throw Error('consent');
        if(this.current()!==s||msg.consentToken!==this.smartToken(s))throw Error('stale');
        const next=await this.smartConsent.change(grant.revision,c.id,true);this.smartGrant=next;this.smartConsentCheckedAt=Date.now();
      }else if(msg.action==='pause'||msg.action==='cancel'){
        if(c.bound){const next=await this.smartConsent.change(grant.revision,grant.endpointId,false);this.smartGrant=next;this.smartConsentCheckedAt=Date.now();for(const job of this.smartJobs.keys())job.abort();}
      }else{
        const ctx=this.compatibilityCurrent(s.uri);if(!ctx||!ctx.smartEnabled||!await this.compatibility.smartAction(ctx,msg.action))throw Error('unavailable');
      }
      this.compatibilityContexts=new WeakMap();this.readingProjections=new WeakMap();
    }catch{this.smartError='智能兼容未执行；请确认当前 API 已授权、文件未变更且未处于离线模式。';}
    this.sendSnapshot();
  }
  private compatibilityCurrent(uri?:string):MacroDocContext|undefined{
    const s=uri===undefined?this.current():this.files.get(uri);
    if(!s||this.projectPreambleUri(s.uri)||this.disposed||!vscode.workspace.isTrusted||!allowedSource(s.doc)||s.doc.isClosed||s.initializing||s.diskConflict||s.diskPending||s.doc.version!==s.version)return;
    const project=!!this.projectRoot&&this.projectFiles.some(f=>f.uri===s.uri);
    if(s.uri!==this.activeUri&&(!this.continuous||!project))return;
    const snapshot=project?this.projectSnapshot:undefined;
    const source=snapshot?.macroCompatibilityContext;
    // A known project with invalidated/incomplete inherited declarations must
    // never silently fall back to local aliases for editable authority.
    if(project&&(!snapshot||source===undefined||!snapshot.displayMacrosByUri||!snapshot.files.some(f=>this.uriForProject(f.uri)===s.uri&&Object.hasOwn(snapshot.displayMacrosByUri!,f.uri))))return;
    let declarationContextHash:string|undefined;
    if(source!==undefined&&snapshot){declarationContextHash=this.compatibilityContextHash.get(snapshot);if(!declarationContextHash){declarationContextHash=hashText(source);this.compatibilityContextHash.set(snapshot,declarationContextHash);}}
    const projectIdentity=project?this.projectRoot!:s.uri,cached=this.compatibilityContexts.get(s),smart=this.smartConfig(s);
    if(cached&&directionMatches(s,cached.direction)&&!!cached.previewOnly===s.directionRequiresChoice&&cached.version===s.doc.version&&cached.sessionEpoch===this.sessionEpoch&&cached.providerEpoch===this.providerGeneration&&cached.text===s.text&&cached.projectIdentity===projectIdentity&&cached.declarationContextHash===declarationContextHash&&!!cached.smartEnabled===smart.active&&cached.smartEpoch===smart.epoch)return cached;
    const ctx:MacroDocContext={direction:s.direction,previewOnly:s.directionRequiresChoice,documentUri:s.uri,documentHash:hashText(s.text),version:s.doc.version,sessionEpoch:this.sessionEpoch,providerEpoch:this.providerGeneration,text:s.text,projectIdentity,declarationContext:source,declarationContextHash,smartEnabled:smart.active,smartEpoch:smart.epoch};
    this.compatibilityContexts.set(s,ctx);return ctx;
  }
  private compatibilityMatches(ctx:MacroDocContext):boolean{
    const live=this.compatibilityCurrent(ctx.documentUri);
    return !!live&&!live.previewOnly&&!ctx.previewOnly&&directionOf(live.direction)===directionOf(ctx.direction)&&live.version===ctx.version&&live.documentHash===ctx.documentHash&&live.sessionEpoch===ctx.sessionEpoch&&live.providerEpoch===ctx.providerEpoch&&live.projectIdentity===ctx.projectIdentity&&live.declarationContextHash===ctx.declarationContextHash&&live.text===ctx.text;
  }
  private projectPreambleUri(uri:string):boolean {
    return !!this.projectSnapshot?.preambleOnly?.some(u=>this.uriForProject(u)===uri);
  }
  private preambleBlocked(uri:string,source:SourceBlock):boolean {
    return this.projectPreambleUri(uri)&&!isPreambleReadingMetadata(source);
  }
  private canonicalMacroTarget(b:Mirror):string|undefined {
    return b.source.editable&&!isNonReadingSource(b.source)&&!this.preambleBlocked(b.source.uri,b.source)&&b.status==='synced'&&!b.draft&&!b.orphan&&!b.unverified&&!b.historicalAuthorConflict&&!b.translationStale&&!b.manualConflict&&validTarget(this.translationInput(b),b.chinese)?b.chinese:undefined;
  }
  // Provider actions must re-read the exact live source-map and current
  // canonical block, not rely on a Webview snapshot or stale phrase cache.
  private compatibilityCanonicalTarget(ctx:MacroDocContext,block:SourceBlock):string|undefined {
    if(!this.compatibilityMatches(ctx)||block.uri!==ctx.documentUri||ctx.text.slice(block.start,block.end)!==block.source)return;
    const s=this.files.get(ctx.documentUri);if(!s||s.direction!==storedDirection(ctx.direction))return;
    const hits=s.blocks.filter(b=>!b.orphan&&b.source.start===block.start&&b.source.end===block.end&&b.source.rawHash===block.rawHash&&b.source.source===block.source&&b.direction===s.direction);
    if(hits.length!==1||sourceMapHash(hits[0].source)!==sourceMapHash(block))return;
    return this.canonicalMacroTarget(hits[0]);
  }
  private compatibilityProject(source:SourceBlock,text:string,math=false):string{
    // Declaration blocks remain exact raw source for optional inspection only.
    if(isNonReadingSource(source)||this.preambleBlocked(source.uri,source))return text;
    // A current source-proven display projection wins before historical
    // manual rules may handle remaining unsupported occurrences. The saved
    // rules and their separately verified editing permissions are not changed.
    const projected=projectDisplayMacros(text,this.effectiveDisplayMacros(source),math),ctx=allowsMacroOccurrence(source)?this.compatibilityCurrent(source.uri):undefined;
    return ctx?this.compatibility.project(ctx,projected,math):projected;
  }
  private projectedPresentation(source:SourceBlock){
    const p=source.presentation,m=p?.metadata;if(!p||!m||m.continuation)return p;
    // Provided bilingual metadata is displayed locally from verified source
    // fields, never as a generated/committed translation or a macro rule.
    const view=(v:string|undefined)=>v===undefined?undefined:projectDisplayMacros(stripLatexComments(v),this.effectiveDisplayMacros(source),true);
    return {...p,metadata:{...m,zh:view(m.zh),en:view(m.en),shared:view(m.shared)}};
  }
  private abortCompatibility(uri?:string){
    for(const [job,owner] of this.compatibilityJobs)if(uri===undefined||uri===owner)job.abort();
    for(const [job,owner] of this.smartJobs)if(uri===undefined||uri===owner)job.abort();
  }
  private async compatibilityDiskReady(ctx:MacroDocContext,valid:()=>boolean=()=>this.compatibilityMatches(ctx)):Promise<boolean>{
    if(!valid())return false;
    const s=this.files.get(ctx.documentUri);if(!s||!s.diskHash)return false;
    try{
      if((await vscode.workspace.fs.stat(s.doc.uri)).size>2*1024*1024)return false;
      const diskText=new TextDecoder('utf-8',{fatal:true}).decode(await vscode.workspace.fs.readFile(s.doc.uri));
      if(hashText(diskText)!==s.diskHash||!s.doc.isDirty&&editorEol(diskText,s.doc)!==s.doc.getText())return false;
      // Check every known project declaration contributor against its exact
      // parsed evidence, including preamble-only .tex inputs not open in Studio.
      if(ctx.declarationContextHash!==undefined){
        const evidence=this.projectSnapshot?.macroCompatibilityEvidence;
        if(!evidence||!evidence.length)return false;
        for(const item of evidence){
          if(!valid())return false;
          const uri=vscode.Uri.file(vscode.Uri.parse(item.uri).fsPath),document=vscode.workspace.textDocuments.find(d=>d.uri.toString()===uri.toString()&&!d.isClosed);
          if((await vscode.workspace.fs.stat(uri)).size>2*1024*1024)return false;
          const bytes=await vscode.workspace.fs.readFile(uri);if(bytes.length>2*1024*1024)return false;
          if(document){
            const disk=new TextDecoder('utf-8',{fatal:true}).decode(bytes),state=this.files.get(document.uri.toString());
            if(hashText(document.getText())!==item.hash||document.isDirty&&(!state?.diskHash||state.diskConflict||state.diskPending||hashText(disk)!==state.diskHash)||!document.isDirty&&editorEol(disk,document)!==document.getText())return false;
          }else if(hashText(new TextDecoder('utf-8',{fatal:true,ignoreBOM:true}).decode(bytes))!==item.hash)return false;
        }
      }
      return valid();
    }catch{return false;}
  }
  private compatibilityPlain(value:string):boolean{
    return typeof value==='string'&&value.length>0&&value.length<=16384&&!!value.trim()&&!/[\\{}$%#&_^~\r\n\u0000-\u001f\u007f-\u009f\u2028\u2029\uFEFF]|\[\[LOCK_/u.test(value);
  }
  private async compatibilityRequest<T>(ctx:MacroDocContext,outer:AbortSignal,run:(s:State,signal:AbortSignal,valid:()=>boolean)=>Promise<T>):Promise<T>{
    const s=this.files.get(ctx.documentUri);if(!s||!this.compatibilityMatches(ctx)||outer.aborted)throw new ProviderError('ABORTED','Compatibility source changed; no request sent.');
    const job=new AbortController(),generation=this.providerGeneration;
    const cancel=()=>job.abort();outer.addEventListener('abort',cancel,{once:true});if(outer.aborted)cancel();
    this.compatibilityJobs.set(job,ctx.documentUri);
    const valid=()=>!job.signal.aborted&&generation===this.providerGeneration&&this.compatibilityMatches(ctx);
    try{
      if(!valid()||!await this.compatibilityDiskReady(ctx)||!valid())throw new ProviderError('ABORTED','Compatibility source changed; no request sent.');
      const result=await run(s,job.signal,valid);
      if(!valid()||!await this.compatibilityDiskReady(ctx)||!valid())throw new ProviderError('ABORTED','Compatibility source changed; response not used.');
      return result;
    }finally{outer.removeEventListener('abort',cancel);this.compatibilityJobs.delete(job);}
  }
  private async compatibilityLookupTranslation(ctx:MacroDocContext,text:string,key:string,validate:(value:string)=>boolean):Promise<string|undefined>{
    if(!this.compatibilityMatches(ctx)||!this.compatibilityPlain(text)||!/^[a-f0-9]{64}$/u.test(key))return;
    const state=this.files.get(ctx.documentUri);if(!state)return;
    const cfg=this.configProjection(state.doc),identity=hashText(JSON.stringify(directionOf(ctx.direction)==='zh-to-en'?['macro-compatibility-preview-v2',ctx.direction,cfg.mode,key,text]:['macro-compatibility-preview-v1',cfg.mode,key,text]));
    const found=await this.memory.get(identity,value=>this.compatibilityPlain(value)&&validate(value));
    if(!this.compatibilityMatches(ctx)||this.configProjection(state.doc).mode!==cfg.mode)return;
    return found?.value;
  }
  private async compatibilityTranslate(ctx:MacroDocContext,text:string,key:string,outer:AbortSignal,validate:(value:string)=>boolean,isCurrent?:()=>Promise<boolean>):Promise<string>{
    if(!this.compatibilityPlain(text)||!/^[a-f0-9]{64}$/u.test(key))throw new ProviderError('CONFIG','Invalid compatibility preview input.');
    return this.compatibilityRequest(ctx,outer,async(s,signal,valid)=>{
      const ruleReady=async()=>{if(!valid()||isCurrent&&!await isCurrent()||!valid())throw new ProviderError('ABORTED','Compatibility rule changed; no request sent.');};
      await ruleReady();const cfg=this.configProjection(s.doc),cacheIdentity=hashText(JSON.stringify(directionOf(ctx.direction)==='zh-to-en'?['macro-compatibility-preview-v2',ctx.direction,cfg.mode,key,text]:['macro-compatibility-preview-v1',cfg.mode,key,text]));
      const accept=(value:string)=>this.compatibilityPlain(value)&&validate(value);
      const found=await this.memory.get(cacheIdentity,accept);if(found){await ruleReady();void this.usage.recordCacheHit(1).catch(()=>{});return found.value;}
      if(this.offline())throw new OfflineTranslationMiss();
      const result=await this.memory.resolve({key:cacheIdentity,signal,validate:accept},async()=>{
        await ruleReady();
        const {p}=await this.provider(s.doc);
        return this.withModelPermit(s,signal,valid,async()=>{
          if(!await this.compatibilityDiskReady(ctx))throw new ProviderError('ABORTED','Compatibility document changed; no request sent.');
          await ruleReady();const value=await p.translate({direction:s.direction,text,blockId:'macro-compatibility-preview'},signal,{protocol:'single'});
          if(!accept(value))throw new ProviderError('SCHEMA','Compatibility translation is not valid plain text.');await ruleReady();return value;
        });
      });
      await ruleReady();if(result.cacheHit)void this.usage.recordCacheHit(1).catch(()=>{});return result.value;
    });
  }
  private async compatibilityRevise(ctx:MacroDocContext,beforeEnglish:string,beforeChinese:string,afterChinese:string,outer:AbortSignal,isCurrent?:()=>Promise<boolean>):Promise<string>{
    if(![beforeEnglish,beforeChinese,afterChinese].every(x=>this.compatibilityPlain(x)))throw new ProviderError('CONFIG','Only plain argument prose may be revised.');
    if(beforeChinese===afterChinese)return beforeEnglish;
    return this.compatibilityRequest(ctx,outer,async(s,signal,valid)=>{
      const ruleReady=async()=>{if(!valid()||isCurrent&&!await isCurrent()||!valid())throw new ProviderError('ABORTED','Compatibility rule changed; no request sent.');};
      await ruleReady();const cfg=this.configProjection(s.doc),key=hashText(JSON.stringify(s.direction==='zh-to-en'?['macro-compatibility-revision-v2',s.direction,cfg.mode,beforeEnglish,beforeChinese,afterChinese]:['macro-compatibility-revision-v1',cfg.mode,beforeEnglish,beforeChinese,afterChinese]));
      const accept=(x:string)=>this.compatibilityPlain(x)&&x!==beforeEnglish&&(s.direction==='zh-to-en'?/\p{Script=Han}/u.test(x):/[A-Za-z]/u.test(x)&&!/\p{Script=Han}/u.test(x));
      const found=await this.memory.get(key,accept);if(found){await ruleReady();void this.usage.recordCacheHit(1).catch(()=>{});return found.value;}
      if(this.offline())throw new OfflineTranslationMiss();
      const result=await this.memory.resolve({key,signal,validate:accept},async()=>{
        await ruleReady();
        const {p}=await this.provider(s.doc);
        const input=revisionModelInput({direction:s.direction,beforeEnglish,beforeChinese,afterChinese,blockId:'macro-compatibility-revision',slots:[{id:'s1',text:beforeEnglish}],atoms:[]});
        const result=await this.withModelPermit(s,signal,valid,async()=>{
          if(!await this.compatibilityDiskReady(ctx))throw new ProviderError('ABORTED','Compatibility document changed; no request sent.');
          await ruleReady();const out=await p.revise(input,signal);await ruleReady();return out;
        });
        const edits:Array<{start:number;end:number;text:string}>=[];
        for(const edit of result.changes){const start=beforeEnglish.indexOf(edit.expectedOldText);if(edit.slotId!=='s1'||!edit.expectedOldText||start<0||beforeEnglish.indexOf(edit.expectedOldText,start+1)>=0||typeof edit.replacement!=='string')throw new ProviderError('SCHEMA','Ambiguous compatibility revision.');edits.push({start,end:start+edit.expectedOldText.length,text:edit.replacement});}
        let value=beforeEnglish,last=beforeEnglish.length;for(const edit of edits.sort((a,b)=>b.start-a.start)){if(edit.end>last)throw new ProviderError('SCHEMA','Overlapping compatibility revision.');value=value.slice(0,edit.start)+edit.text+value.slice(edit.end);last=edit.start;}
        if(!accept(value))throw new ProviderError('SCHEMA','No valid English argument revision proposed.');await ruleReady();return value;
      });
      await ruleReady();if(result.cacheHit)void this.usage.recordCacheHit(1).catch(()=>{});return result.value;
    });
  }
  private async compatibilityApply(ctx:MacroDocContext,validate:(current:string)=>{start:number;end:number;text:string}|undefined,isCurrent:()=>Promise<boolean>):Promise<boolean>{
    let applied=false;
    const work=this.commitQueue.catch(()=>{}).then(async()=>{
      const s=this.files.get(ctx.documentUri);if(!s||this.store.error||!this.compatibilityMatches(ctx)||!await isCurrent()||!this.compatibilityMatches(ctx))return;
      const doc=s.doc,base=doc.getText();
      const check=()=>{
        if(!this.compatibilityMatches(ctx)||this.store.error||doc.getText()!==base)return;
        const edit=validate(doc.getText());if(!edit||!Number.isSafeInteger(edit.start)||!Number.isSafeInteger(edit.end)||edit.start<0||edit.end<edit.start||edit.end>base.length||typeof edit.text!=='string'||edit.text.length>16384||base.slice(edit.start,edit.end)===edit.text)return;
        // Other editor draft transactions are authoritative; don't silently
        // invalidate an overlapping ordinary mirror proposal.
        if(s.blocks.some(b=>(b.draft||b.proposal||b.status==='applying')&&b.source.start<edit.end&&b.source.end>edit.start))return;
        return edit;
      };
      const first=check();if(!first)return;
      const editor=vscode.window.visibleTextEditors.find(e=>e.document===doc)??await vscode.window.showTextDocument(doc,{preserveFocus:true,preview:false});
      if(editor.document!==doc||!await this.compatibilityDiskReady(ctx)||!await isCurrent())return;
      // No await after the final durable rule/draft check and synchronous
      // canonical validation until the editor captures its versioned edit.
      const edit=check();if(!edit||edit.start!==first.start||edit.end!==first.end||edit.text!==first.text||doc.getText()!==base)return;
      const expected=base.slice(0,edit.start)+edit.text+base.slice(edit.end);
      const success=await editor.edit(builder=>builder.replace(new vscode.Range(doc.positionAt(edit.start),doc.positionAt(edit.end)),edit.text),{undoStopBefore:true,undoStopAfter:true});
      if(!success||doc.getText()!==expected)return;
      applied=true;this.reconcile(s,doc);this.sendSnapshot();
    });
    this.commitQueue=work;try{await work;}catch{return applied;}return applied;
  }
  private async provider(doc:vscode.TextDocument,additionalAuthorize?:()=>Promise<void>){
    if(this.offline())throw new OfflineTranslationMiss();
    const generation=this.providerGeneration,projected=this.configProjection(doc);
    const authorize=async()=>{
      if(this.offline())throw new ProviderError('ABORTED','Offline mode: request not sent.');
      if(!vscode.workspace.isTrusted)throw new ProviderError('CONFIG','Workspace trust is required.');
      if(projected.mode==='openai'&&!await new EndpointConsent(this.context.globalStorageUri.fsPath).isAuthorized(projected.baseUrl))
        throw new ProviderError('CONFIG','API authorization required: open API settings, accept the data-transfer notice for this exact endpoint, then Save & Enable.');
      // Smart classifier alone supplies an endpoint-bound grant and exact
      // claimed-structure recheck, including immediately before fetch.
      if(additionalAuthorize)await additionalAuthorize();
      const current=this.configProjection(doc);
      if(!vscode.workspace.isTrusted)throw new ProviderError('CONFIG','Workspace trust is required.');
      if(this.offline())throw new ProviderError('ABORTED','Offline mode: request not sent.');
      if(generation!==this.providerGeneration||current.mode!==projected.mode||endpointIdentity(current.baseUrl)!==endpointIdentity(projected.baseUrl))
        throw new ProviderError('ABORTED','API configuration changed; request not sent.');
    };
    await authorize();
    const cfg:ProviderConfig=this.providerOverride??(projected.mode==='mock'?projected:{...projected,apiKey:(await this.context.secrets.get(secretForEndpoint(projected.baseUrl)))??''});
    await authorize();
    return {cfg,p:this.testProvider??createProvider(cfg,fetch,e=>this.usage.record(e),cfg.mode==='openai'?authorize:undefined)};
  }
  async openDocument(doc:vscode.TextDocument,showPanel=true,queueInitial=true,background=false){
    await this.init();
    if(!allowedSource(doc))throw new Error('请选择本地 .tex 文件；复杂环境将在镜像中保持只读。');
    if(!vscode.workspace.isTrusted)throw new Error('仅在受信任的工作区打开双语编辑。');
    if(doc.getText().length>textSizeLimit)throw new Error('源文件过大，请分章节打开。');
    const uri=doc.uri.toString();if(!background){if(this.activeUri!==uri){this.projectIntent++;this.projectEpoch++;this.abortCompatibility();this.readingProjections=new WeakMap();}if(this.projectRoot&&!this.projectFiles.some(f=>f.uri===uri)){this.continuous=false;this.projectRoot=undefined;this.projectFiles=[];this.projectSnapshot=undefined;this.readingProjections=new WeakMap();}this.activeUri=uri;}
    void this.legacyTranslations.observe(this.configProjection(doc)).catch(()=>{});
    let s=this.files.get(uri);
    if(s?.doc===doc&&s.ready){
      await s.ready;
      if(this.files.get(uri)!==s||doc.isClosed)return this.snapshot();
    }
    if(!s||s.doc!==doc||s.doc.isClosed){
      if(s){for(const b of s.blocks)b.request?.abort();if(s.timer)clearTimeout(s.timer);this.translationQueue=this.translationQueue.filter(q=>q.state!==s);}
      const text=doc.getText(),parsed=parseSource(text,uri),savedDirection=this.store.documentDirection(uri);
      // A new Chinese/mixed source needs explicit author direction. This guard
      // only pauses requests; it never guesses a direction from the language.
      const priorAuthored=this.store.data.drafts.some(d=>d.uri===uri)||this.store.data.committed.some(d=>d.uri===uri);
      const direction=savedDirection?.direction??'en-to-zh',directionRequiresChoice=!savedDirection&&!priorAuthored&&hasHanProse(parsed);
      s={sourceEditPolicy:this.store.sourceEditPolicy(uri),direction,directionRequiresChoice,directionCacheOnly:!!savedDirection?.cacheOnlyUntilSync,uri,doc,text,version:doc.version,incarnation:randomUUID(),blocks:[],diskConflict:false,diskPending:true,initializing:true,partialMode:!queueInitial,urgentBlocks:new Set()};
      // Register the incarnation before IO; repeated opens and document-change
      // events during disk verification now share the same authoritative state.
      this.files.set(uri,s);s.blocks=this.newBlocks(s,parsed);
      const opening=s,epoch=opening.diskEpoch??0;
      opening.ready=(async()=>{
        let diskHash:string|undefined;
        try{diskHash=hashText(new TextDecoder('utf-8').decode(await vscode.workspace.fs.readFile(doc.uri)));}
        catch{/* Missing disk evidence keeps confirmation disabled. */}
        if(this.files.get(uri)!==opening||doc.isClosed)return;
        if((opening.diskEpoch??0)===epoch){opening.diskHash=diskHash;opening.diskPending=false;}
        this.restoreDrafts(opening);this.updateManualRecovery(opening);await this.hydrateHistoricalAuthors(opening);opening.initializing=false;void this.persist(false);
      })();
      await opening.ready;
      opening.ready=undefined;
      if(this.files.get(uri)!==opening||doc.isClosed)return this.snapshot();
      for(const b of s.blocks)if(b.translationOrigin==='author'&&!b.draft&&!b.manualRecord)void this.rememberAuthorTranslation(s,b).catch(()=>{});
    } else this.reconcile(s,doc);
    if(queueInitial){s.partialMode=s.blocks.filter(b=>b.source.editable).length>250||s.text.length>120000;s.viewportMode=s.partialMode;}
    if(this.store.error)s.notice=this.store.error;
    if(showPanel&&this.activeUri===uri)this.ensurePanel();
    if(!background){this.updateFigures(s);void this.updateReferences(s);this.scheduleLint(s);this.sendSnapshot();if(s.directionRequiresChoice||s.directionCacheOnly||s.sourceEditPolicy==='keep'||s.manualRecoveryPending){void this.hydrateOnly(s,new Set());}else if(queueInitial&&s.partialMode){const ids=new Set(s.blocks.filter(b=>b.source.editable).slice(0,15).map(b=>b.id));this.queueTranslations(s,false,ids);void this.hydrateOnly(s,ids);}else if(queueInitial||!s.partialMode)this.queueTranslations(s,false);}
    return this.snapshot();
  }
  private newBlocks(s:State,parsed:SourceBlock[],documentText=s.text):Mirror[]{
    const documentHash=hashText(documentText),history=[...this.store.data.committed].reverse().filter(c=>directionMatches(s,c.direction));
    const manual=this.store.manualTranslations(s.uri,s.direction),manualHistory=this.store.manualTranslationHistory(s.uri,s.direction),blockedManualIds=new Set(this.store.manualTranslationConflicts(s.uri,s.direction).map(r=>r.id)),latest=new Map<string,ManualTranslationRecord>();
    for(const r of manualHistory)latest.set(r.id,r);
    const rows=parsed.map(source=>{
      const authored=source.editable?history.find(c=>c.uri===s.uri&&c.hash===source.rawHash&&c.start===source.start&&c.end===source.end&&c.documentHash===documentHash):undefined;
      const verified=authored&&matchesCommitted(authored,source,s.direction);
      const b:Mirror={direction:s.direction,source,id:randomUUID(),chinese:verified?authored.chinese:(source.editable?'':source.source),
        translationOrigin:verified?'author':undefined,autoTracked:!!verified,status:source.editable?(verified?'synced':'idle'):'readonly',reason:source.reason};
      if(authored&&!verified)this.retainHistoricalAuthor(b,typeof authored.chinese==='string'?authored.chinese:'');
      // Active local corrections take precedence over model and author history.
      const candidates=manual.filter(r=>matchesManualTranslation(r,source,documentHash,s.direction)).sort((a,b)=>b.updatedAt-a.updatedAt),exact=candidates[0];
      const collision=new Set(candidates.map(r=>JSON.stringify([r.text,r.status,r.origin.sourceHash,r.origin.mapHash]))).size>1;
      if(collision){this.clearHistoricalAuthor(b);b.chinese='';b.manualConflict=true;b.translationStale=true;b.status='idle';b.reason='同一源文存在不同人工译文记录。未自动选用，请核对保留记录或明确同步此段。';}
      else if(exact)this.installManual(b,exact);
      else if(source.editable){
        // An explicit resync of changed source retires the stale binding, not
        // the old corrected text. Exact undo/revert can safely restore it.
        const previous=manualHistory.filter(r=>!blockedManualIds.has(r.id)&&r.originKind==='manual'&&r.status==='current'&&matchesManualTranslation(r,source,documentHash,s.direction)).sort((a,b)=>b.createdAt-a.createdAt||b.updatedAt-a.updatedAt||b.revision-a.revision)[0];
        if(previous&&latest.get(previous.id)?.status==='retired'&&latest.get(previous.id)?.reason==='sync'&&latest.get(previous.id)?.sourceHash!==previous.origin.sourceHash){try{const restored=createManualTranslation(source,documentHash,s.direction,previous.text,'manual');this.store.putManualTranslation(restored);this.installManual(b,restored);}catch{/* Archived correction remains copy-only. */}}
      }
      return b;
    });
    return rows;
  }
  private installManual(b:Mirror,r:ManualTranslationRecord){
    const p=manualTranslationPreview(r);if(!p||r.status==='retired')return;
    const sameAtoms=JSON.stringify(p.atoms.map(a=>[a.id,a.kind,a.text]))===JSON.stringify(b.source.atoms.map(a=>[a.id,a.kind,a.text]));
    b.manualConflict=undefined;b.manualRecord=r;b.manualCorrection=r.originKind==='manual';b.translationStale=r.status==='stale';
    b.retainedMirrorCompatible=sameAtoms;b.retainedMirrorText=removeSourceCommentsFromMirrorText(p.materialized,extractLatexComments(r.origin.source));
    b.chinese=sameAtoms?r.text:'';b.translationOrigin='author';b.autoTracked=true;this.clearHistoricalAuthor(b);
    b.status=r.status==='stale'?'idle':'synced';b.reason=r.status==='stale'?'源文已修改，旧译文已保留，尚未同步。':undefined;
  }
  private clearManual(b:Mirror){b.manualConflict=undefined;b.manualRecord=undefined;b.manualCorrection=undefined;b.translationStale=undefined;b.retainedMirrorText=undefined;b.retainedMirrorCompatible=undefined;b.syncingStale=undefined;}
  private retainedCorrections(s:State){
    const used=new Set(s.blocks.flatMap(b=>b.manualRecord?[b.manualRecord.id]:[]));
    const active=this.store.manualTranslations(s.uri,s.direction).filter(r=>!used.has(r.id)),conflicts=this.store.manualTranslationConflicts(s.uri,s.direction);
    const latest=new Map<string,ManualTranslationRecord>();for(const r of this.store.manualTranslationHistory(s.uri,s.direction))latest.set(r.id,r);
    const conflictIds=new Set(conflicts.map(r=>r.id));const archived=[...latest.values()].filter(r=>!conflictIds.has(r.id)&&r.originKind==='manual'&&r.status==='retired').sort((a,b)=>a.updatedAt-b.updatedAt);
    const unresolved=[...active,...conflicts];
    return [...archived.map(r=>({r,blocking:false})),...unresolved.map(r=>({r,blocking:true}))].slice(-100).flatMap(({r,blocking})=>{const p=manualTranslationPreview(r);return p?[{id:r.id+':'+r.revision+':'+r.integrity.slice(0,12),direction:r.direction,source:stripLatexComments(r.origin.source),text:removeSourceCommentsFromMirrorText(p.materialized,extractLatexComments(r.origin.source)),blocking,reason:blocking?'源文定位或多窗口记录无法唯一核实，已保留旧译文，仅可复制。':'已归档的人工译文，可复制到当前镜像并选择仅保存译文来恢复。'}]:[];});
  }
  private updateManualRecovery(s:State){const used=new Set(s.blocks.flatMap(b=>b.manualRecord?[b.manualRecord.id]:[]));s.manualRecoveryPending=this.store.manualTranslations(s.uri,s.direction).some(r=>!used.has(r.id))||this.store.manualTranslationConflicts(s.uri,s.direction).length>0;}
  private manualChanges(_before:string,_after:string,changes?:readonly Delta[]):readonly Delta[]{
    // Without actual editor deltas or a known validated patch there is no
    // proof of which occurrence changed (identical duplicate paragraphs can
    // have the same byte diff for different edits). Preserve copy-only.
    return changes??[];
  }
  private carryManual(s:State,old:Mirror,hit:Mirror|undefined,text:string,changes?:readonly Delta[]):boolean{
    const changed=!hit||hit.source.rawHash!==old.source.rawHash||sourceMapHash(hit.source)!==sourceMapHash(old.source);
    let record=old.manualRecord;
    if(!record&&changed&&s.sourceEditPolicy==='keep'&&old.source.editable&&old.chinese&&validTarget(this.translationInput(old),old.chinese)){
      try{record=createManualTranslation(old.source,hashText(s.text),s.direction,old.chinese,'machine');this.store.putManualTranslation(record);}catch{return false;}
    }
    if(!record)return false;
    if(!hit)return true;
    if(hit.manualConflict||hit.manualRecord&&hit.manualRecord.id!==record.id)return true;
    const rebound=rebindManualTranslation(record,s.text,text,old.source,hit.source,this.manualChanges(s.text,text,changes));
    if(rebound){try{this.store.putManualTranslation(rebound);this.installManual(hit,rebound);}catch{/* Keep the previous exact record untouched. */}}
    return true;
  }
  private retainHistoricalAuthor(b:Mirror,text:string){
    b.historicalAuthorConflict=true;b.retainedAuthorText=text;b.historicalRefresh=false;
    b.chinese='';b.translationOrigin=undefined;b.autoTracked=false;b.status='conflict';
    b.reason="历史译文的源映射未经验证。可复制保留文本，或明确重译本段；不会自动发送请求。";
  }
  private clearHistoricalAuthor(b:Mirror){
    b.historicalAuthorConflict=undefined;b.retainedAuthorText=undefined;b.historicalRefresh=undefined;
  }
  // No provider creation, legacy hash guess, generation, or migration here.
  // If the current exact semantic key is absent, keep the historical record
  // read-only until the user expressly requests this one paragraph.
  private async hydrateHistoricalAuthors(s:State){
    for(const b of [...s.blocks]){
      if(this.disposed||this.files.get(s.uri)!==s||s.doc.isClosed)return;
      if(!b.historicalAuthorConflict||!b.source.editable||b.draft||b.request||b.historicalRefresh)continue;
      try{
        const cfg=this.configProjection(s.doc),key=this.translationKey(cfg,b),map=sourceMapHash(b.source);
        const valid=(v:string)=>validTarget(this.translationInput(b),v)&&!(cfg.mode==='openai'&&v.startsWith('【模拟译文】'));
        const value=(await this.memory.get(key,valid))?.value;
        const live=s.blocks.find(x=>x.id===b.id);
        if(value!==undefined&&!this.disposed&&this.files.get(s.uri)===s&&!s.doc.isClosed&&live?.historicalAuthorConflict&&!live.draft&&!live.request&&!live.historicalRefresh&&
          sourceMapHash(live.source)===map&&this.translationKey(this.configProjection(s.doc),live)===key&&valid(value)){
          this.clearHistoricalAuthor(live);live.chinese=value;live.translationOrigin=cfg.mode;
          live.autoTracked=true;live.status='synced';live.reason=undefined;
          void this.usage.recordCacheHit(1).catch(()=>{});
        }
      }catch{/* Keep the retained history; never turn a failed local lookup into a paid request. */}
    }
    this.sendSnapshot();
  }
  private restoreDrafts(s:State){
    for(const op of this.store.data.operations.filter(o=>o.uri===s.uri&&directionMatches(s,o.direction))){
      if(op.status==='pending'&&hashText(s.text)===op.afterHash)op.status='applied';
      if(op.status==='applied'){const d=this.store.draft(s.uri,op.blockId,s.direction);if(d&&d.baseHash===op.baseHash&&d.revision===op.revision)this.store.deleteDraft(s.uri,d.id,s.direction);}
    }
    const drafts=this.store.data.drafts.filter(d=>d.uri===s.uri);
    const documentHash=hashText(s.text);
    for(const d of drafts){
      const prepared=d.preparedResearch;
      const start=prepared?.start??d.sourceStart,end=prepared?.end??d.sourceEnd;
      const same=directionMatches(s,d.direction)?s.blocks.filter(b=>!b.orphan&&!b.draft&&b.source.kind===d.kind&&b.source.start===start&&b.source.end===end):[];
      const b:Mirror=same.length===1?same[0]:{direction:s.direction,id:randomUUID(),source:sourceOfDraft(d),chinese:'',status:'conflict',orphan:true};
      if(b.orphan)s.blocks.push(b);
      if(!b.orphan)b.id=d.id;b.draft=d;
      // A valid content hash does not prove that a slot or formula number
      // still addresses the same range. Legacy drafts have no such evidence.
      if(b.orphan||!directionMatches(s,d.direction)||!intactDraft(d)){
        this.retainUnverified(b);continue;
      }
      if(prepared){
        if(!matchesResearch(d,b.source,documentHash,s.direction)){this.retainUnverified(b);continue;}
        try{
          const safe=validateRevision(s.text,b.source,prepared.changes);
          const afterEnd=end+safe.edits.reduce((n,e)=>n+e.text.length-(e.end-e.start),0);
          this.clearHistoricalAuthor(b);b.chinese=atomsPreserved(modelText(b.source),d.baseChinese)?d.baseChinese:'';b.status='review';
          b.proposal={operationType:'revise',refreshAfter:true,operationId:prepared.id,summary:prepared.summary,englishBefore:b.source.source,englishAfter:safe.result.slice(start,afterEnd),uncertain:true,changes:prepared.changes,baseHash:prepared.baseHash,revision:d.revision,draft:d.text};
        }catch{this.retainUnverified(b);}
        continue;
      }
      if(d.baseHash===b.source.rawHash&&!matchesBase(d,b.source,b.direction)){
        this.retainUnverified(b);continue;
      }
      if(d.baseDocumentHash!==documentHash||d.baseHash!==b.source.rawHash){
        b.status='conflict';b.reason='重开时源码已变化，草稿已保留，请重新核对。';continue;
      }
      // Restored current-map drafts may coexist with a stale older author record.
      // Their verified target binding takes precedence; never render stale masks.
      const currentMask=modelText(b.source),baseAligned=validTarget(this.translationInput(b),d.baseChinese);
      if(d.operationType==='revise'&&!d.explicitRichSource&&(!baseAligned||!validTarget(this.translationInput(b),d.text))){this.retainUnverified(b);continue;}
      this.clearHistoricalAuthor(b);b.chinese=b.source.editable?(baseAligned?d.baseChinese:''):b.source.source;b.status='draft';
      if(d.explicitRichSource)this.prepareExplicitRich(s,b,d);
      else if(d.operationType==='formula')this.prepareFormulaProposal(s,b);
      else if(d.operationType==='table')this.prepareTableProposal(s,b);
      else if(!b.source.editable)this.retainUnverified(b);
    }
  }
  private retainUnverified(b:Mirror){
    b.request?.abort();b.request=undefined;b.proposal=undefined;b.mergeCandidate=undefined;b.historicalRefresh=false;
    b.unverified=true;b.status='conflict';b.chinese=b.source.source;
    b.reason='草稿缺少可验证的目标，或源码映射发生变化。已禁止重试和写回，请先复制保留的草稿，再放弃并重新编辑。';
  }
  private reconcile(s:State,doc:vscode.TextDocument,changes?:readonly Delta[]){
    const text=doc.getText();if(text===s.text){s.doc=doc;s.version=doc.version;return;}
    const prev=s.blocks,own=s.commit&&hashText(text)===s.commit.afterHash?s.commit:undefined;
    const next=this.newBlocks(s,parseSource(text,s.uri),text);
    const claimed=new Set<Mirror>();
    for(const old of prev){
      if(old.orphan){next.push(old);continue;}
      let hit:Mirror|undefined;
      if(own&&own.blockId===old.id){
        hit=next.find(n=>!claimed.has(n)&&n.source.kind===own.targetKind&&n.source.start===own.targetStart&&n.source.end===own.targetEnd);
      }else if(changes){
        const target=spanAfter(old.source.start,old.source.end,changes,true);
        if(target){
          const match=next.filter(n=>!claimed.has(n)&&n.source.kind===old.source.kind&&n.source.start===target.start&&n.source.end===target.end);
          if(match.length===1&&(target.touched||match[0].source.rawHash===old.source.rawHash))hit=match[0];
        }
      } else {
        const sameBefore=prev.filter(n=>!n.orphan&&n.source.rawHash===old.source.rawHash&&n.source.kind===old.source.kind);
        const matches=next.filter(n=>!claimed.has(n)&&n.source.rawHash===old.source.rawHash&&n.source.kind===old.source.kind);
        if(sameBefore.length===1&&matches.length===1)hit=matches[0];
      }
      if(!hit&&(!own||own.blockId!==old.id)&&changes?.length&&!old.draft&&(old.manualRecord||s.sourceEditPolicy==='keep'&&old.chinese)){
        // For a retained translation, a nonempty replacement of a complete
        // source range or starting/ending words is provable. Never relax the
        // conservative source identity rules used for writable drafts.
        const ds=this.manualChanges(s.text,text,changes);
        let beforeDelta=0,insideDelta=0,ok=true;
        for(const d of ds){const a=d.rangeOffset,z=a+d.rangeLength,delta=d.text.length-d.rangeLength;if(a===z&&(a===old.source.start||a===old.source.end)){ok=false;break;}if(z<=old.source.start)beforeDelta+=delta;else if(a>=old.source.end)continue;else if(a>=old.source.start&&z<=old.source.end)insideDelta+=delta;else{ok=false;break;}}
        if(ok){const matches=next.filter(n=>!claimed.has(n)&&n.source.kind===old.source.kind&&n.source.start===old.source.start+beforeDelta&&n.source.end===old.source.end+beforeDelta+insideDelta);if(matches.length===1)hit=matches[0];}
      }
      if(!hit){
        if(!own||own.blockId!==old.id)this.carryManual(s,old,undefined,text,changes);
        old.request?.abort();
        if(old.draft){old.status='conflict';old.proposal=undefined;old.orphan=true;old.reason='段落结构或位置已改变，不能自动定位。';next.push(old);}
        continue;
      }
      claimed.add(hit);hit.id=old.id;
      if((!own||own.blockId!==old.id)&&(hit.manualConflict||hit.manualRecord||this.carryManual(s,old,hit,text,changes))){
        old.request?.abort();hit.draft=old.draft;
        if(old.draft){hit.status=hit.source.rawHash===old.source.rawHash&&old.draft.baseDocumentHash===hashText(text)?old.status:'conflict';hit.reason=hit.status==='conflict'?'源文已变化，译文草稿及人工校正记录已保留。':old.reason;}
        continue;
      }
      hit.chinese=old.chinese;hit.translationOrigin=old.translationOrigin;hit.autoTracked=old.autoTracked;
      // An unchanged paragraph may acquire or lose a wrapper definition in
      // the preamble. Do not transfer stale locks, requests or approvals.
      if(old.unverified){hit.draft=old.draft;this.retainUnverified(hit);continue;}
      if(old.historicalAuthorConflict){
        this.retainHistoricalAuthor(hit,old.retainedAuthorText??'');
        if(hit.source.rawHash===old.source.rawHash&&sourceMapHash(hit.source)===sourceMapHash(old.source)&&old.historicalRefresh){
          hit.historicalRefresh=true;hit.status=old.status;hit.request=old.request;hit.reason=old.reason;
        }else old.request?.abort();
        if(old.draft){hit.draft=old.draft;this.retainUnverified(hit);}
        continue;
      }
      if(hit.source.rawHash===old.source.rawHash&&old.translationOrigin==='author'&&sourceMapHash(hit.source)!==sourceMapHash(old.source)){
        old.request?.abort();this.retainHistoricalAuthor(hit,old.chinese);if(old.draft){hit.draft=old.draft;this.retainUnverified(hit);}continue;
      }
      if(hit.source.rawHash===old.source.rawHash&&sourceMapHash(hit.source)!==sourceMapHash(old.source)){
        old.request?.abort();hit.chinese=hit.source.editable?'':hit.source.source;
        hit.translationOrigin=undefined;hit.autoTracked=false;
        if(old.draft){hit.draft=old.draft;this.retainUnverified(hit);}
      }else if(hit.source.rawHash===old.source.rawHash){
        // Unchanged verified live translation supersedes an unbound historical record.
        if(old.chinese&&old.status==='synced'&&atomsPreserved(modelText(hit.source),old.chinese))this.clearHistoricalAuthor(hit);
        hit.status=old.status;hit.draft=old.draft;hit.proposal=old.proposal;hit.mergeCandidate=old.mergeCandidate;hit.request=old.request;hit.reason=hit.source.kind==='recovery'?hit.source.reason:old.reason;
        if(((old.draft?.atomEdits?.length??0)>0||old.draft?.explicitRichSource)&&old.draft?.baseDocumentHash!==hashText(text)){
          old.request?.abort();hit.request=undefined;hit.proposal=undefined;hit.status='conflict';hit.reason='英文文档基准变化，符号和译文草稿已保留。';
        }
      }else if(own&&own.blockId===old.id){
        hit.status='applying';hit.draft=old.draft;hit.proposal=old.proposal;
      }else{
        old.request?.abort();hit.mergeCandidate=old.proposal??old.mergeCandidate;hit.proposal=undefined;hit.draft=old.draft;
        if(old.draft){hit.status='conflict';hit.reason='源文与译文同时变化，草稿已保留。';}
        else if(hit.source.editable){hit.status='idle';hit.chinese='';hit.translationOrigin=undefined;}
        else {hit.status='readonly';hit.chinese=hit.source.source;}
      }
    }
    // Newly edited/inserted blocks are offered the next free slot on save;
    // existing queued paragraphs retain their normal FIFO priority.
    const prevHashes=new Map(prev.map(b=>[b.id,b.source.rawHash]));
    const urgent=s.urgentBlocks??(s.urgentBlocks=new Set<string>());
    const nextIds=new Set(next.map(b=>b.id));
    for(const id of urgent)if(!nextIds.has(id))urgent.delete(id);
    if(!own)for(const b of next)if(b.source.editable&&!b.orphan&&!b.draft&&prevHashes.get(b.id)!==b.source.rawHash)urgent.add(b.id);
    s.referenceEpoch=(s.referenceEpoch??0)+1;s.references=undefined;s.referenceVersion=undefined;
    s.text=text;s.version=doc.version;s.doc=doc;s.blocks=next;this.updateManualRecovery(s);this.scheduleLint(s);
    if(this.projectFiles.some(f=>f.uri===s.uri))this.scheduleProjectReindex();
    this.updateFigures(s);
    void this.hydrateHistoricalAuthors(s);this.sendSnapshot();
  }
  /** Literal read-only compiled references from a fresh matching sidecar.
   * Never execute or follow any TeX command, and do not infer numbers for an
   * unsaved/changed source. Fallback in UI is the original key. */
  private async updateReferences(s:State){
    const epoch=(s.referenceEpoch??0)+1;s.referenceEpoch=epoch;
    const current=()=>!this.disposed&&this.files.get(s.uri)===s&&s.referenceEpoch===epoch&&!s.doc.isDirty&&!s.doc.isClosed&&!s.diskConflict&&!s.diskPending;
    const publish=(references?:CompiledReferences)=>{
      if(!current())return;
      const version=references?hashText(JSON.stringify(references)):undefined;
      if(s.referenceVersion===version)return;
      s.references=references;s.referenceVersion=version;
      if(s.uri===this.activeUri)this.sendTranslationSnapshot();
    };
    if(!current()){s.references=undefined;s.referenceVersion=undefined;return;}
    try{
      if(!s.diskHash){publish();return;}
      if(s.diskHash!==hashText(s.text)){
        // Mixed LF/CRLF is legitimate: raw hash must still identify the same
        // disk file, and only EOL normalization may differ from clean buffer.
        const disk=new TextDecoder('utf-8').decode(await vscode.workspace.fs.readFile(s.doc.uri));
        if(hashText(disk)!==s.diskHash||editorEol(disk,s.doc)!==s.text){publish();return;}
      }
      const file=s.doc.uri.fsPath,aux=file.replace(/\.tex$/i,'.aux');
      const dir=await fs.realpath(path.dirname(file)),actualAux=await fs.realpath(aux);
      const rel=path.relative(dir,actualAux);
      if(!rel||path.isAbsolute(rel)||rel==='..'||rel.startsWith('..'+path.sep)||path.extname(actualAux).toLowerCase()!=='.aux'){publish();return;}
      const [sourceStat,auxStat]=await Promise.all([fs.stat(file),fs.stat(actualAux)]);
      if(!current()||!auxStat.isFile()||auxStat.size>MAX_AUX_BYTES||auxStat.mtimeMs<sourceStat.mtimeMs){publish();return;}
      const h=await fs.open(actualAux,'r');
      let bytes:Buffer;
      try{
        const info=await h.stat();if(info.size!==auxStat.size||info.mtimeMs!==auxStat.mtimeMs){publish();return;}
        bytes=Buffer.alloc(info.size);let used=0;
        while(used<bytes.length){const r=await h.read(bytes,used,bytes.length-used,used);if(!r.bytesRead)break;used+=r.bytesRead;}
        if(used!==bytes.length){publish();return;}
      }finally{await h.close();}
      const [laterSource,laterAux]=await Promise.all([fs.stat(file),fs.stat(actualAux)]);
      if(laterSource.mtimeMs!==sourceStat.mtimeMs||laterSource.size!==sourceStat.size||laterAux.mtimeMs!==auxStat.mtimeMs||laterAux.size!==auxStat.size){publish();return;}
      const refs=parseCompiledReferences(bytes.toString('utf8'));
      publish(Object.keys(refs.labels).length||Object.keys(refs.citations).length?refs:undefined);
    }catch{publish();}
  }
  private effectiveDisplayMacros(source:SourceBlock){
    const snapshot=this.projectSnapshot;if(!snapshot?.displayMacrosByUri)return source.displayMacros;
    const f=snapshot.files.find(f=>this.uriForProject(f.uri)===source.uri);
    return f?snapshot.displayMacrosByUri[f.uri]??source.displayMacros:source.displayMacros;
  }
  private readingProjection(source:SourceBlock):ReadingProjection{
    const existing=this.readingProjections.get(source);if(existing)return existing;
    const comments=extractLatexComments(source.source),visible=stripLatexComments(source.source);
    const nonReading=isNonReadingSource(source)||this.preambleBlocked(source.uri,source);
    const projected=(text:string,math=false)=>nonReading?text:this.compatibilityProject(source,text,math);
    const atoms=source.atoms.map((a,index)=>{
      const text=a.kind==='comment'?'':stripLatexComments(a.text),prev=source.atoms[index-1];
      // A native text control word's immediately adjacent empty group is a
      // lexical terminator, not a new model token or writeback target. The UI
      // still checks actual declaration/shadow evidence before hiding it.
      const nativeTerminator=a.kind==='group'&&a.text==='{}'&&prev?.kind==='command'&&prev.end===a.start&&source.source.slice(prev.start-source.start,a.end-source.start)===prev.text+'{}'?/^\\(LaTeX|TeX|LaTeXe|textbackslash|textasciitilde|textemdash|textendash|textellipsis)$/u.exec(prev.text)?.[1]:undefined;
      return {id:a.id,text,displayText:projected(text,a.kind==='math'),kind:a.kind,start:a.start,end:a.end,...(nativeTerminator?{nativeTerminator}:{})};
    });
    const sourceMathProjections=nonReading?[]:source.atoms.flatMap((a,i)=>{if(a.kind!=='math')return [];const start=a.start-source.start,end=a.end-source.start;if(start<0||end>source.source.length||end<=start||source.source.slice(start,end)!==a.text)return [];const sourceStart=stripLatexComments(source.source.slice(0,start)).length,sourceEnd=stripLatexComments(source.source.slice(0,end)).length;const exact=stripLatexComments(a.text);return visible.slice(sourceStart,sourceEnd)===exact?[{sourceStart,sourceEnd,source:exact,displayText:atoms[i].displayText}]:[];});
    const result={comments,source:visible,displaySource:projected(visible,true),atoms,sourceMathProjections,algorithms:nonReading?[]:algorithmViews(source)};
    this.readingProjections.set(source,result);return result;
  }
  /** Visual resources are resolved asynchronously, independent of prose translation.
   * Only private copies of validated local images are exposed to the Webview. */
  private updateFigures(s:State,force=false){
    if(this.disposed||s.doc.isClosed)return;
    const figures=s.blocks.filter(b=>b.source.kind==='figure'&&!b.orphan);
    if(!figures.length){s.figurePreviews?.clear();return;}
    const roots=[path.dirname(s.doc.uri.fsPath)];
    const folder=vscode.workspace.getWorkspaceFolder(s.doc.uri)?.uri.fsPath;if(folder)roots.push(folder);
    const config=graphicsContext(s.text);
    // For \input files, honor the main document's literal graphicspath too,
    // but never use a previous unrelated project's resource folders.
    if(this.projectRoot&&this.projectRoot!==s.uri&&this.projectFiles.some(f=>f.uri===s.uri)){
      const root=this.files.get(this.projectRoot);
      if(root){roots.push(path.dirname(root.doc.uri.fsPath));const inherited=graphicsContext(root.text);
        config.directories=[...new Set([...config.directories,...inherited.directories])];
        config.extensions=[...new Set([...inherited.extensions,...config.extensions])];}
    }
    const signatureBase=hashText(JSON.stringify([roots,config]));
    const previews=s.figurePreviews??(s.figurePreviews=new Map());
    const currentIds=new Set(figures.map(b=>b.id));for(const id of previews.keys())if(!currentIds.has(id))previews.delete(id);
    for(const b of figures){
      const view=figureView(b.source,s.text);
      const signature=signatureBase+':'+b.source.rawHash+':'+hashText(JSON.stringify(view)),prior=previews.get(b.id);
      if(!force&&prior?.signature===signature)continue;
      const images:ResolvedGraphic[]=view.graphics.map(g=>({id:g.id,alt:path.basename(g.filename)||'本地图像',caption:g.caption,width:g.width,widthPx:g.widthPx,heightPx:g.heightPx,angle:g.angle}));
      const preview:FigurePreview={signature,view,images,pending:!!images.length};previews.set(b.id,preview);
      if(!images.length)continue;
      // Keep the asynchronous preview instance scoped to this exact block and
      // graphics configuration; a late result can never replace a newer one.
      void Promise.all(view.graphics.map(g=>this.figureAssets.resolve(g,s.doc.uri.fsPath,roots,config))).then(resolved=>{
        if(this.disposed||s.doc.isClosed||this.files.get(s.uri)!==s||previews.get(b.id)!==preview)return;
        preview.images=resolved;preview.pending=false;this.sendSnapshot();
      }).catch(()=>{
        if(previews.get(b.id)!==preview||this.disposed)return;
        preview.images=images.map(g=>({...g,reason:'无法生成本地图片预览'}));preview.pending=false;this.sendSnapshot();
      });
    }
  }
  private schedule(s:State){
    if(s.timer)clearTimeout(s.timer);
    if(s.diskConflict||s.diskPending||s.doc.isClosed||s.sourceEditPolicy==='keep'||s.directionRequiresChoice||s.directionTransition||s.doc.isDirty){s.timer=undefined;return;}
    const ms=vscode.workspace.getConfiguration('bilingualStudio',s.doc.uri).get('debounceMs',900);
    s.timer=setTimeout(()=>{s.timer=undefined;if(!this.disposed&&!s.doc.isClosed)this.queueTranslations(s,false);},Math.max(200,Math.min(3000,ms)));
  }
  private flushTranslations(s:State){
    if(s.timer){clearTimeout(s.timer);s.timer=undefined;}
    if(!this.disposed&&!s.doc.isClosed&&!s.diskConflict&&!s.diskPending)this.queueTranslations(s,false);
  }
  private pauseForDisk(s:State,reason:string,conflict:boolean){
    s.diskConflict=conflict;s.diskPending=!conflict;s.notice=reason;
    if(s.timer){clearTimeout(s.timer);s.timer=undefined;}
    this.translationQueue=this.translationQueue.filter(q=>q.state!==s);
    for(const b of s.blocks){
      b.request?.abort();b.request=undefined;
      if(b.historicalAuthorConflict&&!b.draft){this.retainHistoricalAuthor(b,b.retainedAuthorText??'');continue;}
      if(b.draft){
        if(conflict){b.status='conflict';b.proposal=undefined;b.reason=reason;}
        else if(b.status==='revising'){b.status='draft';b.reason='磁盘内容正在更新，草稿已保留。';}
      }else if(b.status==='translating'){b.status='idle';}
    }
  }
  private async diskChanged(uri:vscode.Uri,deleted=false){
    this.abortCompatibility(uri.toString());this.invalidateProjectDisplay(uri.toString());
    const s=this.files.get(uri.toString());if(!s)return;
    // File watcher events can finish after a subsequent successful save or
    // another watcher event. Never apply an observation that has become stale.
    const epoch=(s.diskEpoch??0)+1;s.diskEpoch=epoch;
    const current=()=>!this.disposed&&this.files.get(s.uri)===s&&s.diskEpoch===epoch&&!s.doc.isClosed;
    try{
      const diskText=new TextDecoder('utf-8').decode(await vscode.workspace.fs.readFile(uri));
      const diskHash=hashText(diskText);
      if(!current())return;
      const bufferHash=hashText(s.doc.getText()),matchesBuffer=hashText(editorEol(diskText,s.doc))===bufferHash;
      if(s.doc.isDirty){
        if(diskHash!==s.diskHash&&!matchesBuffer){
          this.pauseForDisk(s,'磁盘文件被外部程序修改，同时英文编辑器有未保存内容。请先在 VS Code 处理磁盘冲突。',true);
        }else{
          if(matchesBuffer)s.diskHash=diskHash;
          const wasPaused=s.diskConflict||s.diskPending;s.diskConflict=false;s.diskPending=false;
          if(s.notice?.startsWith('磁盘'))s.notice=undefined;
          if(wasPaused)this.schedule(s);
        }
      }else if(!matchesBuffer){
        // A clean buffer may still be the old version when the watcher fires.
        // Wait for VS Code's reload event rather than translating stale source.
        this.pauseForDisk(s,'磁盘文件已更新，等待 VS Code 载入最新源文。',false);
      }else{
        s.diskHash=diskHash;s.diskConflict=false;s.diskPending=false;
        if(s.notice?.startsWith('磁盘'))s.notice=undefined;
        this.reconcile(s,s.doc);this.flushTranslations(s);void this.updateReferences(s);if(s.sourceEditPolicy==='keep'||this.store.manualTranslations(s.uri,s.direction).length)void this.persist(false);
      }
    }catch{
      if(!current())return;
      this.pauseForDisk(s,deleted?'磁盘文件已删除；保留译文草稿。':'磁盘文件不可读；保留译文草稿。',true);
    }
    this.sendSnapshot();
  }
  private queueTranslations(s:State,force:boolean,only?:string|ReadonlySet<string>,sharedRefreshId?:string,explicit=false){
    if(this.disposed||this.files.get(s.uri)!==s||s.doc.isClosed||s.directionRequiresChoice||s.directionTransition||s.diskConflict||s.diskPending||s.initializing)return;
    if(!force&&!explicit&&(s.sourceEditPolicy==='keep'||s.manualRecoveryPending))return;
    if(force&&this.offline()){void this.notice('离线模式不请求重新翻译；已保留所有历史译文。');return;}
    if(force){s.translationPaused=undefined;if(s.notice?.startsWith('翻译暂停：')||s.notice?.startsWith('翻译已停止'))s.notice=undefined;}
    else if(s.translationPaused)return;
    const refreshId=force?(sharedRefreshId??randomUUID()):undefined;
    for(const b of s.blocks){
      if((typeof only==='string'?b.id!==only:only&&!only.has(b.id))||!b.source.editable||isNonReadingSource(b.source)||this.preambleBlocked(s.uri,b.source)||b.draft||b.orphan||b.correctionPending||b.status==='applying'||b.status==='conflict'||b.translationStale&&!b.syncingStale&&!force)continue;
      if(force&&(b.manualRecord||b.manualConflict))b.syncingStale=true;
      if(b.historicalAuthorConflict&&(!force||!b.historicalRefresh||typeof only!=='string'||only!==b.id))continue;
      if(!force&&!explicit&&s.directionCacheOnly&&!b.autoTracked&&!s.urgentBlocks?.has(b.id))continue;
      if(!force&&!explicit&&!only&&s.partialMode&&!b.autoTracked&&!s.urgentBlocks?.has(b.id))continue;
      if(!force&&((b.chinese&&b.status==='synced')||b.status==='translating'||b.status==='failed'))continue;
      // Repeated clicks while a fresh request is running must not double-bill.
      if(force&&b.status==='translating')continue;
      b.autoTracked=true;
      if(force){b.status='idle';b.reason=undefined;}
      const queued=this.translationQueue.find(x=>x.state===s&&x.blockId===b.id&&x.hash===b.source.rawHash);
      const priority=force?4:s.urgentBlocks?.has(b.id)?3:this.visibleBlocks.has(b.id)?2:0;
      if(queued){if(refreshId&&!queued.refreshId)queued.refreshId=refreshId;queued.priority=Math.max(queued.priority,priority);}
      else this.translationQueue.push({direction:s.direction,state:s,blockId:b.id,hash:b.source.rawHash,refreshId,priority});
    }
    void this.drain();
  }
  private translationInput(b:Mirror){return {direction:b.direction,text:modelText(b.source),blockId:b.id,lockKinds:[...b.source.atoms].sort((a,b)=>a.start-b.start).map(a=>a.kind)};}
  private translationKey(cfg:ProviderConfig,b:Mirror){return cacheKey(cfg,this.translationInput(b),b.source.atoms.map(a=>a.kind));}
  private async rememberAuthorTranslation(s:State,b:Mirror,operationId?:string){
    if(!b.source.editable||b.orphan||b.draft||b.manualRecord||b.translationStale||!b.chinese.trim())return;
    const cfg=this.configProjection(s.doc),input=this.translationInput(b),value=b.chinese;
    if(!validTarget(input,value)||(cfg.mode==='openai'&&value.startsWith('【模拟译文】')))return;
    // Author-approved text is a legitimate translation of the confirmed new
    // English. Store it without a model request, not merely in the workspace log.
    const controller=new AbortController();
    await this.memory.resolve({key:this.translationKey(cfg,b),refreshId:operationId?`author-${operationId}`:undefined,signal:controller.signal,
      validate:v=>validTarget(input,v)},async()=>value);
  }
  private async hydrateOnly(s:State,exclude:ReadonlySet<string>){
    // A right-click on English in an unopened file may show the other existing
    // translations, but it must never purchase translations for unselected text.
    for(const b of [...s.blocks]){
      if(this.disposed||s.doc.isClosed||this.files.get(s.uri)!==s||s.directionRequiresChoice||s.directionTransition||!s.partialMode&&!s.directionCacheOnly&&s.sourceEditPolicy!=='keep'&&!s.manualRecoveryPending)return;
      if(exclude.has(b.id)||!b.source.editable||isNonReadingSource(b.source)||this.preambleBlocked(s.uri,b.source)||b.orphan||b.draft||b.chinese||b.request||b.manualRecord||b.translationStale||b.historicalAuthorConflict)continue;
      try{
        const cfg=this.configProjection(s.doc),input=this.translationInput(b),key=this.translationKey(cfg,b),hash=b.source.rawHash,direction=s.direction;
        const valid=(value:string)=>validTarget(input,value);
        const value=(await this.memory.get(key,valid))?.value??(direction==='en-to-zh'?await this.legacyTranslations.lookup(cfg,input,valid):undefined);
        if(value===undefined)continue;
        const live=s.blocks.find(x=>x.id===b.id);
        if(!this.disposed&&this.files.get(s.uri)===s&&!s.doc.isClosed&&live&&!live.draft&&!live.request&&!live.chinese&&!live.manualRecord&&!live.translationStale&&live.source.rawHash===hash&&s.direction===direction&&!s.directionTransition&&(s.partialMode||s.directionCacheOnly||s.sourceEditPolicy==='keep'||s.manualRecoveryPending)&&!(cfg.mode==='mock'&&this.configProjection(s.doc).mode==='openai')){
          void this.usage.recordCacheHit(1).catch(()=>{});live.chinese=value;live.translationOrigin=cfg.mode;live.autoTracked=true;live.status='synced';live.reason=undefined;
          // Promote a matched historical value without a remote model request.
          void this.memory.resolve({key,validate:valid,loadLegacy:async()=>value},async()=>value).catch(()=>{});
        }
      }catch{/* An unreadable record must not silently become a paid request here. */}
    }
    this.sendSnapshot();
  }
  private selectedTranslations(s:State,items:readonly {blockId:string;baseHash:string}[]){
    if(this.disposed||s.doc.isClosed||s.directionRequiresChoice||s.directionTransition||s.diskConflict||s.diskPending||s.initializing||this.store.error||!items.length||items.length>5000)return new Set<string>();
    const ids=new Set<string>();
    for(const item of items){
      if(!item||typeof item.blockId!=='string'||typeof item.baseHash!=='string')continue;
      const b=s.blocks.find(b=>b.id===item.blockId);
      if(!b||b.source.rawHash!==item.baseHash||!b.source.editable||isNonReadingSource(b.source)||this.preambleBlocked(s.uri,b.source)||b.orphan||b.draft||b.historicalAuthorConflict||['conflict','applying','translating','revising','review'].includes(b.status))continue;
      ids.add(b.id);
    }
    if(ids.size){this.selectedBlockId=ids.values().next().value;this.queueTranslations(s,true,ids,randomUUID());}
    this.sendSnapshot();return ids;
  }
  async retranslateEnglishSelection(doc:vscode.TextDocument,selections:readonly vscode.Selection[]){
    if(!allowedSource(doc)||!selections.length)return;
    const version=doc.version;
    const ranges=selections.map(sel=>({start:doc.offsetAt(sel.start),end:doc.offsetAt(sel.end)}));
    // Unlike opening a whole mirror, this command explicitly authorizes only
    // the selected English paragraph(s). Existing local memory may be hydrated.
    await this.openDocument(doc,true,false);
    const s=this.files.get(doc.uri.toString());
    const stillCurrent=()=>!!s&&!this.disposed&&!doc.isClosed&&this.files.get(doc.uri.toString())===s&&doc.version===version&&s.uri===this.activeUri;
    if(!s||!stillCurrent()){void vscode.window.showInformationMessage('英文选区已变化，请重新选中段落。');return;}
    // A watcher for a just-created document can obsolete the opening disk read.
    // Wait for the same incarnation, then verify it once. Never queue other
    // blocks in a selected-only mirror while obtaining the snapshot.
    for(let attempt=0;attempt<40&&s.initializing&&stillCurrent();attempt++)await new Promise<void>(resolve=>setTimeout(resolve,25));
    if(s.diskPending&&!s.diskConflict&&!s.initializing&&stillCurrent())await this.diskChanged(doc.uri);
    if(!stillCurrent()||s.initializing||s.diskPending||s.diskConflict){void vscode.window.showInformationMessage('文件正在同步或磁盘基准已变化，请重试所选段落。');return;}
    const hits=s.blocks.filter(b=>ranges.some(r=>r.start===r.end?(b.source.start<=r.start&&r.start<b.source.end):(r.start<b.source.end&&r.end>b.source.start)));
    const selected=this.selectedTranslations(s,hits.map(b=>({blockId:b.id,baseHash:b.source.rawHash})));
    if(!selected.size)void vscode.window.showInformationMessage('选区没有可重译的普通正文，已有草稿、只读公式和冲突段落不会被覆盖。');
    if(s.partialMode)void this.hydrateOnly(s,selected);
  }
  private translationLimit():number{
    const v=vscode.workspace.getConfiguration('bilingualStudio').get<number>('translationConcurrency',30);
    return Number.isInteger(v)&&v>=1&&v<=100?v:30;
  }
  private configureTranslationLimiter():Promise<void>{
    const next=this.limiterConfigWork.catch(()=>{}).then(async()=>{
      if(this.disposed)return;
      this.limiterState=await this.translationLimiter.configure(this.translationLimit());
      this.sendTranslationSnapshot();
    });
    this.limiterConfigWork=next;return next;
  }
  private sendTranslationSnapshot(){
    if(this.disposed||this.translationSnapshotTimer)return;
    this.translationSnapshotTimer=setTimeout(()=>{
      this.translationSnapshotTimer=undefined;this.sendSnapshot();
    },45);
  }
  private refreshLimiterStatus(){
    if(this.disposed||this.limiterStatusPending)return;
    this.limiterStatusPending=true;
    void this.translationLimiter.status(this.translationLimit()).then(status=>{
      this.limiterState=status;this.sendTranslationSnapshot();
    }).catch(()=>{}).finally(()=>{this.limiterStatusPending=false;});
  }
  private syncProgressPoll(){
    if(this.disposed)return;
    const working=this.activeTranslations.size>0||this.translationQueue.length>0;
    const cooling=(this.limiterState?.cooldownUntil??0)>Date.now();
    if((working||cooling)&&!this.progressPoll){
      this.progressPoll=setInterval(()=>{
        this.refreshLimiterStatus();
        if(!this.activeTranslations.size&&!this.translationQueue.length&&(this.limiterState?.cooldownUntil??0)<=Date.now()){
          if(this.progressPoll)clearInterval(this.progressPoll);this.progressPoll=undefined;
        }
      },350);
      this.progressPoll.unref();
    }else if(!working&&!cooling&&this.progressPoll){clearInterval(this.progressPoll);this.progressPoll=undefined;}
    this.refreshLimiterStatus();
  }
  private translationProgress(){
    const configured=this.translationLimit();
    const active=[...this.activeTranslations.values()].filter(a=>a.dispatched).length;
    return {configured,effective:Math.min(configured,this.limiterState?.effectiveLimit??configured),active,
      queued:this.translationQueue.length+this.activeTranslations.size-active,
      globalActive:Math.max(active,this.limiterState?.active??active),cooldownUntil:this.limiterState?.cooldownUntil??0};
  }
  private eligibleTask(q:TranslationTask):Mirror|undefined{
    const s=q.state;
    if(this.disposed||this.files.get(s.uri)!==s||s.doc.isClosed||s.directionRequiresChoice||s.directionTransition||q.direction!==s.direction||s.diskConflict||s.diskPending||s.initializing||s.translationPaused)return;
    const b=s.blocks.find(x=>x.id===q.blockId);
    if(!b||!b.source.editable||isNonReadingSource(b.source)||this.preambleBlocked(s.uri,b.source)||b.orphan||b.draft||b.correctionPending||b.translationStale&&!b.syncingStale||b.source.rawHash!==q.hash||b.request||b.historicalAuthorConflict&&(!q.refreshId||!b.historicalRefresh)||
      ['applying','conflict','revising','review','translating'].includes(b.status))return;
    if(!q.refreshId&&b.status==='synced'&&b.chinese)return;
    return b;
  }
  private liveTranslation(q:TranslationTask,a:ActiveTranslation):Mirror|undefined{
    const s=q.state;
    if(this.disposed||this.files.get(s.uri)!==s||s.doc.isClosed||s.directionRequiresChoice||q.direction!==s.direction||a.controller.signal.aborted||s.diskConflict||s.diskPending)return;
    const b=s.blocks.find(x=>x.id===q.blockId);
    return b&&b.source.editable&&!isNonReadingSource(b.source)&&!this.preambleBlocked(s.uri,b.source)&&!b.orphan&&!b.draft&&!b.correctionPending&&b.request===a.controller&&b.source.rawHash===q.hash?b:undefined;
  }
  private taskGroup(cfg:ProviderConfig,b:Mirror,q:TranslationTask):string{
    return this.translationKey(cfg,b)+':'+(q.refreshId??'ordinary');
  }
  private drain(){
    if(this.pumping||this.disposed)return;
    this.pumping=true;
    try{
      // A job is registered synchronously before any await. Equal content/batch
      // waits behind the leader rather than occupying otherwise useful workers.
      while(this.activeTranslations.size<this.translationLimit()&&this.translationQueue.length){
        let best=-1,bestScore=-1,bestBlock:Mirror|undefined,bestCfg:ProviderConfig|undefined,bestGroup='';
        for(let i=0;i<this.translationQueue.length;i++){
          const q=this.translationQueue[i],b=this.eligibleTask(q);
          if(!b){this.translationQueue.splice(i--,1);if(best>i+1)best--;continue;}
          const cfg=this.configProjection(q.state.doc),group=this.taskGroup(cfg,b,q);
          if(this.activeKeys.has(group))continue;
          const score=q.priority*2+Number(q.state.uri===this.activeUri);
          if(score>bestScore){best=i;bestScore=score;bestBlock=b;bestCfg=cfg;bestGroup=group;}
          if(score===9)break;
        }
        if(best<0||!bestBlock||!bestCfg)break;
        const q=this.translationQueue.splice(best,1)[0];
        // The scan/pick is synchronous; never start a stale or duplicate task.
        const b=this.eligibleTask(q);if(!b||b!==bestBlock)continue;
        const a:ActiveTranslation={controller:new AbortController(),groupKey:bestGroup,generation:this.providerGeneration,dispatched:false,attempts:0,resultReady:false};
        b.request=a.controller;b.status='translating';
        q.state.urgentBlocks?.delete(b.id);
        this.activeTranslations.set(q,a);this.activeKeys.add(a.groupKey);
        void this.runTranslation(q,b,a,bestCfg).catch(()=>{}).finally(()=>{
          this.activeTranslations.delete(q);this.activeKeys.delete(a.groupKey);
          this.sendTranslationSnapshot();this.drain();
        });
      }
    }finally{this.pumping=false;this.sendTranslationSnapshot();this.syncProgressPoll();}
  }
  private pauseTranslations(s:State,reason:string){
    if(this.disposed||this.files.get(s.uri)!==s||s.doc.isClosed)return;
    if(!s.translationPaused){s.translationPaused=reason;s.notice='翻译暂停：'+reason+' 已有译文、原文及草稿保持不变。检查设置后点击同步继续。';}
    const pending=this.translationQueue.filter(q=>q.state===s);
    this.translationQueue=this.translationQueue.filter(q=>q.state!==s);
    for(const q of pending){
      const b=s.blocks.find(x=>x.id===q.blockId&&x.source.rawHash===q.hash);
      if(b&&!b.draft&&!b.orphan&&!b.request&&b.source.editable){b.historicalRefresh=false;b.status='failed';b.reason='未发送：'+reason;}
    }
    for(const [q,a] of this.activeTranslations){
      if(q.state!==s||a.dispatched||a.resultReady)continue;
      const b=this.liveTranslation(q,a);if(!b)continue;
      a.controller.abort();b.request=undefined;b.historicalRefresh=false;b.status='failed';b.reason=(a.attempts?'未重试：':'未发送：')+reason;
    }
    // Already-sent jobs may still return successfully; preserve their result
    // rather than aborting paid work, but issue no new request for paused state.
  }
  private failWaitingDuplicates(q:TranslationTask,a:ActiveTranslation,reason:string){
    const rest:TranslationTask[]=[];
    for(const candidate of this.translationQueue){
      const b=this.eligibleTask(candidate);
      if(b&&this.taskGroup(this.configProjection(candidate.state.doc),b,candidate)===a.groupKey){
        b.status='failed';b.reason=reason;b.historicalRefresh=false;
      }else rest.push(candidate);
    }
    this.translationQueue=rest;
  }
    private async withModelPermit<T>(s:State,signal:AbortSignal,valid:()=>boolean,run:()=>Promise<T>):Promise<T>{
    const generation=this.providerGeneration;const check=()=>{if(this.offline())throw new OfflineTranslationMiss();if(generation!==this.providerGeneration||this.disposed||signal.aborted||this.files.get(s.uri)!==s||s.doc.isClosed||s.diskConflict||s.diskPending||!valid())throw new ProviderError('ABORTED','请求基准已变化。');};
    check();await this.limiterConfigWork;check();
    let permit:Awaited<ReturnType<GlobalTranslationLimiter['acquire']>>;
    try{permit=await this.translationLimiter.acquire(this.translationLimit(),signal);}catch(e){if(signal.aborted)throw new ProviderError('ABORTED','请求已取消。');throw new ProviderError('CONFIG','并发控制不可用，未发送请求。');}
    try{check();const out=await run();if(!signal.aborted)try{this.limiterState=await this.translationLimiter.reportSuccess(this.translationLimit());}catch{}return out;}
    catch(e){
      if(!signal.aborted&&e instanceof ProviderError&&(e.status===429||['NETWORK','TIMEOUT'].includes(e.code)||e.code==='HTTP'&&(e.status??0)>=500)){
        try{this.limiterState=await this.translationLimiter.backoff(this.translationLimit(),e.retryAfterMs,e.status===429?'rate':'network');}catch{throw new ProviderError('CONFIG','并发退避不可用，未继续发起请求。');}
      }
      throw e;
    }finally{let released=false;for(let i=0;i<3&&!released;i++)try{await permit.release();released=true;}catch{}if(!released)this.pauseTranslations(s,'本地并发许可释放失败，请重新加载 VS Code。');}
  }
  private async generateTranslation(q:TranslationTask,b:Mirror,a:ActiveTranslation,cfg:ProviderConfig,input:ReturnType<StudioController['translationInput']>,allowRetry=true):Promise<string>{
    const s=q.state,signal=a.controller.signal;
    const guard=()=>{
      if(this.offline())throw new OfflineTranslationMiss();
      if(!this.liveTranslation(q,a)||s.directionTransition||s.translationPaused||this.configProjection(s.doc).mode!==cfg.mode)
        throw new ProviderError('ABORTED','模型模式或当前英文已变化，已取消旧请求。');
    };
    // Only the actual cache-miss generator enters the shared network permit.
    // Cache hits and cross-window duplicate waits consume no network permits.
    let protocol:'single'|'segments'|'compact'='single';const segmentShapes:string[]=[];
    for(let attempt=0;;attempt++){
      const attemptStarted=Date.now();
      guard();
      try{await this.limiterConfigWork;}catch{throw new ProviderError('CONFIG','本地并发控制不可用，请检查插件设置后同步。');}
      guard();
      let permit:Awaited<ReturnType<GlobalTranslationLimiter['acquire']>>;
      try{permit=await this.translationLimiter.acquire(this.translationLimit(),signal);}
      catch(e){if(signal.aborted)throw new ProviderError('ABORTED','翻译已取消。');throw new ProviderError('CONFIG','本地并发控制暂不可用，未发送新的请求。');}
      let failure:unknown;
      try{
        guard();
        const {cfg:requestCfg,p}=await this.provider(s.doc);
        guard();if(requestCfg.mode!==cfg.mode)throw new ProviderError('ABORTED','当前模型模式已经改变。');
        a.generation=this.providerGeneration;a.dispatched=true;a.attempts++;this.sendTranslationSnapshot();
        const value=await p.translate(input,signal,{protocol});a.resultReady=true;
        if(!signal.aborted){
          try{this.limiterState=await this.translationLimiter.reportSuccess(this.translationLimit());}catch{}
        }
        return value;
      }catch(e){
        failure=e;
        if(!signal.aborted&&e instanceof ProviderError&&e.segmentDiagnostic){const shape=formatSegmentDiagnostic(e.segmentDiagnostic);if(shape){segmentShapes.push(shape);this.diagnostics?.record('retry',Date.now()-attemptStarted,e);}}
        if(!signal.aborted&&e instanceof ProviderError){
          const isRate=e.code==='HTTP'&&e.status===429;
          const isNetwork=['NETWORK','TIMEOUT'].includes(e.code)||(e.code==='HTTP'&&(e.status??0)>=500);
          if(isRate||isNetwork){
            // Publish the shared cooldown before releasing the request slot; a
            // different VS Code window cannot immediately stampede the endpoint.
            try{this.limiterState=await this.translationLimiter.backoff(this.translationLimit(),e.retryAfterMs,isRate?'rate':'network');}
            catch{throw new ProviderError('CONFIG','本地并发控制异常，翻译已暂停以避免额外请求。');}
          }
        }
      }finally{
        a.dispatched=false;
        let released=false;
        for(let i=0;i<3&&!released;i++){try{await permit.release();released=true;}catch{}}
        if(!released){
          // Keep a paid successful response eligible for publication; the
          // failed local permit is fail-closed until the owner restarts.
          this.pauseTranslations(s,'本地并发许可释放失败，请重新加载 VS Code 后同步。');
        }
        this.sendTranslationSnapshot();this.syncProgressPoll();
      }
      const canRetry=allowRetry&&attempt===0&&a.generation===this.providerGeneration&&!!this.liveTranslation(q,a)&&!s.translationPaused&&!signal.aborted;
      const retryProtocol:'segments'|'compact'|undefined=canRetry&&failure instanceof ProviderError&&failure.code==='SCHEMA'&&protocol==='single'?failure.translationFallback:undefined;
      const retryRate=canRetry&&failure instanceof ProviderError&&failure.code==='HTTP'&&failure.status===429&&(failure.retryAfterMs??0)<=60_000;
      if(retryProtocol)protocol=retryProtocol;
      if(!retryProtocol&&!retryRate){
        if(failure instanceof ProviderError&&failure.code==='SCHEMA'&&segmentShapes.length)failure.message='分段翻译未返回完整且有效的片段；已保护锁定标记和原文。脱敏协议诊断：'+segmentShapes.join(' | ');
        throw failure;
      }
      // At most ONE extra request per generation, for proven marker/segment failure OR
      // rate-limit (not both). Each actual attempt obtains a global permit;
      // ambiguous network/timeout/auth are never replayed blindly.
    }
  }
  private async generateIncremental(q:TranslationTask,b:Mirror,a:ActiveTranslation,cfg:ProviderConfig,input:ReturnType<StudioController['translationInput']>):Promise<string>{
    const plan=!q.refreshId&&(!this.testProvider||this.testProvider.translateSentences)?planSentences(input,b.source.atoms.map(x=>x.kind)):undefined;
    if(!plan){if(this.offline())throw new OfflineTranslationMiss();return this.generateTranslation(q,b,a,cfg,input);}
    try{
      const result=await resolveSentenceTranslation(plan,{mode:cfg.mode,memory:this.memory,signal:a.controller.signal,offline:this.offline()},async(items,signal)=>{
        const reqSignal=signal??a.controller.signal,s=q.state;
        if(this.offline())throw new OfflineTranslationMiss();
        if(!this.liveTranslation(q,a)||s.directionTransition||s.translationPaused)throw new ProviderError('ABORTED','句子增量翻译已过期。');
        try{await this.limiterConfigWork;}catch{throw new ProviderError('CONFIG','本地并发控制不可用。');}
        let permit:Awaited<ReturnType<GlobalTranslationLimiter['acquire']>>;
        try{permit=await this.translationLimiter.acquire(this.translationLimit(),reqSignal);}catch{if(reqSignal.aborted)throw new ProviderError('ABORTED','句子翻译取消。');throw new ProviderError('CONFIG','本地并发控制不可用。');}
        try{
          if(this.offline())throw new OfflineTranslationMiss();
          if(!this.liveTranslation(q,a)||s.directionTransition||s.translationPaused||this.configProjection(s.doc).mode!==cfg.mode)throw new ProviderError('ABORTED','句子增量翻译已过期。');
          const generation=this.providerGeneration;const {p,cfg:actual}=await this.provider(s.doc);
          if(this.offline()||reqSignal.aborted||!this.liveTranslation(q,a)||s.directionTransition||s.translationPaused||this.providerGeneration!==generation)throw new ProviderError('ABORTED','句子增量请求已过期。');
          if(actual.mode!==cfg.mode||!p.translateSentences)throw new ProviderError('SCHEMA','当前模型不支持句子对齐。');
          a.generation=this.providerGeneration;a.dispatched=true;a.attempts++;this.sendTranslationSnapshot();
          const out=await p.translateSentences(items,reqSignal);a.resultReady=true;
          if(!reqSignal.aborted)try{this.limiterState=await this.translationLimiter.reportSuccess(this.translationLimit());}catch{}
          return out;
        }catch(e){
          if(e instanceof ProviderError&&!reqSignal.aborted&&(e.code==='HTTP'&&e.status===429||['NETWORK','TIMEOUT'].includes(e.code)||e.code==='HTTP'&&(e.status??0)>=500)){
            try{this.limiterState=await this.translationLimiter.backoff(this.translationLimit(),e.retryAfterMs,e.status===429?'rate':'network');}catch{throw new ProviderError('CONFIG','本地并发退避不可用，翻译已暂停。');}
          }throw e;
        }finally{a.dispatched=false;let released=false;for(let i=0;i<3&&!released;i++)try{await permit.release();released=true;}catch{}if(!released)this.pauseTranslations(s,'本地并发许可释放失败，请重新加载 VS Code。');this.sendTranslationSnapshot();}
      });
      a.resultReady=true;
      if(result.reused)void this.usage.recordCacheHit(result.reused).catch(()=>{});
      return result.value;
    }catch(e){
      // Only an invalid aligned protocol is eligible for a single ordinary
      // paragraph fallback. Never reissue a request after auth, quota or network failure.
      if(!this.offline()&&a.generation===this.providerGeneration&&!a.controller.signal.aborted&&!!this.liveTranslation(q,a)&&!q.state.translationPaused&&((e instanceof ProviderError&&e.code==='SCHEMA')||e instanceof Error&&/^Invalid sentence batch|^Invalid reconstructed sentence locks$/.test(e.message))){
        return this.generateTranslation(q,b,a,cfg,input,false);
      }
      throw e;
    }
  }
  private lastOffline?:boolean;
  private applyOfflineChange(){
    const off=this.offline();if(this.lastOffline===off)return;this.lastOffline=off;this.providerGeneration++;this.abortCompatibility();this.readingProjections=new WeakMap();
    for(const s of this.files.values()){
      if(s.translationPaused!=='用户暂停')s.translationPaused=undefined;
      if(off)this.translationQueue=this.translationQueue.filter(q=>q.state!==s||!s.blocks.find(b=>b.id===q.blockId)?.historicalAuthorConflict);
      for(const b of s.blocks){
        if(b.historicalAuthorConflict&&off&&!b.draft&&(!b.request||![...this.activeTranslations].some(([q,a])=>q.state===s&&q.blockId===b.id&&a.controller===b.request&&a.resultReady))){b.request?.abort();b.request=undefined;this.retainHistoricalAuthor(b,b.retainedAuthorText??'');continue;}
        if(off&&b.request&&![...this.activeTranslations].some(([q,a])=>q.state===s&&q.blockId===b.id&&a.controller===b.request&&a.resultReady)){b.request.abort();b.request=undefined;b.status=b.draft?'draft':b.chinese?'synced':'idle';b.reason=undefined;}
        if(!off&&b.status==='failed'&&b.reason?.startsWith('离线模式')){b.status='idle';b.reason=undefined;}
      }
      void this.hydrateHistoricalAuthors(s);this.queueTranslations(s,false);
    }
    this.sendSnapshot();
  }
  private updateViewport(msg:any){
    const s=this.current();if(!s||!directionMatches(s,msg.direction)||s.directionTransition||s.policyTransition||s.refreshTransition||msg.documentUri!==s.uri||msg.version!==s.version||!Array.isArray(msg.visibleBlockIds))return;
    this.visibleBlocks=new Set(msg.visibleBlockIds.slice(0,300).filter((x:unknown)=>typeof x==='string'));
    for(const q of this.translationQueue)if(!q.refreshId&&q.priority<3)q.priority=this.visibleBlocks.has(q.blockId)?2:0;
    for(const state of (this.continuous?[...this.files.values()].filter(x=>this.projectFiles.some(f=>f.uri===x.uri)):[s])){
      if(state.partialMode&&state.viewportMode){
        const ids=new Set(state.blocks.filter(b=>this.visibleBlocks.has(b.id)&&!b.orphan).map(b=>b.id));
        if(ids.size){this.queueTranslations(state,false,ids);if(!state.figurePreviews?.size)this.updateFigures(state);}
      }
    }
    this.drain();
  }
  private researchSnapshot(s:State|undefined){
    const annotation=this.store.data.annotations.filter(a=>a.uri===s?.uri).map(a=>{const b=s?.blocks.find(b=>!b.orphan&&a.hash===b.source.rawHash&&a.start===b.source.start&&a.end===b.source.end);return {id:a.id,blockId:b?.id,baseHash:a.hash,text:a.text,stale:!b};});
    return {offline:this.offline(),projectContinuous:this.continuous,annotations:annotation,glossary:{...vscode.workspace.getConfiguration('bilingualStudio',s?.doc.uri).get<Record<string,string>>('glossary',{}),...this.privateGlossary(s?.doc)},history:this.store.data.researchRevisions.filter(x=>x.uri===s?.uri&&this.store.operation(x.id)?.status==='applied').slice(-100).map(x=>({id:x.id,blockId:x.blockId,title:x.summary,at:x.at,restorable:x.afterHash===hashText(s?.text??'')}))};
  }
  private lastResearchResult?:any;
  getResearchResultForTests(){return this.lastResearchResult;}
  private async researchResult(action:string,ok:boolean,message?:string,items?:any[],extra?:Record<string,unknown>){
    const result={type:'researchResult',action,ok,message,items,...extra};
    this.lastResearchResult=result;await this.panel?.webview.postMessage(result);this.sendSnapshot();return result;
  }
  private async revealRange(doc:vscode.TextDocument,start:number,end:number){
    if(start<0||end<start||end>doc.getText().length)return;
    const editor=vscode.window.visibleTextEditors.find(e=>e.document===doc)??await vscode.window.showTextDocument(doc,{preserveFocus:true,preview:false});
    const range=new vscode.Range(doc.positionAt(start),doc.positionAt(end));
    editor.selection=new vscode.Selection(range.start,range.end);editor.revealRange(range,vscode.TextEditorRevealType.InCenterIfOutsideViewport);
  }
  private researchBlock(msg:any){
    const active=this.current();if(!active)return undefined;
    const s=msg.documentUri===active.uri||msg.documentUri===undefined?active:this.continuous&&this.projectFiles.some(f=>f.uri===msg.documentUri)?this.files.get(msg.documentUri):undefined;
    const b=s?.blocks.find(b=>b.id===msg.blockId&&!b.orphan);return s&&b?{s,b}:undefined;
  }
  private async revealText(msg:any){
    const h=this.researchBlock(msg);if(!h||typeof msg.query!=='string'||msg.query.length>500||msg.baseHash&&msg.baseHash!==h.b.source.rawHash)return;
    const a=h.b.source,query=msg.query.trim();let at=query?a.source.indexOf(query):-1;
    if(at<0||a.source.lastIndexOf(query)!==at)await this.revealRange(h.s.doc,a.start,a.end);
    else await this.revealRange(h.s.doc,a.start+at,a.start+at+query.length);
  }
  private async researchProject(doc:vscode.TextDocument,entryPath=doc.uri.fsPath,rootPath?:string){
    const root=rootPath??(vscode.workspace.getWorkspaceFolder(doc.uri)?.uri.fsPath??path.dirname(entryPath));
    return loadProject(entryPath,root,{readBuffer:absolute=>{
      const canonical=(p:string)=>process.platform==='win32'?path.resolve(p).toLowerCase():path.resolve(p);const key=canonical(absolute);
      return vscode.workspace.textDocuments.find(d=>d.uri.scheme==='file'&&!d.isClosed&&canonical(d.uri.fsPath)===key)?.getText();
    }});
  }
  private uriForProject(uri:string){return vscode.Uri.file(vscode.Uri.parse(uri).fsPath).toString();}
  private async activeProject(s:State){
    const rootDoc=this.projectRoot&&this.projectFiles.some(f=>f.uri===s.uri)?this.files.get(this.projectRoot)?.doc:undefined;
    return this.researchProject(rootDoc??s.doc);
  }
  private researchItem(entry:{uri:string,start:number,end:number,text:string,kind:string,key?:string},text:string){
    const id=randomUUID(),uri=this.uriForProject(entry.uri);
    this.researchTargets.set(id,{uri,start:entry.start,end:entry.end,hash:hashText(text)});
    return {id,title:entry.key??entry.kind,kind:entry.kind,text:stripLatexComments(entry.text),uri,start:entry.start,end:entry.end};
  }
  private async navigateResearch(id:unknown){
    if(typeof id!=='string')return false;
    const target=this.researchTargets.get(id);if(!target)return false;
    const doc=await vscode.workspace.openTextDocument(vscode.Uri.parse(target.uri));
    if(hashText(doc.getText())!==target.hash)return false;
    await this.revealRange(doc,target.start,target.end);return true;
  }
  private async chooseOutput(extension:string,title:string){
    const uri=await vscode.window.showSaveDialog({title,saveLabel:'保存',filters:{[extension.toUpperCase()]:[extension]}});
    if(!uri)return undefined;
    if(uri.scheme!=='file'||path.extname(uri.fsPath).toLowerCase()!=='.'+extension)throw new Error('请选择正确的本地文件扩展名。');
    return uri.fsPath;
  }
  private async safeBackupWrite(filename:string,data:string){
    const temp=path.join(path.dirname(filename),'.bls-'+randomUUID()+'.tmp');
    try{const h=await fs.open(temp,'wx',0o600);try{await h.writeFile(data,'utf8');await h.sync();}finally{await h.close();}await fs.link(temp,filename);}
    catch(e){if((e as NodeJS.ErrnoException).code==='EEXIST')throw new Error('目标已存在。为保护原备份，请使用新文件名。');throw e;}
    finally{await fs.unlink(temp).catch(()=>{});}
  }
  private async exportRows(s:State):Promise<ExportRow[]>{
    let totalImages=0;
    const rows:ExportRow[]=[];
    const root=await fs.realpath(this.figureAssets.directory).catch(()=>undefined);
    for(const {state,b} of this.snapshotPairs(s)){
      if(b.orphan||b.source.presentation?.hidden)continue;
      const metadata=this.projectedPresentation(b.source)?.metadata;
      if(metadata&&!metadata.continuation){
        const label=({title:'标题',authors:'作者',affiliations:'单位',abstract:'摘要',keywords:'关键词'} as Record<string,string>)[metadata.family]??'文档信息';
        rows.push({english:metadata.en??metadata.shared??'',chinese:metadata.zh??metadata.shared,label,preserveSource:!!metadata.shared&&!metadata.paired});continue;
      }
      if(!b.source.editable&&!['math','table','figure','algorithm'].includes(b.source.kind))continue;
      const projection=this.readingProjection(b.source);
      const label=({paragraph:'正文',heading:'章节标题',math:'公式',figure:'插图',table:'表格',algorithm:'算法'} as Record<string,string>)[b.source.kind]??b.source.kind;
      const trustedTranslation=b.source.editable&&!b.translationStale&&!!b.chinese&&(!b.draft||b.draft.baseHash===b.source.rawHash)&&b.status!=='conflict';
      const translated=trustedTranslation?removeSourceCommentsFromMirrorText(b.chinese,projection.comments).replace(/\[\[LOCK_([A-Za-z0-9_-]+)\]\]/g,(_all,id)=>projection.atoms.find(a=>a.id===id)?.displayText??''):undefined;
      const row:ExportRow=b.direction==='zh-to-en'?{english:translated??(b.source.editable?'[Not translated / 未翻译]':'[Source retained / 原样保留]'),chinese:projection.source,label,preserveSource:!b.source.editable}:{english:projection.source,chinese:translated,label,preserveSource:!b.source.editable};
      if(b.source.kind==='table'){row.tables=tableViews(b.source,state.text).filter(t=>!t.reason).map(t=>({caption:(t.displayCaption??t.caption)&&stripLatexComments((t.displayCaption??t.caption)!),rows:t.rows.map(r=>r.cells.map(c=>stripLatexComments(c.displayTex??c.tex)))}));}
      if(b.source.kind==='figure'&&root){
        for(const g of state.figurePreviews?.get(b.id)?.images??[]){
          if(!g.assetPath)continue;
          try{
            const st=await fs.lstat(g.assetPath),actual=await fs.realpath(g.assetPath),relative=path.relative(root,actual),ext=path.extname(actual).toLowerCase();
            const mime=ext==='.png'?'image/png':ext==='.jpg'||ext==='.jpeg'?'image/jpeg':ext==='.webp'?'image/webp':undefined;
            if(!mime||st.isSymbolicLink()||!st.isFile()||!relative||relative==='..'||relative.startsWith('..'+path.sep)||path.isAbsolute(relative)||st.size>4*1024*1024||totalImages+st.size>24*1024*1024)continue;
            const data=await fs.readFile(actual);totalImages+=data.length;(row.images??=[]).push({data,mime,alt:stripLatexComments(g.caption??g.alt)});
          }catch{/* keep original escaped figure source when preview is unavailable */}
        }
      }
      rows.push(row);
    }
    return rows;
  }
  private async researchAction(msg:any){
    const action=typeof msg.action==='string'?msg.action:'',s=this.current();
    if(!s||s.directionTransition||(['richEdit','polish','merge','historyRestore'].includes(action)&&(s.directionRequiresChoice||!directionMatches(s,msg.direction)))||!vscode.workspace.isTrusted||msg.documentUri!==undefined&&msg.documentUri!==s.uri&&(!this.continuous||!this.projectFiles.some(f=>f.uri===msg.documentUri)||!['revealText','references','formula'].includes(action)))return;
    const res=(ok:boolean,message?:string,items?:any[],extra?:Record<string,unknown>)=>this.researchResult(action,ok,message,items,extra);
    const hit=this.researchBlock(msg),b=hit?.s===s?hit.b:undefined;
    try{
      switch(action){
        case 'revealText':{await this.revealText(msg);await res(true);break;}
        case 'offline':{
          if(msg.mode!=='on'&&msg.mode!=='off')return;
          await vscode.workspace.getConfiguration('bilingualStudio').update('offlineMode',msg.mode==='on',vscode.ConfigurationTarget.Global);
          this.applyOfflineChange();await res(true,msg.mode==='on'?'离线：仅使用历史译文，不调用模型。':'已恢复在线模式。');break;}
        case 'usage':{
          const usage=await this.usage.summary(),memory=await this.memory.stats();
          await res(true,'仅统计插件实际 HTTP 请求；未返回 Token 用量的服务不会估算费用。',
            [{title:'HTTP 请求',text:String(usage.attempts)},{title:'智能兼容请求',text:String(usage.byPhase['macro-compatibility'])},{title:'成功/失败/取消',text:usage.successes+'/'+usage.failures+'/'+usage.cancelled},{title:'缓存命中',text:String(usage.cacheHits)},{title:'已知 Token（输入 / 输出 / 合计）',text:[usage.promptTokens,usage.completionTokens,usage.totalTokens].map(x=>x===undefined?'未提供':String(x)).join(' / ')},{title:'本地记忆',text:memory.count+' 条'}],{usage,memory});break;}
        case 'annotate':{
          if(!b||msg.baseHash!==b.source.rawHash||typeof msg.text!=='string'||!msg.text.trim()||msg.text.length>10000||this.store.error)return;
          this.store.data.annotations.push({id:randomUUID(),uri:s.uri,hash:b.source.rawHash,start:b.source.start,end:b.source.end,text:msg.text.trim(),at:Date.now()});await this.persist();await res(true,'批注已保存在本地，不写入论文。');break;}
        case 'annotationDelete':{
          if(typeof msg.id!=='string'||this.store.error)return;
          this.store.data.annotations=this.store.data.annotations.filter(a=>a.id!==msg.id||a.uri!==s.uri);await this.persist();await res(true,'已删除该批注。');break;}
        case 'glossary':{
          if(msg.key===undefined){const glossary=this.researchSnapshot(s).glossary;await res(true,'本地项目术语库。',Object.entries(glossary).map(([key,text])=>({id:key,title:key,text})));break;}
          if(!validTerm(msg.key,msg.text)||this.store.error)throw new Error('术语或译名格式无效。');
          const key=this.projectKey(s.doc),existing=this.privateGlossary(s.doc);
          this.store.data.projectGlossaries[key]={...existing,[msg.key.trim()]:msg.text.trim()};await this.persist();await res(true,'术语已保存，仅影响新翻译或手动重译。');break;}
        case 'glossaryDelete':{
          if(typeof msg.key!=='string'||this.store.error)return;
          const key=this.projectKey(s.doc),terms={...this.privateGlossary(s.doc)};delete terms[msg.key];this.store.data.projectGlossaries[key]=terms;await this.persist();await res(true,'已删除自定义术语；内置默认术语保持不变。');break;}
        case 'consistency':case 'latexCheck':{
          const findings=action==='consistency'?checkScientificConsistency(s.text,s.uri):lintLatex(s.text,s.uri);this.researchTargets.clear();
          await res(true,findings.length?'静态检查发现 '+findings.length+' 处待人工核查项。':'静态检查未发现所支持范围内的问题。',findings.slice(0,500).map(f=>({...this.researchItem({uri:s.uri,start:f.start,end:f.end,text:f.message,kind:f.code},s.text),severity:f.severity})));break;}
        case 'references':case 'formula':{
          const project=await this.activeProject(s),index=buildResearchIndex(project);this.researchTargets.clear();
          const source=hit?.b.source;
          const rawAtom=source&&typeof msg.atomId==='string'?(source.atoms.find(a=>a.id===msg.atomId)?.text??formulaTargets(source).find(t=>t.id===msg.atomId)?.tex??(source.kind==='math'&&msg.atomId==='display'?source.source:undefined)):undefined;
          const key=typeof msg.key==='string'&&msg.key.trim()?msg.key.trim():rawAtom&&(action==='formula'?rawAtom.trim():/\{([^{}]+)\}\s*$/.exec(rawAtom)?.[1]);
          const entries=(key?lookupResearch(index,key):index.entries.filter(e=>action==='formula'?e.kind.includes('formula'):!e.kind.includes('formula'))).slice(0,500);
          const items=entries.map(e=>{const f=project.files.find(f=>f.uri===e.uri)??project.bibFiles.find(f=>f.uri===e.uri);return f?this.researchItem(e,f.text):{title:e.key,text:e.text,kind:e.kind};});
          await res(true,items.length?'本地索引：点击结果跳转精确源码。':'未找到可安全解析的本地引用或公式。',items);break;}
        case 'navigate':{
          const ok=await this.navigateResearch(msg.id);if(!ok)await res(false,'定位已过期，请重新执行索引或检查。');break;}
        case 'versions':case 'compareVersions':{
          const chosen=await vscode.window.showOpenDialog({title:'选择旧版论文主 .tex 文件',canSelectMany:false,canSelectFiles:true,canSelectFolders:false,filters:{LaTeX:['tex']}});
          if(!chosen?.length)return;if(chosen[0].scheme!=='file'||!chosen[0].fsPath.toLowerCase().endsWith('.tex'))return;
          const project=await this.activeProject(s),old=await loadProject(chosen[0].fsPath,path.dirname(chosen[0].fsPath));
          const compared=compareProjects(old,project),changes=compared.filter(c=>c.kind!=='unchanged');this.researchTargets.clear();
          await res(true,'版本对比（只读）：'+(compared.length-changes.length)+' 不变、'+changes.filter(c=>c.kind==='modified').length+' 修改、'+changes.filter(c=>c.kind==='added').length+' 新增、'+changes.filter(c=>c.kind==='deleted').length+' 删除。重复/跨文件移动保守列为增删。',changes.slice(0,500).map(c=>{
            const f=c.after&&project.files.find(x=>x.uri===c.after!.uri);
            return {...(f&&c.after?this.researchItem({uri:c.after.uri,start:c.after.start,end:c.after.end,text:c.after.source,kind:c.kind},f.text):{kind:c.kind}),title:c.kind,before:c.before&&stripLatexComments(c.before.source),after:c.after&&stripLatexComments(c.after.source),text:c.after?stripLatexComments(c.after.source):c.before?stripLatexComments(c.before.source):''};
          }));break;}
        case 'memoryExport':{
          const choice=await vscode.window.showWarningMessage('备份文件包含本地译文，可能包含未公开论文内容。请选择仅你可访问的位置。',{modal:true},'继续导出');if(choice!=='继续导出')return;
          const dest=await this.chooseOutput('json','导出翻译记忆');if(!dest)return;const backup=await this.memory.exportBackup();await this.safeBackupWrite(dest,JSON.stringify(backup));await res(true,'已导出 '+backup.entries.length+' 条翻译记忆。');break;}
        case 'memoryImport':{
          const chosen=await vscode.window.showOpenDialog({title:'导入翻译记忆备份（保留已有记录）',canSelectMany:false,canSelectFiles:true,filters:{JSON:['json']}});
          if(!chosen?.length||chosen[0].scheme!=='file')return;const st=await fs.lstat(chosen[0].fsPath);if(!st.isFile()||st.isSymbolicLink()||st.size>128*1024*1024)throw new Error('备份不是受支持的本地 JSON 文件。');
          let data:unknown;try{data=JSON.parse(await fs.readFile(chosen[0].fsPath,'utf8'));}catch{throw new Error('备份不是有效 JSON。');}const result=await this.memory.importBackup(data);await res(true,'新增 '+result.imported+' 条，保留现有 '+result.skipped+' 条。',undefined,{result});break;}
        case 'export':{
          const mode=msg.mode==='pdf'?'pdf':'html',choice=await vscode.window.showWarningMessage('导出包含当前镜像与英文稿件内容的本地文件，不联网。',{modal:true},'继续导出');
          if(choice!=='继续导出')return;const filename=await this.chooseOutput(mode,'导出中英文对照');if(!filename)return;
          const rows=await this.exportRows(s),title=path.basename(s.doc.uri.fsPath,'.tex');
          if(mode==='pdf')await writeBilingualPdf(rows,title,filename);else await writeBilingualHtml(rows,title,filename);
          await res(true,'已导出 '+mode.toUpperCase()+'；未调用翻译 API。');break;}
        case 'project':{
          if(msg.mode==='open'){await this.openProject(s.doc);await res(true,'已打开论文工程。');break;}
          if(msg.mode==='single'){this.projectIntent++;this.projectEpoch++;this.continuous=false;this.sendSnapshot();await res(true,'已切回单文件阅读。');break;}
          if(msg.mode==='continuous'){
            const intent=++this.projectIntent;let changed=false;
            // Opening the project can race a file watcher or background reindex.
            // Retrying the same live intent is safe; a different user action,
            // selected document or mode cancels it rather than overriding it.
            for(let attempt=0;attempt<3&&!this.disposed&&this.projectIntent===intent&&this.activeUri===s.uri;attempt++){
              if(attempt)await new Promise<void>(resolve=>setTimeout(resolve,100));
              if(this.disposed||this.projectIntent!==intent||this.activeUri!==s.uri)break;
              if(this.projectReindexTimer){clearTimeout(this.projectReindexTimer);this.projectReindexTimer=undefined;}
              changed=await this.openContinuous(s);if(changed)break;
            }
            await res(changed,changed?'多文件连续阅读已开启，可点击对应章节进入文件编辑。':'工程状态已变化，未开启连续阅读；请重新选择。');break;
          }
          break;}
        case 'history':{
          const records=this.store.data.researchRevisions.filter(r=>r.uri===s.uri&&(!msg.blockId||r.blockId===msg.blockId)&&this.store.operation(r.id)?.status==='applied').slice(-200).reverse();
          await res(true,'修订历史仅保存在本地；恢复需要当前全文与该修订完成状态一致。',records.map(r=>({id:r.id,title:r.summary,text:new Date(r.at).toLocaleString(),before:r.fragments.map(f=>stripLatexComments(f.before)).join('\n'),after:r.fragments.map(f=>stripLatexComments(f.after)).join('\n'),restorable:r.afterHash===hashText(s.text)})));break;}
        case 'historyRestore':{
          if(typeof msg.id!=='string')return;await this.restoreResearchRevision(s,msg.id);await res(true,'已恢复选定修订；可使用 VS Code 撤销。');break;}
        case 'richEdit':{
          if(!b)return;await this.beginExplicitRich(s,b,msg);break;}
        case 'polish':{
          if(!b||msg.baseHash!==b.source.rawHash)return;await this.prepareResearchPolish(s,b);break;}
        case 'merge':{
          if(!b||msg.baseHash!==b.source.rawHash&&msg.baseHash!==b.draft?.baseHash)return;await this.prepareResearchMerge(s,b);break;}
      }
    }catch(e){await res(false,safeError(e));}
  }
  private snapshotPairs(active:State):Array<{state:State;b:Mirror}>{
    const canShow=(state:State,b:Mirror)=>!this.preambleBlocked(state.uri,b.source)||!!b.draft||!!b.historicalAuthorConflict||!!b.manualConflict;
    if(!this.continuous||!this.projectSnapshot)return active.blocks.filter(b=>canShow(active,b)).map(b=>({state:active,b}));
    const result:Array<{state:State;b:Mirror}>=[],seen=new Set<string>();
    const index=new Map(this.projectFiles.map(f=>[f.uri,this.files.get(f.uri)]));
    const rowKeys=new Map<string,Map<string,Mirror>>();for(const [uri,state] of index)if(state)rowKeys.set(uri,new Map(state.blocks.filter(b=>!b.orphan).map(b=>[b.source.start+':'+b.source.end+':'+b.source.rawHash,b])));
    for(const o of this.projectSnapshot.order){
      const state=index.get(this.uriForProject(o.uri));if(!state)continue;
      const b=rowKeys.get(state.uri)?.get(o.block.start+':'+o.block.end+':'+o.block.rawHash);
      if(b&&canShow(state,b)&&!seen.has(b.id)){seen.add(b.id);result.push({state,b});}
    }
    // Live dirty blocks must never disappear during asynchronous project reindex.
    // Keep them visible until the updated include-order projection arrives.
    for(const f of this.projectFiles){
      const state=index.get(f.uri);if(!state)continue;
      for(const b of state.blocks)if(canShow(state,b)&&!seen.has(b.id)&&(!b.orphan||state===active)){seen.add(b.id);result.push({state,b});}
    }
    return result;
  }
  private async openContinuous(s:State):Promise<boolean>{
    const active=s.uri,epoch=++this.projectEpoch;const project=await this.activeProject(s);
    if(this.disposed||this.activeUri!==active||this.projectEpoch!==epoch)return false;
    const preambleOnly=new Set((project.preambleOnly??[]).map(u=>this.uriForProject(u)));
    const files=project.files.filter(f=>!preambleOnly.has(vscode.Uri.file(f.path).toString())||f.blocks.some(isPreambleReadingMetadata)||this.files.get(vscode.Uri.file(f.path).toString())?.blocks.some(b=>b.draft||b.historicalAuthorConflict||b.manualConflict)).map(f=>({uri:vscode.Uri.file(f.path).toString(),label:f.label}));
    for(const f of files){if(this.disposed||this.activeUri!==active||this.projectEpoch!==epoch)return false;
      if(f.uri===active||this.files.get(f.uri)&&!this.files.get(f.uri)!.doc.isClosed)continue;
      const doc=await vscode.workspace.openTextDocument(vscode.Uri.parse(f.uri));
      if(this.disposed||this.activeUri!==active||this.projectEpoch!==epoch)return false;
      if(doc.getText().length>textSizeLimit)continue;
      await this.openDocument(doc,false,false,true);
      const state=this.files.get(f.uri);
      if(state){state.partialMode=true;state.viewportMode=true;if(!preambleOnly.has(f.uri))void this.hydrateOnly(state,new Set());}
    }
    if(this.disposed||this.activeUri!==active||this.projectEpoch!==epoch)return false;
    this.projectRoot=vscode.Uri.file(project.entryPath).toString();this.projectSnapshot=project;this.readingProjections=new WeakMap();this.projectFiles=files;
    for(const f of files){const state=this.files.get(f.uri);if(state&&f.uri!==active){state.partialMode=true;state.viewportMode=true;}}
    this.continuous=true;
    // Known preamble dependencies cannot begin an ordinary translation job.
    // Genuine visible title/author metadata is still available by normal reading.
    this.translationQueue=this.translationQueue.filter(q=>{const b=q.state.blocks.find(x=>x.id===q.blockId);return !b||!this.preambleBlocked(q.state.uri,b.source);});
    for(const state of this.files.values())if(this.projectPreambleUri(state.uri))for(const b of state.blocks)if(this.preambleBlocked(state.uri,b.source)&&b.request){b.request.abort();b.request=undefined;if(b.status==='translating')b.status='idle';else if(b.status==='revising'){b.status=b.draft?'conflict':'readonly';b.proposal=undefined;}}
    for(const f of files)if(preambleOnly.has(f.uri)){const state=this.files.get(f.uri);if(state)void this.hydrateOnly(state,new Set());}
    this.selectedBlockId=undefined;this.sendSnapshot();return true;
  }
  private projectReindexTimer?:NodeJS.Timeout;
  private invalidateProjectDisplay(uri:string){
    if(!this.projectSnapshot||!this.projectRoot)return;
    if(!this.projectFiles.some(f=>f.uri===uri)&&!this.projectSnapshot.preambleDependencies?.some(u=>this.uriForProject(u)===uri))return;
    // Stop displaying potentially outdated inherited definitions immediately.
    this.abortCompatibility();
    this.projectSnapshot={...this.projectSnapshot,displayMacrosByUri:undefined,macroCompatibilityContext:undefined,macroCompatibilityEvidence:undefined};
    this.readingProjections=new WeakMap();this.projectEpoch++;this.scheduleProjectReindex();this.sendSnapshot();
  }
  private scheduleProjectReindex(){
    if(!this.projectRoot||this.projectReindexTimer)return;
    this.projectReindexTimer=setTimeout(async()=>{
      this.projectReindexTimer=undefined;const active=this.current(),previous=this.projectSnapshot;
      if(!active||!previous||!this.projectRoot)return;
      try{
        if(this.continuous){await this.openContinuous(active);return;}
        const root=this.projectRoot,epoch=++this.projectEpoch;
        const project=await this.researchProject(active.doc,previous.entryPath,previous.rootPath);
        if(this.disposed||this.projectRoot!==root||this.projectEpoch!==epoch)return;
        this.projectSnapshot=project;this.projectFiles=project.files.map(f=>({uri:vscode.Uri.file(f.path).toString(),label:f.label}));
        this.readingProjections=new WeakMap();this.sendSnapshot();
      }catch{this.sendSnapshot();}
    },350);
  }
  private nextDraftRevision(s:State,b:Mirror){
    return 1+Math.max(b.draft?.revision??0,...this.store.data.operations.filter(o=>o.uri===s.uri&&o.blockId===b.id).map(o=>o.revision),0);
  }
  private researchReady(s:State,b:Mirror){
    return !this.disposed&&this.files.get(s.uri)===s&&!s.doc.isClosed&&!s.diskConflict&&!s.diskPending&&!s.initializing&&!b.orphan&&!b.unverified&&!b.historicalAuthorConflict&&b.source.editable&&!isNonReadingSource(b.source)&&!this.preambleBlocked(s.uri,b.source)&&!this.store.error;
  }
  private async prepareResearchPolish(s:State,b:Mirror){
    const action='polish',result=(ok:boolean,message?:string)=>this.researchResult(action,ok,message);
    if(!this.researchReady(s,b)||b.draft||b.request||b.status==='applying')return result(false,'请先结束当前段落编辑。');
    if(this.offline())return result(false,'离线模式不调用学术润色 API。');
    const base=b.source,version=s.doc.version,req=new AbortController(),zh=b.chinese||modelText(base);
    b.request=req;b.status='revising';this.sendSnapshot();
    try{
      const {p}=await this.provider(s.doc);if(!p.polish)throw new Error('当前模型不提供学术润色。');
      const input=revisionModelInput({direction:s.direction,beforeEnglish:modelText(base),beforeChinese:zh,afterChinese:zh,blockId:b.id,slots:base.slots.map(x=>({id:x.id,text:x.text})),atoms:base.atoms.map(x=>({id:x.id,kind:x.kind,display:'[[LOCK_'+x.id+']]'}))},extractLatexComments(base.source));
      const out=await this.withModelPermit(s,req.signal,()=>s.doc.version===version&&s.blocks.find(x=>x.id===b.id)?.request===req,()=>p.polish!(input,req.signal));
      const live=s.blocks.find(x=>x.id===b.id);
      if(!live||live.request!==req||live.draft||req.signal.aborted||s.doc.version!==version||live.source.rawHash!==base.rawHash||!this.researchReady(s,live)){if(live?.request===req){live.request=undefined;live.status=live.draft?'draft':live.chinese?'synced':'idle';}return result(false,'源码或编辑状态已变化，未接收迟到润色。');}
      const safe=validateRevision(s.text,live.source,out.changes);
      live.request=undefined;if(!safe.edits.length){live.status=live.chinese?'synced':'idle';return result(true,'模型没有提出安全的修改。');}
      const revision=this.nextDraftRevision(s,live),draft:StoredDraft={direction:s.direction,uri:s.uri,id:live.id,kind:base.kind,source:base.source,sourceStart:base.start,sourceEnd:base.end,baseHash:base.rawHash,baseDocumentHash:hashText(s.text),baseChinese:zh,text:zh,revision,savedAt:Date.now(),operationType:'revise'};
      const end=base.end+safe.edits.reduce((n,e)=>n+e.text.length-(e.end-e.start),0);
      live.draft=draft;live.proposal={refreshAfter:true,operationType:'revise',operationId:randomUUID(),summary:'学术润色（须人工确认）：'+out.summary,englishBefore:base.source,englishAfter:safe.result.slice(base.start,end),uncertain:true,changes:out.changes,baseHash:base.rawHash,revision,draft:zh};
      live.status='review';draft.preparedResearch={id:live.proposal.operationId,summary:live.proposal.summary,baseHash:base.rawHash,documentHash:hashText(s.text),start:base.start,end:base.end,changes:out.changes};bindDraft(draft,base);draft.preparedResearch.binding=researchBinding(draft,base);this.store.putDraft(draft);await this.persist();await result(true,'已生成润色建议；核对事实和措辞后再确认写回。');
    }catch(e){
      const live=s.blocks.find(x=>x.id===b.id);if(live?.request===req){live.request=undefined;live.status=live.chinese?'synced':'idle';}
      await result(false,safeError(e));
    }
  }
  private async prepareResearchMerge(s:State,b:Mirror){
    const action='merge',d=b.draft;
    if(!d||d.explicitRichSource||d.operationType&&d.operationType!=='revise'||d.atomEdits?.length||!this.researchReady(s,b)||b.request||b.status==='applying'||b.source.kind!==d.kind)return this.researchResult(action,false,'该冲突涉及受保护的结构、公式或无法定位的源码，请保留草稿并手动核对。');
    if(d.baseHash===b.source.rawHash){await this.revise(s,b);return this.researchResult(action,true,'原基准未变，可继续现有审阅。');}
    if(hashText(d.source)!==d.baseHash)return this.researchResult(action,false,'原始共同基准不完整。');
    const base=parseSource(d.source,s.uri).find(x=>x.start===0&&x.end===d.source.length&&x.kind===d.kind&&x.editable);
    if(!base||!matchesBase(d,base,s.direction))return this.researchResult(action,false,'无法安全解析原基准。');
    const req=new AbortController(),version=s.doc.version,current=b.source,prior=b.mergeCandidate;
    b.request=req;b.status='revising';this.sendSnapshot();
    try{
      let proposed:string;
      if(prior&&prior.baseHash===d.baseHash&&prior.revision===d.revision&&prior.draft===d.text&&prior.operationType==='revise'&&!prior.atomEdits?.length){
        proposed=validateRevision(d.source,base,prior.changes).result;
      }else{
        if(this.offline())throw new OfflineTranslationMiss();
        const {p}=await this.provider(s.doc);
        const out=await this.withModelPermit(s,req.signal,()=>s.doc.version===version&&s.blocks.find(x=>x.id===b.id)?.request===req,()=>p.revise(revisionModelInput({direction:s.direction,beforeEnglish:modelText(base),beforeChinese:d.baseChinese,afterChinese:d.text,blockId:b.id,slots:base.slots.map(x=>({id:x.id,text:x.text})),atoms:base.atoms.map(x=>({id:x.id,kind:x.kind,display:'[[LOCK_'+x.id+']]'}))},extractLatexComments(base.source)),req.signal));
        proposed=validateRevision(d.source,base,out.changes).result;
      }
      const live=s.blocks.find(x=>x.id===b.id);
      if(!live||live.request!==req||req.signal.aborted||s.doc.version!==version||live.source.rawHash!==current.rawHash||live.draft?.revision!==d.revision||!this.researchReady(s,live)){if(live?.request===req){live.request=undefined;live.status='conflict';}return this.researchResult(action,false,'合并期间版本已改变，保留原草稿。');}
      const merged=mergeRevision(d.source,current.source,proposed,s.uri);
      if(merged.status==='conflict'){
        live.request=undefined;live.status='conflict';live.reason='存在重叠或无法安全验证的英文/中文修改。原草稿保留。';
        return this.researchResult(action,false,live.reason,merged.conflicts.map(c=>({title:c.reason,before:c.base,after:c.proposed,text:c.current})));
      }
      const next=parseSource(merged.result,s.uri).find(x=>x.start===0&&x.end===merged.result.length&&x.kind===current.kind&&x.editable);
      if(!next||next.slots.length!==current.slots.length)throw new Error('合并造成结构变化。');
      const changes:RevisionResult['changes']=[];
      for(let i=0;i<current.slots.length;i++){const old=current.slots[i],n=next.slots[i];if(old.text!==n.text)changes.push({slotId:old.id,expectedOldText:old.text,replacement:n.text});}
      const safe=validateRevision(s.text,current,changes),end=current.end+safe.edits.reduce((n,e)=>n+e.text.length-(e.end-e.start),0);
      live.proposal={refreshAfter:true,operationType:'revise',operationId:randomUUID(),summary:'三方非重叠合并（明确确认后写回，并重新核对译文）',englishBefore:current.source,englishAfter:safe.result.slice(current.start,end),uncertain:true,changes,baseHash:current.rawHash,revision:d.revision,draft:d.text};
      live.request=undefined;live.status='review';live.reason=undefined;d.preparedResearch={id:live.proposal.operationId,summary:live.proposal.summary,baseHash:current.rawHash,documentHash:hashText(s.text),start:current.start,end:current.end,changes};d.preparedResearch.binding=researchBinding(d,current);this.store.putDraft(d);await this.persist();await this.researchResult(action,true,'可安全合并不重叠的修改。确认前请检查英文差异。');
    }catch(e){
      const live=s.blocks.find(x=>x.id===b.id);if(live?.request===req){live.request=undefined;live.status='conflict';live.reason=safeError(e);}
      await this.researchResult(action,false,safeError(e));
    }
  }
  private async restoreResearchRevision(s:State,id:string){
    const record=this.store.data.researchRevisions.find(r=>r.id===id&&r.uri===s.uri&&this.store.operation(id)?.status==='applied');
    if(!record||this.store.error||s.diskConflict||s.diskPending||s.doc.isClosed||s.blocks.some(b=>b.draft))throw new Error('无可安全恢复的修订，或仍有待处理草稿。');
    const base=s.doc.getText(),safe=inverseRevision(base,record);
    const choice=await vscode.window.showWarningMessage('将精确还原所选修订的局部源码；保留其他字节。恢复后仍可撤销。',{modal:true},'确认恢复');if(choice!=='确认恢复')throw new Error('已取消恢复。');
    const work=this.commitQueue.catch(()=>{}).then(async()=>{
      if(this.disposed||this.files.get(s.uri)!==s||s.doc.isClosed||this.store.error||s.doc.getText()!==base||s.blocks.some(b=>b.draft)||s.diskConflict||s.diskPending)throw new Error('恢复前文件发生变化。');
      const doc=s.doc,version=doc.version;const beforeHash=hashText(base),afterHash=hashText(safe.result);
      const opId=randomUUID(),journal:StoredOperation={direction:s.direction,id:opId,uri:s.uri,blockId:record.blockId,baseHash:beforeHash,revision:1,beforeHash,afterHash,status:'pending',savedAt:Date.now()};
      this.store.putOperation(journal);this.store.data.researchRevisions.push({id:opId,uri:s.uri,blockId:record.blockId,summary:'恢复修订',at:Date.now(),beforeHash,afterHash,fragments:revisionFragments(base,safe.edits)});await this.persist();
      const editor=vscode.window.visibleTextEditors.find(e=>e.document===doc)??await vscode.window.showTextDocument(doc,{preserveFocus:true,preview:false});
      const disk=hashText(new TextDecoder('utf-8').decode(await vscode.workspace.fs.readFile(doc.uri)));
      if(this.disposed||this.files.get(s.uri)!==s||doc.isClosed||this.store.error||s.blocks.some(b=>b.draft)||s.diskConflict||s.diskPending||doc.version!==version||doc.getText()!==base||disk!==s.diskHash){journal.status='failed';await this.persist();throw new Error('恢复前源码或磁盘发生变化。');}
      const ok=await editor.edit(builder=>{for(const e of safe.edits)builder.replace(new vscode.Range(doc.positionAt(e.start),doc.positionAt(e.end)),e.text);},{undoStopBefore:true,undoStopAfter:true});
      if(!ok||doc.getText()!==safe.result){journal.status='failed';await this.persist();throw new Error('精确恢复失败。');}
      journal.status='applied';this.reconcile(s,doc);this.store.addHistory({at:Date.now(),uri:s.uri,blockId:record.blockId,operationId:opId,summary:'恢复修订',status:'applied'});await this.persist();this.sendSnapshot();
    });this.commitQueue=work;await work;
  }
    private prepareExplicitRich(s:State,b:Mirror,d:StoredDraft){
    if(!d.explicitRichSource||s.doc.isClosed||s.diskConflict||s.diskPending||b.orphan||this.store.error||d.baseHash!==b.source.rawHash||d.baseDocumentHash!==hashText(s.text)){
      b.status='conflict';b.reason='英文段落已经改变，原始 LaTeX 编辑草稿已保留。';return;
    }
    try{
      const safe=validateExplicitRichEdit(s.text,b.source,d.explicitRichSource);
      if(!safe.edits.length){b.status='draft';b.reason='未发现源码变化。';return;}
      const end=b.source.end+safe.edits.reduce((n,e)=>n+e.text.length-(e.end-e.start),0);
      const next=parseSource(safe.result,b.source.uri).find(x=>x.start===b.source.start&&x.end===end&&x.kind===b.source.kind);
      const preserve=!!next&&!!b.chinese&&modelText(next)===modelText(b.source)&&atomsPreserved(modelText(next),b.chinese);
      b.proposal={explicitRich:true,refreshAfter:!preserve,operationType:'revise',operationId:randomUUID(),summary:'用户主动编辑本段 LaTeX 公式、数值或正文（零模型请求；必须确认）',englishBefore:b.source.source,englishAfter:safe.result.slice(b.source.start,end),uncertain:true,changes:[],baseHash:d.baseHash,revision:d.revision,draft:d.text};
      b.status='review';b.reason=undefined;
    }catch(e){b.status='failed';b.reason=safeError(e);}
  }
  private async beginExplicitRich(s:State,b:Mirror,msg:any){
    if(!this.researchReady(s,b)||!isExplicitRichParagraph(b.source)||b.draft||b.request||msg.baseHash!==b.source.rawHash||typeof msg.text!=='string'||msg.text.length>16384)throw new Error('该段含保护结构、待处理草稿或已变化，不能直接替换；请定位英文精确编辑。');
    // Validate before durable staging, and again at confirmation after checking document hash.
    validateExplicitRichEdit(s.text,b.source,msg.text);
    const d:StoredDraft={direction:s.direction,uri:s.uri,id:b.id,kind:b.source.kind,source:b.source.source,sourceStart:b.source.start,sourceEnd:b.source.end,baseHash:b.source.rawHash,baseDocumentHash:hashText(s.text),baseChinese:b.chinese,text:b.chinese||modelText(b.source),explicitRichSource:msg.text,revision:this.nextDraftRevision(s,b),savedAt:Date.now(),operationType:'revise'};
    bindDraft(d,b.source);b.draft=d;b.status='draft';this.store.putDraft(d);this.prepareExplicitRich(s,b,d);await this.persist();
    await this.researchResult('richEdit',!!b.proposal,b.reason??'已生成确定性 LaTeX 修改，核对后确认。');
  }
  private readonly staticDiagnostics=vscode.languages.createDiagnosticCollection('bilingual-studio-static');
  private readonly lintTimers=new Map<string,NodeJS.Timeout>();
  private scheduleLint(s:State){
    if(this.lintTimers.has(s.uri))clearTimeout(this.lintTimers.get(s.uri)!);
    const timer=setTimeout(()=>{
      this.lintTimers.delete(s.uri);if(this.disposed||s.doc.isClosed||this.files.get(s.uri)!==s)return;
      if(!vscode.workspace.getConfiguration('bilingualStudio',s.doc.uri).get<boolean>('staticDiagnostics',true)){this.staticDiagnostics.delete(s.doc.uri);return;}
      try{
        const findings=lintLatex(s.text,s.uri).slice(0,300).map(f=>{
          const d=new vscode.Diagnostic(new vscode.Range(s.doc.positionAt(f.start),s.doc.positionAt(f.end)),f.message,f.severity==='error'?vscode.DiagnosticSeverity.Error:f.severity==='warning'?vscode.DiagnosticSeverity.Warning:vscode.DiagnosticSeverity.Information);
          d.source='Bilingual LaTeX Studio (静态)';d.code=f.code;return d;
        });this.staticDiagnostics.set(s.doc.uri,findings);
      }catch{this.staticDiagnostics.delete(s.doc.uri);}
    },450);this.lintTimers.set(s.uri,timer);
  }
  private async runTranslation(q:TranslationTask,b:Mirror,a:ActiveTranslation,cfg:ProviderConfig){
    const s=q.state,controller=a.controller,started=Date.now();let cacheHit=false;
    try{
      const input=this.translationInput(b),key=this.translationKey(cfg,b);
      const valid=(value:string)=>validTarget(input,value);
      const result=await this.memory.resolve({key,refreshId:q.refreshId,signal:controller.signal,validate:valid,
        loadLegacy:input.direction==='en-to-zh'?()=>this.legacyTranslations.lookup(cfg,input,valid):undefined},()=>this.generateIncremental(q,b,a,cfg,input));
      cacheHit=result.cacheHit;if(cacheHit)void this.usage.recordCacheHit(1).catch(()=>{});const zh=result.value;
      const live=this.liveTranslation(q,a);
      if(!live){if(a.attempts)this.diagnostics?.cancel('translate',Date.now()-started);return;}
      if(!validTarget(input,zh))throw new Error('译文锁定标记不完整，未覆盖原文。');
      if(!cacheHit&&a.attempts)this.diagnostics?.record('translate',Date.now()-started);
      if(cfg.mode==='mock'&&this.configProjection(s.doc).mode==='openai'){
        if(live.historicalAuthorConflict)this.retainHistoricalAuthor(live,live.retainedAuthorText??'');
        else {live.status='idle';live.reason=undefined;}
        live.request=undefined;if(!live.historicalAuthorConflict)this.queueTranslations(s,false,live.id);
      }else{
        if(live.manualConflict){
          if(!live.syncingStale&&!q.refreshId)return;
          const rows=this.store.manualTranslations(s.uri,s.direction).filter(r=>matchesManualTranslation(r,live.source,hashText(s.text),s.direction)).map(r=>retireManualTranslation(r,'sync'));
          try{for(const r of rows)this.store.putManualTranslation(r);this.clearManual(live);live.chinese=zh;live.translationOrigin=cfg.mode;live.status='synced';this.updateManualRecovery(s);await this.persist();}catch(e){this.store.data.manualTranslationRecords=(this.store.data.manualTranslationRecords??[]).filter(r=>!rows.some(x=>x.id===r.id&&x.revision===r.revision));if(this.liveTranslation(q,a)){live.chinese='';live.manualConflict=true;live.translationStale=true;}throw e;}
          if(!this.liveTranslation(q,a))return;
        }else if(live.manualRecord){
          if(!live.syncingStale&&!q.refreshId)return;
          const saved=live.manualRecord,retired=retireManualTranslation(saved,'sync');
          // Archive atomically with the new in-memory mirror. A native edit
          // arriving during persistence sees the new verified translation,
          // never a half-retired manual record.
          try{this.store.putManualTranslation(retired);this.clearManual(live);live.chinese=zh;live.translationOrigin=cfg.mode;live.status='synced';this.updateManualRecovery(s);await this.persist();}catch(e){this.store.data.manualTranslationRecords=(this.store.data.manualTranslationRecords??[]).filter(r=>r.id!==retired.id||r.revision!==retired.revision);if(this.liveTranslation(q,a))this.installManual(live,saved);else this.updateManualRecovery(s);throw e;}
          if(!this.liveTranslation(q,a))return;
        }
        this.clearHistoricalAuthor(live);live.chinese=zh;live.translationOrigin=cfg.mode;live.status='synced';live.request=undefined;live.reason=undefined;
      }
    }catch(e){
      const live=this.liveTranslation(q,a);
      if(!live){if(a.attempts)this.diagnostics?.cancel('translate',Date.now()-started);return;}
      if(!cacheHit&&a.attempts)this.diagnostics?.record('translate',Date.now()-started,e);
      if(a.generation!==this.providerGeneration||(e instanceof ProviderError&&e.code==='ABORTED')){
        if(live.historicalAuthorConflict)this.retainHistoricalAuthor(live,live.retainedAuthorText??'');
        else {live.status='idle';live.reason=undefined;}live.request=undefined;
        if(!live.historicalAuthorConflict&&!this.providerRefreshTimer&&!s.translationPaused)this.queueTranslations(s,false,live.id);
        return;
      }
      const reason=e instanceof OfflineTranslationMiss?'离线模式：本段暂无可验证历史译文，未请求 API。':safeError(e);live.status='failed';live.reason=reason;live.request=undefined;live.historicalRefresh=false;live.syncingStale=false;
      if(connectionFailure(e)){
        if(e instanceof ProviderError&&e.status===429)this.pauseTranslations(s,reason);
        else{
          const failedCfg=this.configProjection(s.doc);
          for(const other of this.files.values()){
            const c=this.configProjection(other.doc);
            if(c.mode===failedCfg.mode&&c.baseUrl===failedCfg.baseUrl&&c.model===failedCfg.model)this.pauseTranslations(other,reason);
          }
        }
      }else this.failWaitingDuplicates(q,a,reason);
    }finally{this.sendTranslationSnapshot();}
  }
  snapshot(){
    const s=this.current();
    const cfg=vscode.workspace.getConfiguration('bilingualStudio',s?.doc.uri);
    if(this.started&&Date.now()-this.smartConsentCheckedAt>1000&&!this.smartConsentWork)void this.refreshSmartConsent();
    const macroSnapshot=this.compatibility.snapshot(this.compatibilityCurrent()),smart=s?this.smartConfig(s):undefined;
    const smartStatus=(macroSnapshot as any)?.smart??{phase:'off',pending:0,accepted:0,unknown:0,cached:0,items:[]};
    const smartCompatibility=s&&smart?{...smartStatus,enabled:smart.bound,available:smart.available&&!!this.compatibilityCurrent(s.uri),phase:smart.bound&&!smart.active?'paused':smart.active?smartStatus.phase==='off'?'idle':smartStatus.phase:'off',service:smart.service,consentToken:this.smartToken(s),error:this.smartError??(smartStatus.phase==='error'?'智能识别未验证或请求失败；原文已保留，不会自动重复计费。':undefined)}:undefined;
    return {type:'snapshot',smartCompatibility,direction:s?.direction??'en-to-zh',directionRequiresChoice:!!s?.directionRequiresChoice,directionCacheOnly:!!s?.directionCacheOnly,sourceEditPolicy:s?.sourceEditPolicy??'sync',retainedTranslationCorrections:s?this.retainedCorrections(s):[],directionTransition:!!s?.directionTransition,documentUri:s?.uri??'',documentHash:s?hashText(s.text):'',version:s?.version??0,sessionEpoch:this.sessionEpoch,
      translationProgress:this.translationProgress(),references:s?.references,referenceVersion:s?.referenceVersion,mode:this.mode,providerMode:this.testProvider?'mock':cfg.get('providerMode','mock'),dirty:s?.doc.isDirty??false,notice:s?.notice??this.store.error,selectedBlockId:this.selectedBlockId,
      projectFiles:this.projectFiles,history:this.store.data.history.slice(-30),research:this.researchSnapshot(s),macroCompatibility:macroSnapshot,
      blocks:(s?this.snapshotPairs(s):[]).map(({state:s,b})=>{const active=s.uri===this.activeUri;const projection=this.readingProjection(b.source);const visibleSource=projection.source;const visibleMirror=(value:string)=>removeSourceCommentsFromMirrorText(value,projection.comments);const presentation=this.projectedPresentation(b.source);const display=(value:string|undefined,math=true)=>value===undefined?undefined:this.compatibilityProject(b.source,value,math);const macroCtx=!allowsMacroOccurrence(b.source)||this.preambleBlocked(s.uri,b.source)?undefined:this.compatibilityCurrent(s.uri);const canonicalTarget=macroCtx?this.canonicalMacroTarget(b):undefined;const inlineMacroProjections=!b.orphan&&macroCtx?this.compatibility.inlineProjections(macroCtx,b.source,canonicalTarget):[];return ({direction:b.direction,manualConflict:!!b.manualConflict,manualCorrection:!!b.manualCorrection,translationStale:!!b.translationStale,retainedMirrorText:b.retainedMirrorText,retainedMirrorCompatible:!!b.retainedMirrorCompatible,manualCorrectionSaving:!!b.correctionPending,macroPreviews:!b.orphan&&macroCtx?this.compatibility.previews(macroCtx,b.source):[],inlineMacroProjections,id:b.id,sourceUri:b.source.uri,sourceVersion:s?.version,kind:b.source.kind,presentation,source:visibleSource,displaySource:projection.displaySource,sourceMathProjections:projection.sourceMathProjections,displayMacros:this.effectiveDisplayMacros(b.source),algorithms:b.orphan?[]:projection.algorithms,chinese:!b.source.editable&&presentation?.hidden&&!b.draft?'':!b.source.editable&&presentation?.text!==undefined&&!b.draft?presentation.text:!b.source.editable&&(!b.chinese||b.chinese===b.source.source)?visibleSource:visibleMirror(b.chinese||modelText(b.source)),translationReady:b.source.editable&&!b.translationStale&&!b.historicalAuthorConflict&&!!b.chinese,
        figuresPending:s?.figurePreviews?.get(b.id)?.pending??false,figureCaption:s?.figurePreviews?.get(b.id)?.view.caption,figureDisplayCaption:display(s?.figurePreviews?.get(b.id)?.view.displayCaption??s?.figurePreviews?.get(b.id)?.view.caption),figureReason:s?.figurePreviews?.get(b.id)?.view.reason,figureEmbedded:(s?.figurePreviews?.get(b.id)?.view.embedded??[]).map(item=>({...item,text:display(item.text),nodes:item.nodes?.map(node=>({...node,label:display(node.label)??node.label})),edges:item.edges?.map(edge=>({...edge,label:display(edge.label)}))})),
        figures:(s?.figurePreviews?.get(b.id)?.images??[]).map(({assetPath,...graphic})=>({...graphic,displayCaption:display(s?.figurePreviews?.get(b.id)?.view.graphics.find(g=>g.id===graphic.id)?.displayCaption??graphic.caption),src:assetPath&&this.panel?this.panel.webview.asWebviewUri(vscode.Uri.file(assetPath)).toString():undefined})),
        unverifiedDraft:!!b.unverified,
        historicalAuthorConflict:!!b.historicalAuthorConflict,historicalTranslationPending:!!b.historicalRefresh,retainedAuthorText:active&&b.historicalAuthorConflict?b.retainedAuthorText:undefined,
        retainedChanges:active&&b.unverified&&b.draft?[
          ...(b.draft.atomEdits??[]).map(a=>stripLatexComments(a.text)),
          ...(b.draft.preparedResearch?.changes??[]).map(c=>stripLatexComments(c.expectedOldText)+' → '+stripLatexComments(c.replacement))
        ]:undefined,
        editable:!!(active&&!b.correctionPending&&(!b.translationStale||b.retainedMirrorCompatible)&&s.sourceEditPolicy!==undefined&&!s.directionRequiresChoice&&!s.directionTransition&&!b.unverified&&!b.historicalAuthorConflict&&b.source.editable&&!b.orphan&&!s?.diskConflict&&!s?.diskPending&&!s?.initializing&&!this.store.error),reason:b.reason??b.source.reason,
        inlineTargets:!active||b.historicalAuthorConflict||b.orphan||!b.source.editable||!s||s.doc.isClosed||s.diskConflict||s.diskPending||s.initializing||this.store.error||b.status==='applying'||b.status==='conflict'||(!!b.draft&&b.draft.operationType!=='revise')?[]:inlineTargets(b.source).map(target=>({...target,displayTex:target.kind==='formula'?display(target.tex):target.tex})),draftAtomEdits:!b.unverified&&b.draft?.operationType==='revise'?b.draft.atomEdits:undefined,draftBaseDocumentHash:b.draft?.baseDocumentHash,currentHash:b.source.rawHash,baseHash:b.draft?.baseHash??b.source.rawHash,status:b.status,draft:b.draft?(['formula','table'].includes(b.draft.operationType??'')?stripLatexComments(b.draft.text):visibleMirror(b.draft.text)):undefined,draftExplicitRichSource:active?b.draft?.explicitRichSource:undefined,draftKind:b.draft?.operationType??'revise',draftFormulaId:!b.unverified&&b.draft?.operationType==='formula'?b.draft.formulaId:undefined,draftTableId:!b.unverified&&b.draft?.operationType==='table'?b.draft.tableId:undefined,draftCellId:!b.unverified&&b.draft?.operationType==='table'?b.draft.cellId:undefined,revision:b.draft?.revision??0,
        formulas:b.orphan||['table','figure','algorithm'].includes(b.source.kind)?[]:formulaTargets(b.source).map(target=>({...target,displayTex:display(target.tex),editable:!!(active&&!b.historicalAuthorConflict&&s&&!s.doc.isClosed&&!s.diskConflict&&!s.diskPending&&!s.initializing&&!this.store.error&&b.status!=='applying'&&b.status!=='conflict'&&(!b.draft||b.draft.operationType==='formula'&&b.draft.formulaId===target.id&&b.draft.baseHash===b.source.rawHash&&b.draft.baseDocumentHash===hashText(s.text)))})),
        tables:b.orphan?[]:tableViews(b.source,s.text).map(table=>({...table,displayCaption:display(table.displayCaption??table.caption),rows:table.rows.map(row=>({...row,cells:row.cells.map(cell=>({...cell,displayTex:display(cell.displayTex??cell.tex),
          editable:!!(active&&cell.editable&&s&&!s.doc.isClosed&&!s.diskConflict&&!s.diskPending&&!s.initializing&&!this.store.error&&b.status!=='applying'&&b.status!=='conflict'&&
            (!b.draft||b.draft.operationType==='table'&&b.draft.tableId===table.id&&b.draft.cellId===cell.id&&b.draft.baseHash===b.source.rawHash&&b.draft.baseDocumentHash===hashText(s.text)))
        }))}))})),
        canRichEdit:active&&!s.directionRequiresChoice&&!s.directionTransition&&!b.historicalAuthorConflict&&!b.draft&&!b.orphan&&isExplicitRichParagraph(b.source)&&!s.diskConflict&&!s.diskPending&&!this.store.error,
        canInsert:active&&!b.translationStale&&!s.directionRequiresChoice&&!s.directionTransition&&!b.historicalAuthorConflict&&b.source.kind==='paragraph'&&b.source.editable&&!b.draft&&!b.orphan&&!s?.diskConflict&&!s?.diskPending,
        canDelete:active&&!b.translationStale&&!s.directionRequiresChoice&&!s.directionTransition&&!b.historicalAuthorConflict&&b.source.kind==='paragraph'&&b.source.editable&&!b.draft&&!b.orphan&&!s?.diskConflict&&!s?.diskPending&&b.source.atoms.every(a=>a.kind==='whitespace'),
        lastAppliedOperationId:this.store.data.operations.filter(o=>o.uri===s?.uri&&o.blockId===b.id&&o.status==='applied').at(-1)?.id,
        lastAppliedRevision:this.store.data.operations.filter(o=>o.uri===s?.uri&&o.blockId===b.id&&o.status==='applied').at(-1)?.revision,
        proposal:b.proposal?{operationType:b.proposal.operationType,atomEdits:b.proposal.atomEdits,operationId:b.proposal.operationId,summary:visibleMirror(b.proposal.summary),englishBefore:stripLatexComments(b.proposal.englishBefore),englishAfter:stripLatexComments(b.proposal.englishAfter),uncertain:b.proposal.uncertain}:undefined,
        atoms:projection.atoms,
        sourceStart:b.source.start,sourceEnd:b.source.end})})};
  }
  private sendSnapshot(){if(!this.disposed&&this.panel){this.panel.title=this.current()?.direction==='zh-to-en'?'英文论文镜像':'中文论文镜像';void this.panel.webview.postMessage(this.snapshot());}}
  private async persist(propagate=true){
    try{await this.store.save();}
    catch(e){const s=this.current();if(s)s.notice='草稿或操作记录保存失败：'+safeError(e);this.sendSnapshot();if(propagate)throw e;}
  }
  private ensurePanel(){
    if(this.panel){this.panel.reveal(undefined,true);return;}
    this.panel=vscode.window.createWebviewPanel('bilingualStudio.mirror','中文论文镜像',vscode.ViewColumn.Beside,{enableScripts:true,retainContextWhenHidden:true,localResourceRoots:[vscode.Uri.joinPath(this.context.extensionUri,'media'),vscode.Uri.joinPath(this.context.extensionUri,'public-assets'),vscode.Uri.file(this.figureAssets.directory)]});
    this.setupPanel(this.panel);
  }
  restorePanel(panel:vscode.WebviewPanel){
    this.panel=panel;panel.webview.options={enableScripts:true,localResourceRoots:[vscode.Uri.joinPath(this.context.extensionUri,'media'),vscode.Uri.file(this.figureAssets.directory)]};
    this.setupPanel(panel);
    const doc=vscode.window.visibleTextEditors.find(e=>allowedSource(e.document))?.document;
    if(doc)void this.openDocument(doc,false).catch(e=>this.notice(safeError(e)));
  }
  private setupPanel(panel:vscode.WebviewPanel){
    this.sessionEpoch+=1;this.abortCompatibility();this.readingProjections=new WeakMap();panel.webview.html=getStudioHtml(panel.webview,this.context.extensionUri);
    panel.webview.onDidReceiveMessage(m=>{void this.handleMessage(m).catch(e=>this.notice(safeError(e)));});
    panel.onDidDispose(()=>{if(this.panel===panel)this.panel=undefined;});
  }
  private async changeDirection(msg:any){
    const s=this.current(),next=msg.direction;
    const send=(ok:boolean,message:string)=>{void this.panel?.webview.postMessage({type:'translationDirectionResult',ok,direction:s?.direction??'en-to-zh',documentUri:s?.uri??'',sessionEpoch:this.sessionEpoch,message,notice:message});this.sendSnapshot();};
    if(!s||!['en-to-zh','zh-to-en'].includes(next)||msg.documentUri!==s.uri||msg.documentHash!==hashText(s.text)||msg.sessionEpoch!==this.sessionEpoch||s.initializing||s.directionTransition||s.policyTransition||s.refreshTransition||s.diskConflict||s.diskPending||s.doc.isClosed||this.store.error){send(false,'文档基准已变化，请重新选择翻译方向。');return;}
    if(next===s.direction&&!s.directionRequiresChoice){send(true,'当前翻译方向已选择。');return;}
    const hasDrafts=()=>s.blocks.some(b=>!!b.draft||!!b.proposal||b.correctionPending||b.status==='applying'||b.status==='revising')||this.store.data.drafts.some(d=>d.uri===s.uri);
    const ctx=this.compatibilityCurrent(s.uri),version=s.doc.version,hash=hashText(s.text);
    if(hasDrafts()){send(false,'已有草稿或待确认的修改，请先完成、复制或放弃，再切换翻译方向。');return;}
    s.directionTransition=true;this.sendSnapshot();
    try{
      if(ctx&&await this.compatibility.hasPendingDrafts(ctx)){send(false,'自定义宏存在待处理草稿或修改，请先完成或放弃。');return;}
      if(this.current()!==s||s.doc.version!==version||hashText(s.text)!==hash||hasDrafts()||s.diskConflict||s.diskPending){send(false,'源稿或草稿已有变化，请重新选择方向。');return;}
      const prior=this.store.documentDirection(s.uri);
      this.store.setDocumentDirection(s.uri,next,true);
      try{await this.persist();}catch(e){if(prior)this.store.setDocumentDirection(s.uri,prior.direction,prior.cacheOnlyUntilSync);else this.store.clearDocumentDirection(s.uri);throw e;}
      if(this.current()!==s||s.doc.isClosed||s.doc.version!==version||hashText(s.text)!==hash||hasDrafts()||s.diskConflict||s.diskPending){
        if(prior)this.store.setDocumentDirection(s.uri,prior.direction,prior.cacheOnlyUntilSync);else this.store.clearDocumentDirection(s.uri);await this.persist();send(false,'选择期间源文或草稿发生变化，已取消方向变更。');return;
      }
      this.abortCompatibility(s.uri);this.translationQueue=this.translationQueue.filter(q=>q.state!==s);
      for(const b of s.blocks)b.request?.abort();
      if(s.timer){clearTimeout(s.timer);s.timer=undefined;}
      s.direction=next;s.directionRequiresChoice=false;s.directionCacheOnly=true;s.translationPaused=undefined;s.urgentBlocks=new Set();
      // Replace all target IDs so old webview edits/requests cannot affect a
      // different language. Source bytes and all persistent histories stay put.
      s.blocks=this.newBlocks(s,parseSource(s.text,s.uri));this.updateManualRecovery(s);this.sessionEpoch++;this.selectedBlockId=undefined;this.visibleBlocks.clear();this.readingProjections=new WeakMap();
      s.notice='翻译方向已切换。先恢复精确的本地译文；点击同步才翻译其他缺失段落。';
      this.updateFigures(s,true);void this.updateReferences(s);
      send(true,s.notice);
    }catch(e){send(false,'方向切换失败：'+safeError(e));}
    finally{s.directionTransition=false;this.sendSnapshot();if(s.directionCacheOnly&&!s.directionRequiresChoice){void this.hydrateHistoricalAuthors(s);void this.hydrateOnly(s,new Set());}this.drain();}
  }
  private async changeSourceEditPolicy(msg:any){
    const s=this.current(),policy=msg.policy;
    const send=(ok:boolean,message:string)=>{void this.panel?.webview.postMessage({type:'sourceEditPolicyResult',ok,policy:s?.sourceEditPolicy??'sync',direction:s?.direction??'en-to-zh',documentUri:s?.uri??'',sessionEpoch:this.sessionEpoch,message});this.sendSnapshot();};
    if(!s||!['keep','sync'].includes(policy)||!directionMatches(s,msg.direction)||s.directionTransition||s.policyTransition||s.refreshTransition||msg.documentUri!==s.uri||msg.documentHash!==hashText(s.text)||msg.sessionEpoch!==this.sessionEpoch||s.initializing||s.doc.isClosed||this.store.error){send(false,'源文基准已变化，请重试。');return;}
    if(policy===s.sourceEditPolicy){send(true,'当前原稿修改策略已生效。');return;}
    s.policyTransition=true;const prior=s.sourceEditPolicy,priorDirection=this.store.documentDirection(s.uri),priorCacheOnly=s.directionCacheOnly;s.sourceEditPolicy=policy;this.store.setSourceEditPolicy(s.uri,policy);
    // Changes left deliberately untranslated under keep are not an implicit
    // request to fill the whole backlog when the strategy is switched back.
    if(!s.directionRequiresChoice){s.directionCacheOnly=true;s.urgentBlocks=new Set();for(const b of s.blocks)if(!b.chinese&&!b.draft)b.autoTracked=false;this.store.setDocumentDirection(s.uri,s.direction,true);}
    if(policy==='keep'){
      this.translationQueue=this.translationQueue.filter(q=>q.state!==s);if(s.timer){clearTimeout(s.timer);s.timer=undefined;}
      for(const [q,a] of this.activeTranslations)if(q.state===s){a.controller.abort();const b=s.blocks.find(b=>b.id===q.blockId&&b.request===a.controller);if(b){b.request=undefined;b.syncingStale=false;b.status=b.chinese&&!b.translationStale?'synced':'idle';}}
    }
    try{await this.persist();send(true,policy==='keep'?'仅修改原稿：已保留对侧，后续原稿保存不自动请求模型。':'同步另一侧：下次原稿修改保存时增量同步，人工校正仍需明确同步。');}
    catch(e){s.sourceEditPolicy=prior;s.directionCacheOnly=priorCacheOnly;this.store.setSourceEditPolicy(s.uri,prior);if(priorDirection)this.store.setDocumentDirection(s.uri,priorDirection.direction,priorDirection.cacheOnlyUntilSync);else this.store.clearDocumentDirection(s.uri);send(false,safeError(e));}
    finally{s.policyTransition=false;this.sendSnapshot();}
  }
  private async saveCorrection(s:State,b:Mirror,msg:any){
    const send=(ok:boolean,message:string)=>{void this.panel?.webview.postMessage({type:'translationCorrectionResult',ok,direction:s.direction,documentUri:s.uri,blockId:b.id,revision:msg.revision,sessionEpoch:this.sessionEpoch,message});this.sendSnapshot();};
    if(s.directionRequiresChoice||s.directionTransition||b.correctionPending||b.orphan||b.unverified||b.historicalAuthorConflict||b.status==='applying'||s.diskConflict||s.diskPending||s.initializing||this.store.error||msg.baseHash!==b.source.rawHash||typeof msg.text!=='string'||msg.baseDocumentHash!==undefined&&msg.baseDocumentHash!==hashText(s.doc.getText())||(normalizedInlineEdits(msg.atomEdits)?.length??1)>0||b.draft?.atomEdits?.length||!validTarget(this.translationInput(b),msg.text)){send(false,'仅保存译文要求当前源文、完整保护标记与纯文字修改；草稿已保留。');return;}
    const version=s.doc.version;
    try{
      if(!await this.saveDraft(s,b,msg)){send(false,'草稿或原稿已经变化，未覆盖任何内容。');return;}
      const live=s.blocks.find(x=>x.id===b.id),d=live?.draft;
      if(!live||live!==b||!d||d.revision!==msg.revision||d.text!==msg.text||d.baseDocumentHash!==hashText(s.doc.getText())||!matchesBase(d,b.source,s.direction)||s.doc.version!==version||d.atomEdits?.length){send(false,'原稿或草稿已变化，保留待处理草稿。');return;}
      const record=createManualTranslation(b.source,hashText(s.text),s.direction,d.text,'manual');
      const replaced=this.store.manualTranslations(s.uri,s.direction).filter(r=>matchesManualTranslation(r,b.source,hashText(s.text),s.direction));
      const retired=replaced.map(r=>retireManualTranslation(r,'replace'));
      b.correctionPending=true;b.request?.abort();b.request=undefined;b.proposal=undefined;this.sendSnapshot();
      try{for(const r of retired)this.store.putManualTranslation(r);this.store.putManualTranslation(record);this.store.deleteDraft(s.uri,b.id,s.direction);await this.persist();}
      catch(e){this.store.data.manualTranslationRecords=(this.store.data.manualTranslationRecords??[]).filter(r=>!(r.id===record.id&&r.revision===record.revision)&&!retired.some(x=>r.id===x.id&&r.revision===x.revision));if(!this.store.draft(s.uri,b.id,s.direction))this.store.putDraft(d);throw e;}
      const now=s.blocks.find(x=>x.id===b.id);
      if(now===b&&s.doc.version===version&&b.draft===d&&matchesManualTranslation(record,b.source,hashText(s.text),s.direction)){b.draft=undefined;b.proposal=undefined;b.mergeCandidate=undefined;b.reason=undefined;this.installManual(b,record);send(true,'已仅保存人工译文，源文件不变，未调用模型。');}
      else{if(now?.draft===d){this.store.putDraft(d);void this.persist(false);}this.updateManualRecovery(s);send(false,'人工译文已保留为历史记录；源文在保存时发生变化，请核对。');}
    }catch(e){send(false,'本地保存未完整确认，已保留草稿及可恢复记录：'+safeError(e));}
    finally{b.correctionPending=false;this.sendSnapshot();}
  }
  private syncStaleTranslation(s:State,b:Mirror,msg:any){
    if(!b.translationStale||(!b.manualRecord&&!b.manualConflict)||b.draft||b.orphan||b.request||s.directionTransition||s.directionRequiresChoice||msg.baseHash!==b.source.rawHash||s.diskConflict||s.diskPending)return;
    b.syncingStale=true;b.status='idle';b.reason=undefined;s.translationPaused=undefined;this.queueTranslations(s,false,b.id,undefined,true);this.sendSnapshot();
  }
  private async notice(text:string){const s=this.current();if(s)s.notice=text;await this.panel?.webview.postMessage({type:'notice',text});this.sendSnapshot();}
  private findBlock(m:any):{s:State;b:Mirror}|undefined{
    const s=this.current();
    if(!s||s.directionTransition||m.documentUri!==undefined&&m.documentUri!==s.uri||!directionMatches(s,m.direction)||m.sessionEpoch!==undefined&&m.sessionEpoch!==this.sessionEpoch||typeof m.blockId!=='string')return;
    const b=s.blocks.find(x=>x.id===m.blockId);return b?{s,b}:undefined;
  }
  private async saveDraft(s:State,b:Mirror,m:any):Promise<boolean>{
    if(isNonReadingSource(b.source)||this.preambleBlocked(s.uri,b.source))return false;
    if(s.directionRequiresChoice||s.directionTransition||b.correctionPending||b.direction!==s.direction||b.unverified||b.historicalAuthorConflict||b.orphan)return false;
    if(b.draft&&(!intactDraft(b.draft)||b.draft.baseHash===b.source.rawHash&&!matchesBase(b.draft,b.source,b.direction))){this.retainUnverified(b);return false;}
    if(typeof m.text!=='string'||m.text.length>100000||typeof m.baseHash!=='string'||!Number.isSafeInteger(m.revision)||m.revision<1)return false;
    if(!b.source.editable&&!b.draft||b.status==='applying'||b.draft?.explicitRichSource||b.draft?.operationType&&b.draft.operationType!=='revise')return false;
    // Older webviews do not know this field; never silently erase a staged
    // list on their behalf. A modern explicit [] means clear the atom draft.
    const atomEdits=normalizedInlineEdits(m.atomEdits===undefined?b.draft?.atomEdits:m.atomEdits);
    if(!atomEdits||m.baseDocumentHash!==undefined&&(typeof m.baseDocumentHash!=='string'||!/^([0-9a-f]{64})$/.test(m.baseDocumentHash)))return false;
    if(this.store.data.operations.some(o=>o.uri===s.uri&&directionMatches(s,o.direction)&&o.blockId===b.id&&o.revision===m.revision&&o.baseHash===m.baseHash&&o.status==='applied'))return false;
    if(b.draft&&m.revision<b.draft.revision)return false;
    if(b.draft&&m.revision===b.draft.revision){
      if(m.text!==b.draft.text||m.baseHash!==b.draft.baseHash||m.baseDocumentHash!==undefined&&m.baseDocumentHash!==b.draft.baseDocumentHash||!sameInlineEdits(atomEdits,b.draft.atomEdits))return false;
      return true;
    }
    // Keep the original common base forever until the user discards / resolves the conflict.
    const baseHash=b.draft?.baseHash??m.baseHash,baseChinese=b.draft?.baseChinese??removeSourceCommentsFromMirrorText(b.chinese,this.readingProjection(b.source).comments);
    if(b.draft&&(m.baseHash!==baseHash||m.baseDocumentHash!==undefined&&b.draft.baseDocumentHash!==undefined&&m.baseDocumentHash!==b.draft.baseDocumentHash))return false;
    b.request?.abort();b.request=undefined;b.proposal=undefined;b.mergeCandidate=undefined;
    const originalMap=b.draft?.mapHash;
    b.draft={direction:s.direction,operationType:'revise',uri:s.uri,id:b.id,kind:b.source.kind,source:b.draft?.source??b.source.source,sourceStart:b.draft?.sourceStart??b.source.start,sourceEnd:b.draft?.sourceEnd??b.source.end,baseHash,baseDocumentHash:b.draft?.baseDocumentHash??m.baseDocumentHash??hashText(s.text),baseChinese,text:m.text,atomEdits,revision:m.revision,savedAt:Date.now()};
    b.status=baseHash===b.source.rawHash&&!b.orphan&&!s.diskConflict&&!s.diskPending&&(!atomEdits.length||b.draft.baseDocumentHash===hashText(s.text))?'draft':'conflict';
    b.reason=b.status==='conflict'?'源文已变化，草稿已保留；请重新核对源文。':undefined;
    if(originalMap||baseHash===b.source.rawHash)bindDraft(b.draft,b.source,originalMap);
    else this.retainUnverified(b);
    this.store.putDraft(b.draft);await this.persist();this.sendSnapshot();return true;
  }
  private async revise(s:State,b:Mirror){
    const d=b.draft;
    if(isNonReadingSource(b.source)||this.preambleBlocked(s.uri,b.source)){if(d){b.status='conflict';b.proposal=undefined;b.reason='该内容属于非阅读结构，原草稿仍保留，请查看源码。';this.sendSnapshot();}return;}
    if(d&&(b.unverified||!intactDraft(d)||d.baseHash===b.source.rawHash&&!matchesBase(d,b.source,b.direction))){this.retainUnverified(b);this.sendSnapshot();return;}
    if(b.status==='revising'&&b.request&&!b.request.signal.aborted)return;
    if(d?.explicitRichSource){this.prepareExplicitRich(s,b,d);this.sendSnapshot();return;}
    if(d?.operationType==='formula'){this.prepareFormulaProposal(s,b);this.sendSnapshot();return;}
    if(d?.operationType==='table'){this.prepareTableProposal(s,b);this.sendSnapshot();return;}
    if(d?.operationType==='insert'||d?.operationType==='delete'){await this.reviseStructure(s,b);return;}
    if(!d||b.translationStale||b.orphan||!b.source.editable||s.diskConflict||s.diskPending||s.doc.isClosed||d.baseHash!==b.source.rawHash){
      b.status='conflict';b.reason='无法验证原始源文版本，拒绝写回。';this.sendSnapshot();return;
    }
    if(!d.baseChinese.trim()){
      b.status='conflict';b.reason='此前没有经过验证的译文基准，不能生成可靠写回建议。草稿已保留；请先复制草稿，再重新翻译并编辑。';this.sendSnapshot();return;
    }
    const src=modelText(b.source);
    if(!validTarget(this.translationInput(b),d.text)){
      b.status='failed';b.reason='不能删除、复制或重排锁定公式、数字、引用或命令标记。';this.sendSnapshot();return;
    }
    const explicit=normalizedInlineEdits(d.atomEdits);
    if(!explicit){b.status='failed';b.reason='符号草稿无效，未触碰原稿。';this.sendSnapshot();return;}
    if(b.proposal?.operationType==='revise'&&b.proposal.revision===d.revision&&b.proposal.draft===d.text&&sameInlineEdits(b.proposal.atomEdits,explicit)){
      this.sendSnapshot();return;
    }
    const unchangedProse=d.text===removeSourceCommentsFromMirrorText(d.baseChinese,extractLatexComments(b.source.source));
    if(!explicit.length&&unchangedProse){b.status='draft';b.reason='没有内容修改，无需请求模型。';this.sendSnapshot();return;}
    if(explicit.length&&d.baseDocumentHash!==hashText(s.doc.getText())){
      b.status='conflict';b.proposal=undefined;b.reason='符号编辑基准已变化，草稿已保留。';this.sendSnapshot();return;
    }
    // Validate explicit local edits BEFORE spending a model request. In an
    // atom-only submission the mask is unchanged, so the provider is bypassed.
    if(explicit.length){
      try{
        const safe=validateInlineRevision(s.doc.getText(),b.source,[],explicit);
        if(unchangedProse){
          if(!safe.edits.length)throw new Error('没有实际的符号或数据改动。');
          const end=b.source.end+safe.edits.reduce((n,e)=>n+e.text.length-(e.end-e.start),0);
          b.proposal={operationType:'revise',atomEdits:explicit,operationId:randomUUID(),summary:'本地符号/数据/公式修改，无模型请求，需明确确认。',englishBefore:b.source.source,englishAfter:safe.result.slice(b.source.start,end),uncertain:true,baseHash:d.baseHash,revision:d.revision,draft:d.text,changes:[]};
          b.status='review';b.reason=undefined;b.request=undefined;this.sendSnapshot();return;
        }
      }catch(e){b.status='failed';b.reason=safeError(e);b.proposal=undefined;this.sendSnapshot();return;}
    }
    const req=new AbortController();b.request?.abort();b.request=req;b.status='revising';b.proposal=undefined;this.sendSnapshot();
    const started=Date.now();
    try{
      const {cfg,p}=await this.provider(s.doc);
      if(req.signal.aborted||s.diskConflict||s.diskPending||s.doc.isClosed){this.diagnostics?.cancel('revise',Date.now()-started);return;}
      const out=await this.withModelPermit(s,req.signal,()=>s.blocks.find(x=>x.id===b.id)?.request===req,()=>p.revise(revisionModelInput({direction:s.direction,beforeEnglish:src,beforeChinese:d.baseChinese,afterChinese:d.text,blockId:b.id,
        slots:b.source.slots.map(x=>({id:x.id,text:x.text})),atoms:b.source.atoms.map(x=>({id:x.id,kind:x.kind,display:'[[LOCK_'+x.id+']]'}))},extractLatexComments(b.source.source)),req.signal));
      const live=s.blocks.find(x=>x.id===b.id);
      if(!live||live.request!==req||req.signal.aborted||live.draft?.revision!==d.revision||live.draft.text!==d.text||!sameInlineEdits(live.draft.atomEdits,explicit)||explicit.length>0&&d.baseDocumentHash!==hashText(s.doc.getText())||live.source.rawHash!==d.baseHash||live.orphan||s.diskConflict||s.diskPending||s.doc.isClosed){this.diagnostics?.cancel('revise',Date.now()-started);return;}
      const safe=explicit.length?validateInlineRevision(s.doc.getText(),live.source,out.changes,explicit):validateRevision(s.doc.getText(),live.source,out.changes);
      this.diagnostics?.record('revise',Date.now()-started);
      const spanEnd=live.source.end+safe.edits.reduce((n,x)=>n+x.text.length-(x.end-x.start),0);
      const englishAfter=safe.result.slice(live.source.start,spanEnd);
      const highRisk=out.changes.some(c=>numOrClaim.test(c.expectedOldText)||numOrClaim.test(c.replacement));
      live.proposal={operationType:'revise',atomEdits:explicit,operationId:randomUUID(),summary:(explicit.length?'包含用户明确修改的公式/符号/数据，必须确认。 ':'')+out.summary,englishBefore:live.source.source,englishAfter,uncertain:out.uncertain||highRisk||explicit.length>0,baseHash:d.baseHash,revision:d.revision,draft:d.text,changes:out.changes};
      live.status='review';live.request=undefined;this.sendSnapshot();
      // A mirror text edit now always carries an explicit semantic intent.
      // Even with a legacy auto-writeback setting, show its source proposal.
      // Local correction uses saveCorrection and cannot reach this path.
    }catch(e){
      this.diagnostics?.record('revise',Date.now()-started,e);
      const live=s.blocks.find(x=>x.id===b.id);
      if(live&&live.request===req&&!req.signal.aborted&&live.draft?.revision===d.revision){
        live.status='failed';live.reason=safeError(e);live.request=undefined;this.sendSnapshot();
      }
    }
  }
  private async beginFormula(s:State,b:Mirror,msg:any){
    if(msg.documentUri!==s.uri||typeof msg.formulaId!=='string'||msg.formulaId.length>128||
      typeof msg.text!=='string'||msg.text.length>16384||msg.baseHash!==b.source.rawHash||
      b.orphan||s.diskConflict||s.diskPending||s.doc.isClosed||this.store.error||b.status==='applying'||b.status==='conflict')return;
    if(b.source.kind==='table'||b.source.kind==='figure')return;
    const target=formulaTargets(b.source).find(f=>f.id===msg.formulaId);
    if(!target)return;
    const existing=b.draft;
    if(existing&&(existing.operationType!=='formula'||existing.formulaId!==target.id||existing.baseHash!==b.source.rawHash||
        existing.baseDocumentHash!==hashText(s.doc.getText())))return;
    // Replaying identical formula submission never replaces a valid proposal ID.
    if(existing&&existing.text===msg.text){if(!b.proposal)this.prepareFormulaProposal(s,b);this.sendSnapshot();return;}
    if(!existing&&target.tex===msg.text)return;
    const revision=Math.max(existing?.revision??0,...this.store.data.operations.filter(o=>o.uri===s.uri&&o.blockId===b.id).map(o=>o.revision))+1;
    const d:StoredDraft={direction:s.direction,operationType:'formula',formulaId:target.id,uri:s.uri,id:b.id,kind:b.source.kind,
      source:b.source.source,sourceStart:b.source.start,sourceEnd:b.source.end,baseHash:b.source.rawHash,
      baseDocumentHash:hashText(s.doc.getText()),baseChinese:existing?.baseChinese??b.chinese,text:msg.text,revision,savedAt:Date.now()};
    b.request?.abort();b.request=undefined;b.draft=d;b.proposal=undefined;b.reason=undefined;b.status='draft';
    bindDraft(d,b.source);this.store.putDraft(d);await this.persist();
    const live=s.blocks.find(x=>x.id===b.id);
    if(live&&live.draft?.revision===revision&&live.draft.operationType==='formula'&&live.draft.formulaId===target.id){
      this.prepareFormulaProposal(s,live);
    }
    this.sendSnapshot();
  }
  /** Formula edits are strictly local. Never call a model or auto-apply even in auto mode. */
  private prepareFormulaProposal(s:State,b:Mirror){
    const d=b.draft;
    if(d&&!matchesBase(d,b.source,b.direction)){this.retainUnverified(b);return;}
    if(!d||d.operationType!=='formula'||typeof d.formulaId!=='string'||b.orphan||s.diskConflict||s.diskPending||
        s.doc.isClosed||b.source.kind==='table'||b.source.kind==='figure'||b.source.rawHash!==d.baseHash||d.baseDocumentHash!==hashText(s.doc.getText())||this.store.error){
      b.proposal=undefined;b.status='conflict';b.reason='公式编辑的源文基准已变化；草稿已保留。';return;
    }
    if(b.proposal?.operationType==='formula'&&b.proposal.revision===d.revision&&b.proposal.draft===d.text)return;
    b.proposal=undefined;
    try{
      const safe=validateFormulaEdit(s.doc.getText(),b.source,d.formulaId,d.text);
      if(!safe.edits.length)throw new Error('公式未发生变化。');
      const spanEnd=b.source.end+safe.edits.reduce((n,e)=>n+e.text.length-(e.end-e.start),0);
      b.proposal={operationType:'formula',formulaId:d.formulaId,newEnglish:d.text,operationId:randomUUID(),
        summary:'本地公式修改：严格限定目标公式，须显式确认。',englishBefore:b.source.source,
        englishAfter:safe.result.slice(b.source.start,spanEnd),uncertain:true,
        baseHash:d.baseHash,revision:d.revision,draft:d.text,changes:[]};
      b.status='review';b.reason=undefined;
    }catch(e){b.status='failed';b.reason=safeError(e);}
  }
  /** Table cell edits are exact local transactions, never model requests. */
  private async beginTable(s:State,b:Mirror,msg:any){
    if(msg.documentUri!==s.uri||typeof msg.tableId!=='string'||msg.tableId.length>128||
      typeof msg.cellId!=='string'||msg.cellId.length>128||typeof msg.text!=='string'||msg.text.length>16384||
      msg.baseHash!==b.source.rawHash||b.source.kind!=='table'||b.source.editable||
      b.orphan||s.diskConflict||s.diskPending||s.doc.isClosed||this.store.error||b.status==='applying'||b.status==='conflict')return;
    const table=tableViews(b.source,s.text).find(t=>t.id===msg.tableId);
    const target=table?.rows.flatMap(row=>row.cells).find(cell=>cell.id===msg.cellId&&cell.editable);
    if(!table||!target)return;
    const existing=b.draft;
    if(existing&&(existing.operationType!=='table'||existing.tableId!==table.id||existing.cellId!==target.id||
        existing.baseHash!==b.source.rawHash||existing.baseDocumentHash!==hashText(s.doc.getText())))return;
    if(existing&&existing.text===msg.text){if(!b.proposal)this.prepareTableProposal(s,b);this.sendSnapshot();return;}
    if(!existing&&target.tex===msg.text)return;
    const revision=Math.max(existing?.revision??0,...this.store.data.operations.filter(o=>o.uri===s.uri&&o.blockId===b.id).map(o=>o.revision))+1;
    const d:StoredDraft={direction:s.direction,operationType:'table',tableId:table.id,cellId:target.id,uri:s.uri,id:b.id,kind:b.source.kind,
      source:b.source.source,sourceStart:b.source.start,sourceEnd:b.source.end,baseHash:b.source.rawHash,
      baseDocumentHash:hashText(s.doc.getText()),baseChinese:existing?.baseChinese??b.source.source,text:msg.text,revision,savedAt:Date.now()};
    b.request?.abort();b.request=undefined;b.draft=d;b.proposal=undefined;b.reason=undefined;b.status='draft';
    bindDraft(d,b.source);this.store.putDraft(d);await this.persist();
    const live=s.blocks.find(x=>x.id===b.id);
    if(live&&live.draft?.revision===revision&&live.draft.operationType==='table'&&live.draft.tableId===table.id&&live.draft.cellId===target.id){
      this.prepareTableProposal(s,live);
    }
    this.sendSnapshot();
  }
  private prepareTableProposal(s:State,b:Mirror){
    const d=b.draft;
    if(d&&!matchesBase(d,b.source,b.direction)){this.retainUnverified(b);return;}
    if(!d||d.operationType!=='table'||typeof d.tableId!=='string'||typeof d.cellId!=='string'||b.orphan||
        b.source.kind!=='table'||b.source.editable||s.diskConflict||s.diskPending||s.doc.isClosed||
        b.source.rawHash!==d.baseHash||d.baseDocumentHash!==hashText(s.doc.getText())||this.store.error){
      b.proposal=undefined;b.status='conflict';b.reason='表格或文档基准已变化，草稿已保留。';return;
    }
    if(b.proposal?.operationType==='table'&&b.proposal.revision===d.revision&&b.proposal.draft===d.text)return;
    b.proposal=undefined;
    try{
      const safe=validateTableCellEdit(s.doc.getText(),b.source,d.tableId,d.cellId,d.text);
      if(!safe.edits.length)throw new Error('表格单元格未发生变化。');
      const spanEnd=b.source.end+safe.edits.reduce((n,e)=>n+e.text.length-(e.end-e.start),0);
      b.proposal={operationType:'table',tableId:d.tableId,cellId:d.cellId,newEnglish:d.text,operationId:randomUUID(),
        summary:'本地表格单元格修改，仅变更目标内容，需明确确认。',englishBefore:b.source.source,
        englishAfter:safe.result.slice(b.source.start,spanEnd),uncertain:true,
        baseHash:d.baseHash,revision:d.revision,draft:d.text,changes:[]};
      b.status='review';b.reason=undefined;
    }catch(e){b.status='failed';b.reason=safeError(e);}
  }
  private async beginStructure(s:State,b:Mirror,msg:any,operationType:'insert'|'delete'){
    if(isNonReadingSource(b.source)||this.preambleBlocked(s.uri,b.source))return;
    if(b.draft||b.orphan||s.diskConflict||s.diskPending||s.doc.isClosed||!b.source.editable||!b.chinese||b.status!=='synced'||b.source.kind!=='paragraph'||msg.baseHash!==b.source.rawHash)return;
    if(operationType==='insert'&&(typeof msg.text!=='string'||!msg.text.trim()||msg.text.length>10000))return;
    const revision=Math.max(0,...this.store.data.operations.filter(o=>o.uri===s.uri&&o.blockId===b.id).map(o=>o.revision))+1;
    const d:StoredDraft={direction:s.direction,operationType,uri:s.uri,id:b.id,kind:b.source.kind,source:b.source.source,sourceStart:b.source.start,sourceEnd:b.source.end,
      baseHash:b.source.rawHash,baseDocumentHash:hashText(s.text),baseChinese:b.chinese,text:operationType==='insert'?msg.text:'',revision,savedAt:Date.now()};
    b.request?.abort();b.request=undefined;bindDraft(d,b.source);b.draft=d;b.status='draft';this.store.putDraft(d);await this.persist();this.sendSnapshot();
    await this.reviseStructure(s,b);
  }
  private async reviseStructure(s:State,b:Mirror){
    const d=b.draft;
    if(isNonReadingSource(b.source)||this.preambleBlocked(s.uri,b.source)){if(d){b.status='conflict';b.proposal=undefined;b.reason='该内容属于非阅读结构，原草稿仍保留，请查看源码。';this.sendSnapshot();}return;}
    if(!d||d.operationType!=='insert'&&d.operationType!=='delete'||b.orphan||s.diskConflict||s.diskPending||s.doc.isClosed||b.source.rawHash!==d.baseHash){
      b.status='conflict';b.reason='结构操作的源文基准已变化。';this.sendSnapshot();return;
    }
    const kind=d.operationType,request=new AbortController();b.request?.abort();b.request=request;b.status='revising';b.proposal=undefined;this.sendSnapshot();
    const started=Date.now(),phase=kind==='insert'?'create-prose':'apply';
    try{
      let english='',summary='明确删除该普通正文段落';
      if(kind==='insert'){
        validateInsertParagraph(s.doc.getText(),b.source,s.direction==='zh-to-en'?'这是一段普通正文。':'A new ordinary paragraph.',s.direction);
        const {p}=await this.provider(s.doc);
        if(request.signal.aborted||s.diskConflict||s.diskPending||s.doc.isClosed){this.diagnostics?.cancel(phase,Date.now()-started);return;}
        if(!p.createProse)throw new Error('当前模型服务未提供新增段落能力。');
        const result=await this.withModelPermit(s,request.signal,()=>s.blocks.find(x=>x.id===b.id)?.request===request,()=>p.createProse!(createProseModelInput({direction:s.direction,chinese:d.text,context:modelText(b.source),blockId:b.id},extractLatexComments(b.source.source)),request.signal));
        english=result.english.trim();summary=result.summary;
        if(!english)throw new Error('没有可用的新增源文段落，译文草稿已保留。');
      }
      const live=s.blocks.find(x=>x.id===b.id);
      if(!live||live.request!==request||request.signal.aborted||live.draft?.revision!==d.revision||live.source.rawHash!==d.baseHash||live.orphan||s.diskConflict||s.diskPending||s.doc.isClosed){this.diagnostics?.cancel(phase,Date.now()-started);return;}
      const safe=kind==='insert'?validateInsertParagraph(s.doc.getText(),live.source,english,s.direction):validateDeleteParagraph(s.doc.getText(),live.source);
      if(!safe.edits.length)throw new Error('没有合法的结构改动。');
      this.diagnostics?.record(phase,Date.now()-started);
      live.proposal={operationType:kind,newEnglish:english,operationId:randomUUID(),summary,
        englishBefore:live.source.source,englishAfter:kind==='insert'?live.source.source+'\n\n'+english:'（删除本段）',
        uncertain:true,baseHash:d.baseHash,revision:d.revision,draft:d.text,changes:[]};
      live.status='review';live.request=undefined;this.sendSnapshot();
    }catch(e){this.diagnostics?.record(phase,Date.now()-started,e);const live=s.blocks.find(x=>x.id===b.id);if(live&&live.request===request&&!request.signal.aborted){live.status='failed';live.reason=safeError(e);live.request=undefined;this.sendSnapshot();}}
  }
  private ack(s:State,b:Mirror|undefined,id:string,status:'applied'|'discarded'|'failed'|'conflict'){
    const op=this.store.operation(id);
    void this.panel?.webview.postMessage({type:'ack',status,operationId:id,direction:s.direction,sessionEpoch:this.sessionEpoch,documentUri:s.uri,blockId:op?.blockId??b?.id,revision:op?.revision??b?.draft?.revision});
  }
  private verifiedProposal(b:Mirror,p:Proposal,d:StoredDraft,text:string){
    if(b.unverified||b.historicalAuthorConflict||b.orphan||directionOf(d.direction)!==b.direction||d.id!==b.id||d.operationType!==p.operationType)return false;
    if(d.preparedResearch){
      return d.preparedResearch.id===p.operationId&&matchesResearch(d,b.source,hashText(text),b.direction)
        &&JSON.stringify(d.preparedResearch.changes)===JSON.stringify(p.changes);
    }
    return !(p.refreshAfter&&!p.explicitRich)&&matchesBase(d,b.source,b.direction);
  }
  private async confirm(s:State,b:Mirror|undefined,id:string){
    if(typeof id!=='string'||id.length>128)return;
    // Serialize commit attempts. Replayed operation IDs never execute twice.
    const work=this.commitQueue.catch(()=>{}).then(async()=>{
      const old=this.store.operation(id);
      if(old){if(old.uri!==s.uri||!directionMatches(s,old.direction))return;if(old.status==='pending'){old.status=hashText(s.doc.getText())===old.afterHash?'applied':'failed';await this.persist();}this.ack(s,b,id,old.status==='applied'?'applied':'conflict');return;}
      if(!b||this.disposed||this.files.get(s.uri)!==s||s.directionTransition||s.doc.isClosed)return;
      b=s.blocks.find(x=>x.id===b!.id);if(!b||!b.proposal||b.proposal.operationId!==id)return;
      const p=b.proposal,d=b.draft,priorManual=b.manualRecord;
      if(!d||!this.verifiedProposal(b,p,d,s.doc.getText())||(p.explicitRich&&(!d.explicitRichSource||d.baseDocumentHash!==hashText(s.doc.getText())))||b.orphan||s.diskConflict||s.diskPending||s.doc.isClosed||d.revision!==p.revision||d.text!==p.draft||b.source.rawHash!==p.baseHash||this.store.error||
        (p.operationType==='revise'&&(!sameInlineEdits(d.atomEdits,p.atomEdits)||(d.atomEdits?.length??0)>0&&d.baseDocumentHash!==hashText(s.doc.getText())))||
        (p.operationType==='formula'&&(d.operationType!=='formula'||!p.formulaId||p.formulaId!==d.formulaId||d.baseDocumentHash!==hashText(s.doc.getText())))||
        (p.operationType==='table'&&(d.operationType!=='table'||!p.tableId||!p.cellId||p.tableId!==d.tableId||p.cellId!==d.cellId||
          b.source.kind!=='table'||b.source.editable||d.baseDocumentHash!==hashText(s.doc.getText())))){
        b.status='conflict';b.reason='确认过期，源文或草稿已变化。';b.proposal=undefined;this.ack(s,b,id,'conflict');this.sendSnapshot();return;
      }
      const fail=(reason:string)=>{const live=s.blocks.find(x=>x.id===b!.id);if(live&&live.draft===d&&(live.proposal===p||live.status==='applying')){live.status='conflict';live.reason=reason;live.proposal=undefined;}this.ack(s,live??b,id,'conflict');this.sendSnapshot();};
      try{
        const doc=s.doc,orig=doc.getText(),version=doc.version;
        const safe=p.explicitRich&&d.explicitRichSource?validateExplicitRichEdit(orig,b.source,d.explicitRichSource):p.operationType==='insert'?validateInsertParagraph(orig,b.source,p.newEnglish??'',s.direction):p.operationType==='delete'?validateDeleteParagraph(orig,b.source):
          p.operationType==='formula'?validateFormulaEdit(orig,b.source,p.formulaId!,d.text):
          p.operationType==='table'?validateTableCellEdit(orig,b.source,p.tableId!,p.cellId!,d.text):
          p.operationType==='revise'&&d.atomEdits?.length?validateInlineRevision(orig,b.source,p.changes,d.atomEdits):validateRevision(orig,b.source,p.changes);
        const journal:StoredOperation={direction:s.direction,id,uri:s.uri,blockId:b.id,baseHash:d.baseHash,revision:d.revision,beforeHash:hashText(orig),afterHash:hashText(safe.result),status:'pending',savedAt:Date.now()};
        b.status='applying';this.sendSnapshot();this.store.putOperation(journal);if(safe.edits.length)this.store.data.researchRevisions.push({id,uri:s.uri,blockId:b.id,summary:p.summary,at:Date.now(),beforeHash:journal.beforeHash,afterHash:journal.afterHash,fragments:revisionFragments(orig,safe.edits)});await this.persist();
        // Persisting intent can take time. Revalidate immediately before creating the VS Code edit.
        const editor=safe.edits.length?vscode.window.visibleTextEditors.find(e=>e.document===doc)??await vscode.window.showTextDocument(doc,{preserveFocus:true,preview:false}):undefined;
        let currentDisk:string|undefined;
        try{currentDisk=hashText(new TextDecoder('utf-8').decode(await vscode.workspace.fs.readFile(doc.uri)));}catch{/* cannot safely confirm a disk state */}
        const latest=s.blocks.find(x=>x.id===b!.id);
        if(this.disposed||this.files.get(s.uri)!==s||doc.isClosed||!latest||latest.draft!==d||latest.proposal!==p||!this.verifiedProposal(latest,p,d,orig)||latest.source.rawHash!==p.baseHash||!currentDisk||!s.diskHash||currentDisk!==s.diskHash||doc.version!==version||doc.getText()!==orig||s.diskConflict||s.diskPending||this.store.error){
          journal.status='failed';await this.persist();fail('准备回写时发现英文或中文已有变化，未执行编辑。');return;
        }
        b=latest;b.status='applying';s.commit={id,blockId:b.id,afterHash:journal.afterHash,targetStart:b.source.start,targetEnd:p.operationType==='insert'?b.source.end:p.operationType==='delete'?-1:b.source.end+safe.edits.reduce((n,e)=>n+e.text.length-(e.end-e.start),0),targetKind:b.source.kind};this.sendSnapshot();
        let applied=true;
        if(safe.edits.length){
          applied=await editor!.edit(builder=>{
            for(const e of safe.edits)builder.replace(new vscode.Range(doc.positionAt(e.start),doc.positionAt(e.end)),e.text);
          },{undoStopBefore:true,undoStopAfter:true});
        }
        if(!applied||doc.getText()!==safe.result){
          s.commit=undefined;journal.status='failed';await this.persist();fail('VS Code 未确认精确补丁成功，保留草稿供核对。');return;
        }
        // Event handlers reconcile the buffer; explicitly reconcile if the event was not observed.
        this.reconcile(s,doc,safe.edits.map(e=>({rangeOffset:e.start,rangeLength:e.end-e.start,text:e.text})));s.commit=undefined;
        const live=s.blocks.find(x=>x.id===b!.id);
        let formulaPreserved=false;
        if(live&&!live.orphan&&p.operationType!=='delete'){
          if(p.operationType==='formula'){
            // Preserve verified Chinese prose only if the canonical lock-token sequence
            // remains identical after strict formula validation. Display math is raw TeX.
            formulaPreserved=live.source.editable&&!!d.baseChinese.trim()&&
              atomsPreserved(modelText(b.source),modelText(live.source))&&atomsPreserved(modelText(live.source),d.baseChinese);
            live.chinese=live.source.editable?(formulaPreserved?d.baseChinese:''):live.source.source;
            live.status=live.source.editable?(formulaPreserved?'synced':'idle'):'readonly';
          }else if(p.operationType==='table'){
            live.chinese=live.source.source;live.status='readonly';live.translationOrigin=undefined;live.autoTracked=false;
          }else{
            live.chinese=p.operationType==='insert'?d.baseChinese:d.text;live.status=live.source.editable?'synced':'readonly';
          }
          live.draft=undefined;live.proposal=undefined;live.mergeCandidate=undefined;live.reason=undefined;
        }else if(live){s.blocks=s.blocks.filter(x=>x!==live);}
        let authored=(p.operationType==='revise'||p.operationType==='formula'&&formulaPreserved)&&live&&!live.orphan?live:undefined;
        if(p.operationType==='insert'){
          const e=safe.edits[0];
          const inserted=s.blocks.find(n=>n.source.kind==='paragraph'&&n.source.start>=e.start&&n.source.end<=e.start+e.text.length&&n.source.source.trim()===p.newEnglish);
          if(inserted){inserted.chinese=d.text;inserted.status='synced';authored=inserted;}
        }
        if(p.refreshAfter&&live?.source.editable){live.chinese='';live.translationOrigin=undefined;live.status='idle';authored=undefined;}
        // A confirmed source edit has a known exact delta. In source-only
        // policy or when retaining an independent correction, preserve the
        // previous mirror instead of translating it behind the author's back.
        let preserveAfterSourceOnly=false;
        if(live?.source.editable&&(priorManual||p.refreshAfter&&s.sourceEditPolicy==='keep'&&d.baseChinese&&validTarget(this.translationInput(b),d.baseChinese))){
          const edits=safe.edits.map(e=>({rangeOffset:e.start,rangeLength:e.end-e.start,text:e.text}));
          const record=priorManual??createManualTranslation(b.source,hashText(orig),s.direction,d.baseChinese,'machine');
          if(!priorManual)this.store.putManualTranslation(record);
          const rebound=edits.length?rebindManualTranslation(record,orig,safe.result,b.source,live.source,edits):record;
          if(rebound&&rebound!==record)this.store.putManualTranslation(rebound);
          if(p.refreshAfter&&(s.sourceEditPolicy==='keep'||!!priorManual)){
            if(rebound)this.installManual(live,rebound);preserveAfterSourceOnly=true;authored=undefined;
          }else if(priorManual){
            // Explicit semantic/atom writeback supersedes the current binding,
            // but archives old correction for exact source undo and recovery.
            if(rebound)this.store.putManualTranslation(retireManualTranslation(rebound,'sync'));
            else this.store.putManualTranslation(retireManualTranslation(record,'replace'));
            this.clearManual(live);
            if((p.operationType==='formula'&&formulaPreserved||p.operationType==='revise'&&!!d.atomEdits?.length&&d.text===d.baseChinese)&&live.chinese&&validTarget(this.translationInput(live),live.chinese)){const fresh=createManualTranslation(live.source,hashText(s.doc.getText()),s.direction,live.chinese,'manual');this.store.putManualTranslation(fresh);this.installManual(live,fresh);authored=undefined;}
          }
          this.updateManualRecovery(s);
        }
        if(authored){
          authored.translationOrigin='author';authored.autoTracked=true;
          const record:CommittedTranslation={direction:s.direction,uri:s.uri,hash:authored.source.rawHash,start:authored.source.start,end:authored.source.end,documentHash:hashText(s.doc.getText()),chinese:authored.chinese,at:Date.now()};
          bindCommitted(record,authored.source);this.store.data.committed.push(record);
        }
        this.store.deleteDraft(s.uri,b.id,s.direction);
        journal.status='applied';this.store.addHistory({at:Date.now(),uri:s.uri,blockId:b.id,operationId:id,summary:p.summary,status:'applied'});
        // The pending record already exists durably; if completion persistence fails, replay remains at-most-once.
        await this.persist();
        if(authored){
          // An already-authorized exact source edit must not fail or roll back
          // because an auxiliary translation-memory write encounters I/O trouble.
          try{await this.rememberAuthorTranslation(s,authored,p.operationType==='formula'||p.operationType==='revise'&&d.text===removeSourceCommentsFromMirrorText(d.baseChinese,extractLatexComments(b.source.source))?undefined:id);}catch{/* Durable workspace transaction remains authoritative. */}
        }
        s.notice=s.doc.isDirty?'已安全回写到源文编辑缓冲区。按 Ctrl+S 保存后，Codex 读取到磁盘新内容。':'已同步。';
        this.ack(s,live??b,id,'applied');this.sendSnapshot();
        if(live?.source.editable&&!preserveAfterSourceOnly&&(p.refreshAfter||p.operationType==='formula'&&!formulaPreserved))this.queueTranslations(s,false,live.id,undefined,p.operationType==='revise'&&!p.refreshAfter);
      }catch(e){s.commit=undefined;fail('写回拒绝：'+safeError(e));}
    });
    this.commitQueue=work;await work;
  }
  private async discard(s:State,b:Mirror){
    if(b.status==='applying')return;
    const op=b.proposal?.operationId??'discard',storedDraft=b.draft,priorDraft=b.unverified?undefined:b.draft;const draftDir=storedDraft?directionOf(storedDraft.direction):b.direction;if(!draftDir){await this.notice('草稿方向记录无法核实，已保留供复制，不删除其他方向记录。');return;}b.unverified=false;
    b.request?.abort();b.draft=undefined;b.proposal=undefined;b.mergeCandidate=undefined;b.reason=undefined;
    this.store.deleteDraft(s.uri,storedDraft?.id??b.id,draftDir);await this.persist();
    if(b.orphan)s.blocks=s.blocks.filter(x=>x!==b);
    else if(b.manualRecord){this.installManual(b,b.manualRecord);}
    else if(!b.source.editable){b.chinese=b.source.source;b.status='readonly';}
    else if(b.historicalAuthorConflict){this.retainHistoricalAuthor(b,b.retainedAuthorText??'');void this.hydrateHistoricalAuthors(s);}
    else if(priorDraft&&b.source.rawHash===priorDraft.baseHash&&priorDraft.baseChinese.trim()&&atomsPreserved(modelText(b.source),priorDraft.baseChinese)){
      b.chinese=priorDraft.baseChinese;b.status='synced';
    }else {b.chinese='';b.status=b.source.editable?'idle':'readonly';this.queueTranslations(s,false,b.id);}
    this.ack(s,b,op,'discarded');this.sendSnapshot();
  }
  async handleMessage(m:unknown):Promise<void>{
    if(!m||typeof m!=='object')return;const msg=m as any;
    const type=msg.type??msg.command;
    if(type==='ready'){
      // Reconcile operation IDs before pending drafts so a lost ACK cannot recreate or repeat a committed edit.
      const s=this.current();
      if(s&&Array.isArray(msg.pendingOperations))for(const pending of msg.pendingOperations.slice(0,200)){
        const op=this.store.operation(pending.operationId);
        if(!op||op.uri!==s.uri||!directionMatches(s,op.direction)||!directionMatches(s,pending.direction)||pending.documentUri!==op.uri||pending.blockId!==op.blockId||pending.revision!==op.revision||pending.baseHash!==op.baseHash)continue;
        if(op.status==='pending'&&hashText(s.doc.getText())===op.afterHash){op.status='applied';await this.persist();}
        this.ack(s,s.blocks.find(x=>x.id===op.blockId),op.id,op.status==='applied'?'applied':'conflict');
      }
      // Restore only drafts belonging to the active source; never replay an acknowledged or pending transaction.
      if(Array.isArray(msg.pendingDrafts))for(const d of msg.pendingDrafts.slice(0,200)){
        const applied=s&&this.store.data.operations.find(o=>o.uri===s.uri&&directionMatches(s,o.direction)&&o.blockId===d.blockId&&o.revision===d.revision&&o.baseHash===d.baseHash);
        if(applied){if(applied.status==='applied')this.ack(s!,s!.blocks.find(x=>x.id===applied.blockId),applied.id,'applied');continue;}
        const hit=this.findBlock(d);if(hit&&!hit.b.unverified&&!hit.b.historicalAuthorConflict&&(!hit.b.draft||d.revision>hit.b.draft.revision))await this.saveDraft(hit.s,hit.b,d);
      }
      this.sendSnapshot();return;
    }
    if(type==='translationDirection'){await this.changeDirection(msg);return;}
    if(type==='sourceEditPolicy'){await this.changeSourceEditPolicy(msg);return;}
    if(type==='smartCompatibilityAction'){await this.handleSmartCompatibility(msg);return;}
    if(type==='macroCompatibilityAction'){const current=this.current();if(!current||current.directionTransition||current.directionRequiresChoice||!directionMatches(current,msg.direction))return;const result=await this.compatibility.handle(msg);await this.panel?.webview.postMessage(result);this.sendSnapshot();return;}
    if(type==='researchAction'){await this.researchAction(msg);return;}
    if(type==='viewport'){this.updateViewport(msg);return;}
    if(type==='revealText'){await this.revealText(msg);return;}
    if(type==='settings'){await vscode.commands.executeCommand('bilingualStudio.configure');return;}
    if(type==='setMode'){
      if(msg.mode==='confirm'||msg.mode==='auto'){
        // UI offers an explicit toggle; only plain, non-risky, safe revisions can be auto-applied.
        if(msg.mode==='auto'){const yes=await vscode.window.showWarningMessage('Auto writeback applies eligible plain-text revisions without individual confirmation. Academic meaning still requires author review.',{modal:true},'Enable for this session');if(yes!=='Enable for this session'){this.sendSnapshot();return;}}
        this.mode=msg.mode;this.sendSnapshot();
      }return;
    }
    if(type==='selectFile'&&typeof msg.uri==='string'){
      if(this.projectFiles.some(x=>x.uri===msg.uri)){const doc=await vscode.workspace.openTextDocument(vscode.Uri.parse(msg.uri));await this.openDocument(doc,false,!this.continuous);if(this.continuous){const state=this.files.get(msg.uri);if(state){state.partialMode=true;state.viewportMode=true;this.sendSnapshot();}}}
      return;
    }
    if(type==='stop'){
      this.abortCompatibility();const s=this.current();if(s){this.translationQueue=this.translationQueue.filter(x=>x.state!==s);
        if(s.timer){clearTimeout(s.timer);s.timer=undefined;}
        s.translationPaused='用户暂停';s.notice='翻译已停止；已有译文与草稿保留，点击同步继续。';
        for(const b of s.blocks){b.request?.abort();b.request=undefined;if(b.historicalAuthorConflict&&!b.draft)this.retainHistoricalAuthor(b,b.retainedAuthorText??'');else if(b.status==='revising'||b.status==='translating')b.status=b.draft?'draft':'idle';}this.sendSnapshot();}
      return;
    }
    if(type==='refresh'){const s=this.current();if(s&&!s.directionTransition&&!s.policyTransition&&!s.refreshTransition&&directionMatches(s,msg.direction)){
      if(s.directionRequiresChoice){await this.notice('请先选择翻译方向，未发送请求。');return;}
      if(s.directionCacheOnly){
        const direction=s.direction,epoch=this.sessionEpoch,version=s.doc.version,hash=hashText(s.text);s.refreshTransition=true;this.store.setDocumentDirection(s.uri,direction,false);
        try{await this.persist();if(this.current()!==s||s.direction!==direction||this.sessionEpoch!==epoch||s.doc.version!==version||hashText(s.text)!==hash||s.diskConflict||s.diskPending){this.store.setDocumentDirection(s.uri,direction,true);await this.persist();return;}s.directionCacheOnly=false;}
        catch{this.store.setDocumentDirection(s.uri,direction,true);return;}finally{s.refreshTransition=false;}
      }
      this.reconcile(s,s.doc);this.updateFigures(s,true);void this.updateReferences(s);s.partialMode=false;s.viewportMode=false;s.translationPaused=undefined;
      if(s.notice?.startsWith('翻译暂停：')||s.notice?.startsWith('翻译已停止'))s.notice=undefined;
      for(const b of s.blocks)if(b.status==='failed'&&b.source.editable&&!b.draft&&!b.orphan&&!b.request&&!b.historicalAuthorConflict){
        b.status=b.chinese&&atomsPreserved(modelText(b.source),b.chinese)?'synced':'idle';b.reason=undefined;
      }
      this.queueTranslations(s,false,undefined,undefined,true);this.sendSnapshot();
    }return;}
    if(type==='retranslateBlocks'){
      const s=this.current();if(!s||s.directionTransition||!directionMatches(s,msg.direction)||msg.documentUri!==s.uri||!Array.isArray(msg.blocks)||msg.blocks.length>5000)return;
      this.selectedTranslations(s,msg.blocks);return;
    }
    const s=this.current();
    if(type==='confirm'&&s&&!s.directionTransition&&directionMatches(s,msg.direction)&&typeof msg.operationId==='string'){
      if(msg.documentUri!==undefined&&msg.documentUri!==s.uri)return;
      const hit=this.findBlock(msg);await this.confirm(s,hit?.b,msg.operationId);return;
    }
    const hit=(type==='reveal'||type==='revealAtom')?this.researchBlock(msg):this.findBlock(msg);if(!hit)return;
    const {b}=hit;
    if(hit.s.directionRequiresChoice&&!['reveal','revealAtom','discard'].includes(type))return;
    if(b.unverified&&type!=='discard'&&type!=='reveal')return;
    if(b.historicalAuthorConflict&&type==='retranslateHistorical'){
      if(msg.documentUri!==hit.s.uri||msg.baseHash!==b.source.rawHash||!b.source.editable||b.draft||b.request||b.historicalRefresh||hit.s.diskConflict||hit.s.diskPending||hit.s.initializing||hit.s.doc.isClosed||this.store.error)return;
      if(this.offline()){await this.notice("离线模式：未发送新请求，已保留历史译文。");return;}
      b.historicalRefresh=true;b.status='idle';b.reason=undefined;
      this.selectedBlockId=b.id;this.queueTranslations(hit.s,true,b.id);this.sendSnapshot();return;
    }
    if(b.historicalAuthorConflict&&type!=='reveal'&&type!=='discard')return;
    if(type==='saveTranslationCorrection'){await this.saveCorrection(hit.s,b,msg);return;}
    if(type==='syncStaleTranslation'){this.syncStaleTranslation(hit.s,b,msg);return;}
    if(type==='draft'||type==='edit'){
      if(await this.saveDraft(hit.s,b,msg)&&type==='edit'){
        const live=hit.s.blocks.find(x=>x.id===b.id);
        if(live&&live.draft?.revision===msg.revision)await this.revise(hit.s,live);
      }return;
    }
    if(type==='formulaEdit'){await this.beginFormula(hit.s,b,msg);return;}
    if(type==='tableCellEdit'){await this.beginTable(hit.s,b,msg);return;}
    if(type==='insertParagraph'||type==='deleteParagraph'){await this.beginStructure(hit.s,b,msg,type==='insertParagraph'?'insert':'delete');return;}
    if(type==='discard'){await this.discard(hit.s,b);return;}
    if(type==='retry'){if(b.draft)await this.revise(hit.s,b);else this.queueTranslations(hit.s,true,b.id);return;}
    if(type==='retranslate'){if(msg.baseHash===b.source.rawHash)this.selectedTranslations(hit.s,[{blockId:b.id,baseHash:msg.baseHash}]);return;}
    if(type==='revealAtom'&&!b.orphan&&typeof msg.atomId==='string'){
      const a=b.source.atoms.find(x=>x.id===msg.atomId);
      const range=a?{start:a.start,end:a.end}:msg.atomId==='display'&&b.source.kind==='math'?b.source:undefined;
      if(!range)return;
      const doc=hit.s.doc,editor=vscode.window.visibleTextEditors.find(e=>e.document===doc)??await vscode.window.showTextDocument(doc,{preserveFocus:true,preview:false});
      const target=new vscode.Range(doc.positionAt(range.start),doc.positionAt(range.end));
      editor.selection=new vscode.Selection(target.start,target.end);editor.revealRange(target,vscode.TextEditorRevealType.InCenterIfOutsideViewport);return;
    }
    if(type==='reveal'&&!b.orphan){
      const editor=vscode.window.visibleTextEditors.find(e=>e.document===hit.s.doc)??await vscode.window.showTextDocument(hit.s.doc,{preserveFocus:true,preview:false});
      const range=new vscode.Range(hit.s.doc.positionAt(b.source.start),hit.s.doc.positionAt(b.source.end));
      editor.selection=new vscode.Selection(range.start,range.end);editor.revealRange(range,vscode.TextEditorRevealType.InCenterIfOutsideViewport);return;
    }
  }
  async openProject(doc:vscode.TextDocument){
    this.projectIntent++;
    await this.openDocument(doc,false);const epoch=++this.projectEpoch;
    const project=await this.researchProject(doc);
    if(this.disposed||this.activeUri!==doc.uri.toString()||this.projectEpoch!==epoch)return;
    this.projectRoot=vscode.Uri.file(project.entryPath).toString();this.projectSnapshot=project;this.readingProjections=new WeakMap();
    this.projectFiles=project.files.map(f=>({uri:vscode.Uri.file(f.path).toString(),label:f.label}));this.continuous=false;
    const state=this.current();if(state&&project.warnings.length)state.notice='工程索引：'+[...new Set(project.warnings)].join('；');
    this.ensurePanel();this.sendSnapshot();
  }
  async clearTranslationCache(){await vscode.window.showInformationMessage('长期翻译记录已保护，不会整篇清空。要更新某处译文，请选中段落后右键重新翻译。');}
  async movePanelToWindow(){if(!this.panel){await this.notice('请先打开中文镜像。');return;}this.panel.reveal(undefined,false);await vscode.commands.executeCommand('workbench.action.moveEditorToNewWindow');}
  async flushPersistence(){await this.persist();await this.store.flush();await this.usage.flush();}
  async reopenForTests(){
    const s=this.current();if(!s)return;
    await this.flushPersistence();for(const b of s.blocks)b.request?.abort();if(s.timer)clearTimeout(s.timer);this.files.delete(s.uri);await this.openDocument(s.doc,false);
  }
  dispose(){
    this.disposed=true;this.abortCompatibility();this.compatibility.dispose();if(this.projectReindexTimer)clearTimeout(this.projectReindexTimer);for(const t of this.lintTimers.values())clearTimeout(t);this.lintTimers.clear();if(this.progressPoll)clearInterval(this.progressPoll);if(this.translationSnapshotTimer)clearTimeout(this.translationSnapshotTimer);this.translationQueue=[];if(this.providerRefreshTimer)clearTimeout(this.providerRefreshTimer);for(const s of this.files.values()){if(s.timer)clearTimeout(s.timer);for(const b of s.blocks)b.request?.abort();}
    for(const d of this.subscriptions)d.dispose();this.panel?.dispose();void this.store.flush().catch(()=>{});
  }
}
