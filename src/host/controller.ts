import * as vscode from 'vscode';
import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import { randomUUID } from 'node:crypto';
import { parseSource,modelText,hashText,SourceBlock } from '../core/sourcemap';
import { stripLatexComments,extractLatexComments } from '../core/comment';
import { projectDisplayMacros } from '../core/macros';
import { algorithmViews,type AlgorithmView } from '../core/algorithm';
import { parseCompiledReferences,MAX_AUX_BYTES,type CompiledReferences } from '../core/references';
import { validateRevision } from '../core/safety';
import { inlineTargets,validateInlineRevision,type InlineEdit } from '../core/inlineEdit';
import { formulaTargets,validateFormulaEdit } from '../core/formula';
import { tableViews,validateTableCellEdit } from '../core/table';
import { validateInsertParagraph,validateDeleteParagraph } from '../core/structure';
import { createProvider,ProviderConfig,TranslationProvider,RevisionResult,ProviderError,revisionModelInput,createProseModelInput,removeSourceCommentsFromMirrorText } from '../core/provider';
import { cacheKey } from '../core/cache';
import { LocalStore,StoredDraft,StoredOperation } from './store';
import { secretForEndpoint } from './secrets';
import { PersistentTranslationMemory } from './translationMemory';
import { GlobalTranslationLimiter,type LimiterStatus } from './translationLimiter';
import { LegacyTranslationArchive } from './legacyTranslations';
import { figureView,graphicsContext,type FigureView } from '../core/figures';
import { FigureAssetResolver,type ResolvedGraphic } from './figureAssets';
import { getStudioHtml } from '../webview';
import { Diagnostics } from './diagnostics';
type Status='idle'|'translating'|'synced'|'draft'|'revising'|'review'|'applying'|'conflict'|'failed'|'readonly';
type Proposal={atomEdits?:InlineEdit[];operationType:'revise'|'insert'|'delete'|'formula'|'table';formulaId?:string;tableId?:string;cellId?:string;newEnglish?:string;operationId:string;summary:string;englishBefore:string;englishAfter:string;uncertain:boolean;changes:RevisionResult['changes'];baseHash:string;revision:number;draft:string};
type Mirror={id:string;source:SourceBlock;chinese:string;translationOrigin?:'mock'|'openai'|'author';autoTracked?:boolean;status:Status;reason?:string;draft?:StoredDraft;proposal?:Proposal;request?:AbortController;orphan?:boolean};
type FigurePreview={signature:string;view:FigureView;images:ResolvedGraphic[];pending:boolean};
type State={uri:string;doc:vscode.TextDocument;text:string;version:number;incarnation:string;blocks:Mirror[];diskHash?:string;diskConflict:boolean;diskPending?:boolean;initializing?:boolean;diskEpoch?:number;timer?:NodeJS.Timeout;notice?:string;translationPaused?:string;urgentBlocks?:Set<string>;references?:CompiledReferences;referenceVersion?:string;referenceEpoch?:number;partialMode?:boolean;figurePreviews?:Map<string,FigurePreview>;commit?:{id:string;blockId:string;afterHash:string;targetStart:number;targetEnd:number;targetKind:string}};
type Delta={rangeOffset:number;rangeLength:number;text:string};
type TranslationTask={state:State;blockId:string;hash:string;refreshId?:string;priority:number};
type ActiveTranslation={controller:AbortController;groupKey:string;generation:number;dispatched:boolean;attempts:number;resultReady:boolean};
type ReadingProjection={comments:string[];source:string;displaySource:string;atoms:Array<{id:string;text:string;displayText:string;kind:string}>;algorithms:AlgorithmView[]};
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
  private readonly readingProjections=new WeakMap<SourceBlock,ReadingProjection>();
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
    this.translationLimiter=new GlobalTranslationLimiter(context.globalStorageUri.fsPath);
    this.legacyTranslations=new LegacyTranslationArchive(context.globalStorageUri.fsPath,context.storageUri?.fsPath);
    this.figureAssets=new FigureAssetResolver(context.globalStorageUri.fsPath);
    this.mode=vscode.workspace.getConfiguration('bilingualStudio').get<boolean>('autoWriteback',false)?'auto':'confirm';
    this.subscriptions.push(vscode.workspace.onDidChangeTextDocument(event=>{
      const s=this.files.get(event.document.uri.toString());if(!s||event.contentChanges.length===0)return;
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
      this.flushTranslations(s);void this.updateReferences(s);this.sendSnapshot();
    }),vscode.workspace.onDidCloseTextDocument(doc=>{
      const s=this.files.get(doc.uri.toString());if(!s)return;
      s.diskEpoch=(s.diskEpoch??0)+1;if(s.timer){clearTimeout(s.timer);s.timer=undefined;}
      this.translationQueue=this.translationQueue.filter(q=>q.state!==s);
      for(const b of s.blocks){b.request?.abort();if(b.draft){b.status='conflict';b.reason='英文文件已关闭，重新打开后核对草稿';}}
      s.notice='英文文档已关闭；已保留中文草稿。';this.sendSnapshot();
    }),vscode.window.onDidChangeTextEditorSelection(e=>{
      const s=this.files.get(e.textEditor.document.uri.toString());if(!s||s.uri!==this.activeUri)return;
      const offset=s.doc.offsetAt(e.selections[0].active);
      const b=s.blocks.find(x=>!x.orphan&&x.source.start<=offset&&offset<=x.source.end);
      if(b&&this.selectedBlockId!==b.id){this.selectedBlockId=b.id;void this.panel?.webview.postMessage({type:'reveal',blockId:b.id});}
    }),vscode.workspace.onDidChangeConfiguration(e=>{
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
    this.providerGeneration++;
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
          if(b.draft||b.orphan||!b.source.editable)continue;
          // Mock simulations are deliberately never accepted as real translations.
          if(cfg.mode==='openai'&&b.translationOrigin==='mock'){
            b.chinese='';b.translationOrigin=undefined;
            if(b.status!=='translating')b.status='idle';b.reason=undefined;
          }else if(b.status==='failed'&&!b.chinese){b.status='idle';b.reason=undefined;}
        }
      }
      for(const s of this.files.values())if(!s.doc.isClosed)this.queueTranslations(s,false);this.sendSnapshot();
    },250);
  }
  setTestProvider(provider:TranslationProvider){this.testProvider=provider;this.providerOverride={mode:'mock',baseUrl:'',model:'integration-test',apiKey:'',timeoutMs:30000};}
  private current(){return this.activeUri?this.files.get(this.activeUri):undefined;}
  private configProjection(doc?:vscode.TextDocument):ProviderConfig{
    if(this.providerOverride)return {...this.providerOverride,apiKey:''};
    const c=vscode.workspace.getConfiguration('bilingualStudio',doc?.uri);
    const baseUrl=c.get('baseUrl','https://api.openai.com/v1');
    return {mode:c.get<'mock'|'openai'>('providerMode','mock'),baseUrl,model:c.get('model',''),apiKey:'',timeoutMs:c.get('timeoutMs',60000),glossary:c.get<Record<string,string>>('glossary',{}),styleRules:c.get<string[]>('styleRules',[])};
  }
  private async config(doc?:vscode.TextDocument):Promise<ProviderConfig>{
    if(this.providerOverride)return this.providerOverride;
    const cfg=this.configProjection(doc);
    return {...cfg,apiKey:(await this.context.secrets.get(secretForEndpoint(cfg.baseUrl)))??''};
  }
  private async provider(doc:vscode.TextDocument){const cfg=await this.config(doc);return {cfg,p:this.testProvider??createProvider(cfg)};}
  async openDocument(doc:vscode.TextDocument,showPanel=true,queueInitial=true){
    await this.init();
    if(!allowedSource(doc))throw new Error('请选择本地 .tex 文件；复杂环境将在镜像中保持只读。');
    if(!vscode.workspace.isTrusted)throw new Error('仅在受信任的工作区打开双语编辑。');
    if(doc.getText().length>textSizeLimit)throw new Error('源文件过大，请分章节打开。');
    const uri=doc.uri.toString();this.activeUri=uri;
    void this.legacyTranslations.observe(this.configProjection(doc)).catch(()=>{});
    let s=this.files.get(uri);
    if(!s||s.doc!==doc||s.doc.isClosed){
      if(s){for(const b of s.blocks)b.request?.abort();if(s.timer)clearTimeout(s.timer);this.translationQueue=this.translationQueue.filter(q=>q.state!==s);}
      const text=doc.getText();s={uri,doc,text,version:doc.version,incarnation:randomUUID(),blocks:[],diskConflict:false,diskPending:true,initializing:true,partialMode:!queueInitial,urgentBlocks:new Set()};
      // Register the incarnation before IO; repeated opens and document-change
      // events during disk verification now share the same authoritative state.
      this.files.set(uri,s);s.blocks=this.newBlocks(s,parseSource(text,uri));
      const opening=s,epoch=opening.diskEpoch??0;
      try{
        const diskHash=hashText(new TextDecoder('utf-8').decode(await vscode.workspace.fs.readFile(doc.uri)));
        if(this.files.get(uri)!==opening||doc.isClosed)return this.snapshot();
        if((opening.diskEpoch??0)===epoch){opening.diskHash=diskHash;opening.diskPending=false;}
      }catch{if(this.files.get(uri)!==opening||doc.isClosed)return this.snapshot();if((opening.diskEpoch??0)===epoch)opening.diskPending=false;}
      this.restoreDrafts(s);s.initializing=false;void this.persist(false);
      for(const b of s.blocks)if(b.translationOrigin==='author'&&!b.draft)void this.rememberAuthorTranslation(s,b).catch(()=>{});
    } else this.reconcile(s,doc);
    if(queueInitial)s.partialMode=false;
    if(this.store.error)s.notice=this.store.error;
    if(showPanel&&this.activeUri===uri)this.ensurePanel();
    this.updateFigures(s);void this.updateReferences(s);
    this.sendSnapshot();if(queueInitial||!s.partialMode)this.queueTranslations(s,false);return this.snapshot();
  }
  private newBlocks(s:State,parsed:SourceBlock[]):Mirror[]{
    const documentHash=hashText(s.text);
    return parsed.map(source=>{
      const authored=source.editable?this.store.data.committed.find(c=>c.uri===s.uri&&c.hash===source.rawHash&&c.start===source.start&&c.end===source.end&&c.documentHash===documentHash):undefined;
      return {source,id:randomUUID(),chinese:authored?.chinese??(source.editable?'':source.source),translationOrigin:authored?'author':undefined,autoTracked:!!authored,status:source.editable?(authored?'synced':'idle'):'readonly',reason:source.reason};
    });
  }
  private restoreDrafts(s:State){
    for(const op of this.store.data.operations.filter(o=>o.uri===s.uri)){
      if(op.status==='pending'&&hashText(s.text)===op.afterHash)op.status='applied';
      if(op.status==='applied'){const d=this.store.draft(s.uri,op.blockId);if(d&&d.baseHash===op.baseHash&&d.revision===op.revision)this.store.deleteDraft(s.uri,d.id);}
    }
    const drafts=this.store.data.drafts.filter(d=>d.uri===s.uri);
    for(const d of drafts){
      const exact=s.blocks.filter(b=>b.source.rawHash===d.baseHash&&b.source.kind===d.kind&&b.source.start===d.sourceStart&&b.source.end===d.sourceEnd);
      // A unique remaining duplicate is not proof of identity after restart. Require the exact original document snapshot.
      const b=d.baseDocumentHash===hashText(s.text)&&exact.length===1?exact[0]:undefined;
      if(b&&!b.draft){
        b.id=d.id;b.draft=d;b.chinese=d.baseChinese;b.status='draft';
        if(d.operationType==='formula')this.prepareFormulaProposal(s,b);
        else if(d.operationType==='table')this.prepareTableProposal(s,b);
        else if(!b.source.editable){b.status='conflict';b.reason='该内容已识别为受保护的论文结构，原草稿已保留，不调用模型或写回。';}
      }else{
        const same=s.blocks.find(b=>!b.draft&&b.source.kind===d.kind&&b.source.start===d.sourceStart&&b.source.end===d.sourceEnd);
        if(same){same.id=d.id;same.draft=d;same.chinese=d.baseChinese;same.status='conflict';same.reason='重开时源码已变化或出现重复块，需要人工确认。';}
        else s.blocks.push({id:d.id,source:sourceOfDraft(d),chinese:d.baseChinese,draft:d,status:'conflict',reason:'原始段落已移动、改变或无法唯一定位；请先复制草稿再重新编辑。',orphan:true});
      }
    }
  }
  private reconcile(s:State,doc:vscode.TextDocument,changes?:readonly Delta[]){
    const text=doc.getText();if(text===s.text){s.doc=doc;s.version=doc.version;return;}
    const prev=s.blocks,own=s.commit&&hashText(text)===s.commit.afterHash?s.commit:undefined;
    const next=this.newBlocks(s,parseSource(text,s.uri));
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
      if(!hit){
        old.request?.abort();
        if(old.draft){old.status='conflict';old.proposal=undefined;old.orphan=true;old.reason='段落结构或位置已改变，不能自动定位。';next.push(old);}
        continue;
      }
      claimed.add(hit);hit.id=old.id;hit.chinese=old.chinese;hit.translationOrigin=old.translationOrigin;hit.autoTracked=old.autoTracked;
      if(hit.source.rawHash===old.source.rawHash){
        hit.status=old.status;hit.draft=old.draft;hit.proposal=old.proposal;hit.request=old.request;hit.reason=old.reason;
        if((old.draft?.atomEdits?.length??0)>0&&old.draft?.baseDocumentHash!==hashText(text)){
          old.request?.abort();hit.request=undefined;hit.proposal=undefined;hit.status='conflict';hit.reason='英文文档基准变化，符号和中文草稿已保留。';
        }
      }else if(own&&own.blockId===old.id){
        hit.status='applying';hit.draft=old.draft;hit.proposal=old.proposal;
      }else{
        old.request?.abort();hit.proposal=undefined;hit.draft=old.draft;
        if(old.draft){hit.status='conflict';hit.reason='英文与中文同时变化，草稿已保留。';}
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
    s.text=text;s.version=doc.version;s.doc=doc;s.blocks=next;
    this.updateFigures(s);
    this.sendSnapshot();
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
  private readingProjection(source:SourceBlock):ReadingProjection{
    const existing=this.readingProjections.get(source);if(existing)return existing;
    const comments=extractLatexComments(source.source),visible=stripLatexComments(source.source);
    const projected=(text:string,math=false)=>projectDisplayMacros(text,source.displayMacros,math);
    const atoms=source.atoms.map(a=>{
      const text=a.kind==='comment'?'':stripLatexComments(a.text);
      return {id:a.id,text,displayText:projected(text,a.kind==='math'),kind:a.kind};
    });
    const result={comments,source:visible,displaySource:projected(visible,true),atoms,algorithms:algorithmViews(source)};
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
      const signature=signatureBase+':'+b.source.rawHash,prior=previews.get(b.id);
      if(!force&&prior?.signature===signature)continue;
      const view=figureView(b.source);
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
    if(s.diskConflict||s.diskPending||s.doc.isClosed){s.timer=undefined;return;}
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
      if(b.draft){
        if(conflict){b.status='conflict';b.proposal=undefined;b.reason=reason;}
        else if(b.status==='revising'){b.status='draft';b.reason='磁盘内容正在更新，草稿已保留。';}
      }else if(b.status==='translating'){b.status='idle';}
    }
  }
  private async diskChanged(uri:vscode.Uri,deleted=false){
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
        this.pauseForDisk(s,'磁盘文件已更新，等待 VS Code 载入最新英文。',false);
      }else{
        s.diskHash=diskHash;s.diskConflict=false;s.diskPending=false;
        if(s.notice?.startsWith('磁盘'))s.notice=undefined;
        this.reconcile(s,s.doc);this.flushTranslations(s);void this.updateReferences(s);
      }
    }catch{
      if(!current())return;
      this.pauseForDisk(s,deleted?'磁盘文件已删除；保留中文草稿。':'磁盘文件不可读；保留中文草稿。',true);
    }
    this.sendSnapshot();
  }
  private queueTranslations(s:State,force:boolean,only?:string|ReadonlySet<string>,sharedRefreshId?:string){
    if(this.disposed||this.files.get(s.uri)!==s||s.doc.isClosed||s.diskConflict||s.diskPending||s.initializing)return;
    if(force){s.translationPaused=undefined;if(s.notice?.startsWith('翻译暂停：')||s.notice?.startsWith('翻译已停止'))s.notice=undefined;}
    else if(s.translationPaused)return;
    const refreshId=force?(sharedRefreshId??randomUUID()):undefined;
    for(const b of s.blocks){
      if((typeof only==='string'?b.id!==only:only&&!only.has(b.id))||!b.source.editable||b.draft||b.orphan||b.status==='applying'||b.status==='conflict')continue;
      if(!force&&!only&&s.partialMode&&!b.autoTracked)continue;
      if(!force&&((b.chinese&&b.status==='synced')||b.status==='translating'||b.status==='failed'))continue;
      // Repeated clicks while a fresh request is running must not double-bill.
      if(force&&b.status==='translating')continue;
      b.autoTracked=true;
      if(force){b.status='idle';b.reason=undefined;}
      const queued=this.translationQueue.find(x=>x.state===s&&x.blockId===b.id&&x.hash===b.source.rawHash);
      const priority=force?3:s.urgentBlocks?.has(b.id)?2:0;
      if(queued){if(refreshId&&!queued.refreshId)queued.refreshId=refreshId;queued.priority=Math.max(queued.priority,priority);}
      else this.translationQueue.push({state:s,blockId:b.id,hash:b.source.rawHash,refreshId,priority});
    }
    void this.drain();
  }
  private translationInput(b:Mirror){return {text:modelText(b.source),blockId:b.id};}
  private translationKey(cfg:ProviderConfig,b:Mirror){return cacheKey(cfg,this.translationInput(b),b.source.atoms.map(a=>a.kind));}
  private async rememberAuthorTranslation(s:State,b:Mirror,operationId?:string){
    if(!b.source.editable||b.orphan||b.draft||!b.chinese.trim())return;
    const cfg=this.configProjection(s.doc),input=this.translationInput(b),value=b.chinese;
    if(!atomsPreserved(input.text,value)||(cfg.mode==='openai'&&value.startsWith('【模拟译文】')))return;
    // Author-approved text is a legitimate translation of the confirmed new
    // English. Store it without a model request, not merely in the workspace log.
    const controller=new AbortController();
    await this.memory.resolve({key:this.translationKey(cfg,b),refreshId:operationId?`author-${operationId}`:undefined,signal:controller.signal,
      validate:v=>!!v.trim()&&atomsPreserved(input.text,v)},async()=>value);
  }
  private async hydrateOnly(s:State,exclude:ReadonlySet<string>){
    // A right-click on English in an unopened file may show the other existing
    // translations, but it must never purchase translations for unselected text.
    for(const b of [...s.blocks]){
      if(this.disposed||s.doc.isClosed||this.files.get(s.uri)!==s||!s.partialMode)return;
      if(exclude.has(b.id)||!b.source.editable||b.orphan||b.draft||b.chinese||b.request)continue;
      try{
        const cfg=this.configProjection(s.doc),input=this.translationInput(b),key=this.translationKey(cfg,b),hash=b.source.rawHash;
        const valid=(value:string)=>!!value.trim()&&atomsPreserved(input.text,value);
        const value=(await this.memory.get(key,valid))?.value??await this.legacyTranslations.lookup(cfg,input,valid);
        if(value===undefined)continue;
        const live=s.blocks.find(x=>x.id===b.id);
        if(!this.disposed&&this.files.get(s.uri)===s&&!s.doc.isClosed&&live&&!live.draft&&!live.request&&!live.chinese&&live.source.rawHash===hash&&s.partialMode&&!(cfg.mode==='mock'&&this.configProjection(s.doc).mode==='openai')){
          live.chinese=value;live.translationOrigin=cfg.mode;live.autoTracked=true;live.status='synced';live.reason=undefined;
          // Promote a matched historical value without a remote model request.
          void this.memory.resolve({key,validate:valid,loadLegacy:async()=>value},async()=>value).catch(()=>{});
        }
      }catch{/* An unreadable record must not silently become a paid request here. */}
    }
    this.sendSnapshot();
  }
  private selectedTranslations(s:State,items:readonly {blockId:string;baseHash:string}[]){
    if(this.disposed||s.doc.isClosed||s.diskConflict||s.diskPending||s.initializing||this.store.error||!items.length||items.length>5000)return new Set<string>();
    const ids=new Set<string>();
    for(const item of items){
      if(!item||typeof item.blockId!=='string'||typeof item.baseHash!=='string')continue;
      const b=s.blocks.find(b=>b.id===item.blockId);
      if(!b||b.source.rawHash!==item.baseHash||!b.source.editable||b.orphan||b.draft||['conflict','applying','translating','revising','review'].includes(b.status))continue;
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
    if(!s||doc.version!==version||s.uri!==this.activeUri){await vscode.window.showInformationMessage('英文选区已变化，请重新选中段落。');return;}
    const hits=s.blocks.filter(b=>ranges.some(r=>r.start===r.end?(b.source.start<=r.start&&r.start<b.source.end):(r.start<b.source.end&&r.end>b.source.start)));
    const selected=this.selectedTranslations(s,hits.map(b=>({blockId:b.id,baseHash:b.source.rawHash})));
    if(!selected.size)await vscode.window.showInformationMessage('选区没有可重译的普通正文，已有草稿、只读公式和冲突段落不会被覆盖。');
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
    if(this.disposed||this.files.get(s.uri)!==s||s.doc.isClosed||s.diskConflict||s.diskPending||s.initializing||s.translationPaused)return;
    const b=s.blocks.find(x=>x.id===q.blockId);
    if(!b||!b.source.editable||b.orphan||b.draft||b.source.rawHash!==q.hash||b.request||
      ['applying','conflict','revising','review','translating'].includes(b.status))return;
    if(!q.refreshId&&b.status==='synced'&&b.chinese)return;
    return b;
  }
  private liveTranslation(q:TranslationTask,a:ActiveTranslation):Mirror|undefined{
    const s=q.state;
    if(this.disposed||this.files.get(s.uri)!==s||s.doc.isClosed||a.controller.signal.aborted||s.diskConflict||s.diskPending)return;
    const b=s.blocks.find(x=>x.id===q.blockId);
    return b&&b.source.editable&&!b.orphan&&!b.draft&&b.request===a.controller&&b.source.rawHash===q.hash?b:undefined;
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
          if(score===7)break;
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
      if(b&&!b.draft&&!b.orphan&&!b.request&&b.source.editable){b.status='failed';b.reason='未发送：'+reason;}
    }
    for(const [q,a] of this.activeTranslations){
      if(q.state!==s||a.dispatched||a.resultReady)continue;
      const b=this.liveTranslation(q,a);if(!b)continue;
      a.controller.abort();b.request=undefined;b.status='failed';b.reason=(a.attempts?'未重试：':'未发送：')+reason;
    }
    // Already-sent jobs may still return successfully; preserve their result
    // rather than aborting paid work, but issue no new request for paused state.
  }
  private failWaitingDuplicates(q:TranslationTask,a:ActiveTranslation,reason:string){
    const rest:TranslationTask[]=[];
    for(const candidate of this.translationQueue){
      const b=this.eligibleTask(candidate);
      if(b&&this.taskGroup(this.configProjection(candidate.state.doc),b,candidate)===a.groupKey){
        b.status='failed';b.reason=reason;
      }else rest.push(candidate);
    }
    this.translationQueue=rest;
  }
  private async generateTranslation(q:TranslationTask,b:Mirror,a:ActiveTranslation,cfg:ProviderConfig,input:ReturnType<StudioController['translationInput']>):Promise<string>{
    const s=q.state,signal=a.controller.signal;
    const guard=()=>{
      if(!this.liveTranslation(q,a)||s.translationPaused||this.configProjection(s.doc).mode!==cfg.mode)
        throw new ProviderError('ABORTED','模型模式或当前英文已变化，已取消旧请求。');
    };
    // Only the actual cache-miss generator enters the shared network permit.
    // Cache hits and cross-window duplicate waits consume no network permits.
    let protocol:'single'|'segments'|'compact'='single';
    for(let attempt=0;;attempt++){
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
      const canRetry=attempt===0&&a.generation===this.providerGeneration&&!!this.liveTranslation(q,a)&&!s.translationPaused&&!signal.aborted;
      const retryProtocol:'segments'|'compact'|undefined=canRetry&&failure instanceof ProviderError&&failure.code==='SCHEMA'&&protocol==='single'?failure.translationFallback:undefined;
      const retryRate=canRetry&&failure instanceof ProviderError&&failure.code==='HTTP'&&failure.status===429&&(failure.retryAfterMs??0)<=60_000;
      if(retryProtocol)protocol=retryProtocol;
      if(!retryProtocol&&!retryRate)throw failure;
      // At most ONE extra request per generation, for proven marker/segment failure OR
      // rate-limit (not both). Each actual attempt obtains a global permit;
      // ambiguous network/timeout/auth are never replayed blindly.
    }
  }
  private async runTranslation(q:TranslationTask,b:Mirror,a:ActiveTranslation,cfg:ProviderConfig){
    const s=q.state,controller=a.controller,started=Date.now();let cacheHit=false;
    try{
      const input=this.translationInput(b),key=this.translationKey(cfg,b);
      const valid=(value:string)=>!!value.trim()&&atomsPreserved(input.text,value);
      const result=await this.memory.resolve({key,refreshId:q.refreshId,signal:controller.signal,validate:valid,
        loadLegacy:()=>this.legacyTranslations.lookup(cfg,input,valid)},()=>this.generateTranslation(q,b,a,cfg,input));
      cacheHit=result.cacheHit;const zh=result.value;
      const live=this.liveTranslation(q,a);
      if(!live){if(a.attempts)this.diagnostics?.cancel('translate',Date.now()-started);return;}
      if(!zh.trim()||!atomsPreserved(input.text,zh))throw new Error('译文锁定标记不完整，未覆盖原文。');
      if(!cacheHit&&a.attempts)this.diagnostics?.record('translate',Date.now()-started);
      if(cfg.mode==='mock'&&this.configProjection(s.doc).mode==='openai'){
        live.status='idle';live.request=undefined;live.reason=undefined;this.queueTranslations(s,false,live.id);
      }else{live.chinese=zh;live.translationOrigin=cfg.mode;live.status='synced';live.request=undefined;live.reason=undefined;}
    }catch(e){
      const live=this.liveTranslation(q,a);
      if(!live){if(a.attempts)this.diagnostics?.cancel('translate',Date.now()-started);return;}
      if(!cacheHit&&a.attempts)this.diagnostics?.record('translate',Date.now()-started,e);
      if(a.generation!==this.providerGeneration||(e instanceof ProviderError&&e.code==='ABORTED')){
        live.status='idle';live.request=undefined;live.reason=undefined;
        if(!this.providerRefreshTimer&&!s.translationPaused)this.queueTranslations(s,false,live.id);
        return;
      }
      const reason=safeError(e);live.status='failed';live.reason=reason;live.request=undefined;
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
    return {type:'snapshot',documentUri:s?.uri??'',documentHash:s?hashText(s.text):'',version:s?.version??0,sessionEpoch:this.sessionEpoch,
      translationProgress:this.translationProgress(),references:s?.references,referenceVersion:s?.referenceVersion,mode:this.mode,providerMode:this.testProvider?'mock':cfg.get('providerMode','mock'),dirty:s?.doc.isDirty??false,notice:s?.notice??this.store.error,selectedBlockId:this.selectedBlockId,
      projectFiles:this.projectFiles,history:this.store.data.history.slice(-30),
      blocks:(s?.blocks??[]).map(b=>{const projection=this.readingProjection(b.source);const visibleSource=projection.source;const visibleMirror=(value:string)=>removeSourceCommentsFromMirrorText(value,projection.comments);const presentation=b.source.presentation;const display=(value:string|undefined,math=true)=>value===undefined?undefined:projectDisplayMacros(value,b.source.displayMacros,math);return ({id:b.id,kind:b.source.kind,presentation,source:visibleSource,displaySource:projection.displaySource,displayMacros:b.source.displayMacros,algorithms:b.orphan?[]:projection.algorithms,chinese:!b.source.editable&&presentation?.hidden&&!b.draft?'':!b.source.editable&&presentation?.text!==undefined&&!b.draft?presentation.text:!b.source.editable&&(!b.chinese||b.chinese===b.source.source)?visibleSource:visibleMirror(b.chinese||modelText(b.source)),translationReady:b.source.editable&&!!b.chinese,
        figuresPending:s?.figurePreviews?.get(b.id)?.pending??false,figureCaption:s?.figurePreviews?.get(b.id)?.view.caption,figureDisplayCaption:display(s?.figurePreviews?.get(b.id)?.view.caption),figureReason:s?.figurePreviews?.get(b.id)?.view.reason,
        figures:(s?.figurePreviews?.get(b.id)?.images??[]).map(({assetPath,...graphic})=>({...graphic,displayCaption:display(graphic.caption),src:assetPath&&this.panel?this.panel.webview.asWebviewUri(vscode.Uri.file(assetPath)).toString():undefined})),
        editable:!!(b.source.editable&&!b.orphan&&!s?.diskConflict&&!s?.diskPending&&!s?.initializing&&!this.store.error),reason:b.reason??b.source.reason,
        inlineTargets:b.orphan||!b.source.editable||!s||s.doc.isClosed||s.diskConflict||s.diskPending||s.initializing||this.store.error||b.status==='applying'||b.status==='conflict'||(!!b.draft&&b.draft.operationType!=='revise')?[]:inlineTargets(b.source).map(target=>({...target,displayTex:target.kind==='formula'?display(target.tex):target.tex})),draftAtomEdits:b.draft?.operationType==='revise'?b.draft.atomEdits:undefined,draftBaseDocumentHash:b.draft?.baseDocumentHash,currentHash:b.source.rawHash,baseHash:b.draft?.baseHash??b.source.rawHash,status:b.status,draft:b.draft?(['formula','table'].includes(b.draft.operationType??'')?stripLatexComments(b.draft.text):visibleMirror(b.draft.text)):undefined,draftKind:b.draft?.operationType??'revise',draftFormulaId:b.draft?.operationType==='formula'?b.draft.formulaId:undefined,draftTableId:b.draft?.operationType==='table'?b.draft.tableId:undefined,draftCellId:b.draft?.operationType==='table'?b.draft.cellId:undefined,revision:b.draft?.revision??0,
        formulas:b.orphan||['table','figure','algorithm'].includes(b.source.kind)?[]:formulaTargets(b.source).map(target=>({...target,displayTex:display(target.tex),editable:!!(s&&!s.doc.isClosed&&!s.diskConflict&&!s.diskPending&&!s.initializing&&!this.store.error&&b.status!=='applying'&&b.status!=='conflict'&&(!b.draft||b.draft.operationType==='formula'&&b.draft.formulaId===target.id&&b.draft.baseHash===b.source.rawHash&&b.draft.baseDocumentHash===hashText(s.text)))})),
        tables:b.orphan?[]:tableViews(b.source).map(table=>({...table,displayCaption:display(table.caption),rows:table.rows.map(row=>({...row,cells:row.cells.map(cell=>({...cell,displayTex:display(cell.tex),
          editable:!!(cell.editable&&s&&!s.doc.isClosed&&!s.diskConflict&&!s.diskPending&&!s.initializing&&!this.store.error&&b.status!=='applying'&&b.status!=='conflict'&&
            (!b.draft||b.draft.operationType==='table'&&b.draft.tableId===table.id&&b.draft.cellId===cell.id&&b.draft.baseHash===b.source.rawHash&&b.draft.baseDocumentHash===hashText(s.text)))
        }))}))})),
        canInsert:b.source.kind==='paragraph'&&b.source.editable&&!b.draft&&!b.orphan&&!s?.diskConflict&&!s?.diskPending,
        canDelete:b.source.kind==='paragraph'&&b.source.editable&&!b.draft&&!b.orphan&&!s?.diskConflict&&!s?.diskPending&&b.source.atoms.every(a=>a.kind==='whitespace'),
        lastAppliedOperationId:this.store.data.operations.filter(o=>o.uri===s?.uri&&o.blockId===b.id&&o.status==='applied').at(-1)?.id,
        lastAppliedRevision:this.store.data.operations.filter(o=>o.uri===s?.uri&&o.blockId===b.id&&o.status==='applied').at(-1)?.revision,
        proposal:b.proposal?{operationType:b.proposal.operationType,atomEdits:b.proposal.atomEdits,operationId:b.proposal.operationId,summary:visibleMirror(b.proposal.summary),englishBefore:stripLatexComments(b.proposal.englishBefore),englishAfter:stripLatexComments(b.proposal.englishAfter),uncertain:b.proposal.uncertain}:undefined,
        atoms:projection.atoms,
        sourceStart:b.source.start,sourceEnd:b.source.end})})};
  }
  private sendSnapshot(){if(!this.disposed&&this.panel)void this.panel.webview.postMessage(this.snapshot());}
  private async persist(propagate=true){
    try{await this.store.save();}
    catch(e){const s=this.current();if(s)s.notice='草稿或操作记录保存失败：'+safeError(e);this.sendSnapshot();if(propagate)throw e;}
  }
  private ensurePanel(){
    if(this.panel){this.panel.reveal(undefined,true);return;}
    this.panel=vscode.window.createWebviewPanel('bilingualStudio.mirror','中文论文镜像',vscode.ViewColumn.Beside,{enableScripts:true,retainContextWhenHidden:true,localResourceRoots:[vscode.Uri.joinPath(this.context.extensionUri,'media'),vscode.Uri.joinPath(this.context.extensionUri,'legacy','media'),vscode.Uri.file(this.figureAssets.directory)]});
    this.setupPanel(this.panel);
  }
  restorePanel(panel:vscode.WebviewPanel){
    this.panel=panel;panel.webview.options={enableScripts:true,localResourceRoots:[vscode.Uri.joinPath(this.context.extensionUri,'media'),vscode.Uri.joinPath(this.context.extensionUri,'legacy','media'),vscode.Uri.file(this.figureAssets.directory)]};
    this.setupPanel(panel);
    const doc=vscode.window.visibleTextEditors.find(e=>allowedSource(e.document))?.document;
    if(doc)void this.openDocument(doc,false).catch(e=>this.notice(safeError(e)));
  }
  private setupPanel(panel:vscode.WebviewPanel){
    this.sessionEpoch+=1;panel.webview.html=getStudioHtml(panel.webview,this.context.extensionUri);
    panel.webview.onDidReceiveMessage(m=>{void this.handleMessage(m).catch(e=>this.notice(safeError(e)));});
    panel.onDidDispose(()=>{if(this.panel===panel)this.panel=undefined;});
  }
  private async notice(text:string){const s=this.current();if(s)s.notice=text;await this.panel?.webview.postMessage({type:'notice',text});this.sendSnapshot();}
  private findBlock(m:any):{s:State;b:Mirror}|undefined{
    const s=this.current();
    if(!s||m.documentUri!==undefined&&m.documentUri!==s.uri||typeof m.blockId!=='string')return;
    const b=s.blocks.find(x=>x.id===m.blockId);return b?{s,b}:undefined;
  }
  private async saveDraft(s:State,b:Mirror,m:any):Promise<boolean>{
    if(typeof m.text!=='string'||m.text.length>100000||typeof m.baseHash!=='string'||!Number.isSafeInteger(m.revision)||m.revision<1)return false;
    if(!b.source.editable&&!b.draft||b.status==='applying'||b.draft?.operationType&&b.draft.operationType!=='revise')return false;
    // Older webviews do not know this field; never silently erase a staged
    // list on their behalf. A modern explicit [] means clear the atom draft.
    const atomEdits=normalizedInlineEdits(m.atomEdits===undefined?b.draft?.atomEdits:m.atomEdits);
    if(!atomEdits||m.baseDocumentHash!==undefined&&(typeof m.baseDocumentHash!=='string'||!/^([0-9a-f]{64})$/.test(m.baseDocumentHash)))return false;
    if(this.store.data.operations.some(o=>o.uri===s.uri&&o.blockId===b.id&&o.revision===m.revision&&o.baseHash===m.baseHash&&o.status==='applied'))return false;
    if(b.draft&&m.revision<b.draft.revision)return false;
    if(b.draft&&m.revision===b.draft.revision){
      if(m.text!==b.draft.text||m.baseHash!==b.draft.baseHash||m.baseDocumentHash!==undefined&&m.baseDocumentHash!==b.draft.baseDocumentHash||!sameInlineEdits(atomEdits,b.draft.atomEdits))return false;
      return true;
    }
    // Keep the original common base forever until the user discards / resolves the conflict.
    const baseHash=b.draft?.baseHash??m.baseHash,baseChinese=b.draft?.baseChinese??removeSourceCommentsFromMirrorText(b.chinese,this.readingProjection(b.source).comments);
    if(b.draft&&(m.baseHash!==baseHash||m.baseDocumentHash!==undefined&&b.draft.baseDocumentHash!==undefined&&m.baseDocumentHash!==b.draft.baseDocumentHash))return false;
    b.request?.abort();b.request=undefined;b.proposal=undefined;
    b.draft={operationType:'revise',uri:s.uri,id:b.id,kind:b.source.kind,source:b.draft?.source??b.source.source,sourceStart:b.draft?.sourceStart??b.source.start,sourceEnd:b.draft?.sourceEnd??b.source.end,baseHash,baseDocumentHash:b.draft?.baseDocumentHash??m.baseDocumentHash??hashText(s.text),baseChinese,text:m.text,atomEdits,revision:m.revision,savedAt:Date.now()};
    b.status=baseHash===b.source.rawHash&&!b.orphan&&!s.diskConflict&&!s.diskPending&&(!atomEdits.length||b.draft.baseDocumentHash===hashText(s.text))?'draft':'conflict';
    b.reason=b.status==='conflict'?'英文已变化，草稿已保留；请重新核对英文。':undefined;
    this.store.putDraft(b.draft);await this.persist();this.sendSnapshot();return true;
  }
  private async revise(s:State,b:Mirror){
    const d=b.draft;
    if(b.status==='revising'&&b.request&&!b.request.signal.aborted)return;
    if(d?.operationType==='formula'){this.prepareFormulaProposal(s,b);this.sendSnapshot();return;}
    if(d?.operationType==='table'){this.prepareTableProposal(s,b);this.sendSnapshot();return;}
    if(d?.operationType==='insert'||d?.operationType==='delete'){await this.reviseStructure(s,b);return;}
    if(!d||b.orphan||!b.source.editable||s.diskConflict||s.diskPending||s.doc.isClosed||d.baseHash!==b.source.rawHash){
      b.status='conflict';b.reason='无法验证原英文版本，拒绝写回。';this.sendSnapshot();return;
    }
    if(!d.baseChinese.trim()){
      b.status='conflict';b.reason='此前没有经过验证的中文基准，不能生成可靠写回建议。草稿已保留；请先复制草稿，再重新翻译并编辑。';this.sendSnapshot();return;
    }
    const src=modelText(b.source);
    if(!atomsPreserved(src,d.text)){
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
      const out=await p.revise(revisionModelInput({beforeEnglish:src,beforeChinese:d.baseChinese,afterChinese:d.text,blockId:b.id,
        slots:b.source.slots.map(x=>({id:x.id,text:x.text})),atoms:b.source.atoms.map(x=>({id:x.id,kind:x.kind,display:'[[LOCK_'+x.id+']]'}))},extractLatexComments(b.source.source)),req.signal);
      const live=s.blocks.find(x=>x.id===b.id);
      if(!live||live.request!==req||req.signal.aborted||live.draft?.revision!==d.revision||live.draft.text!==d.text||!sameInlineEdits(live.draft.atomEdits,explicit)||explicit.length>0&&d.baseDocumentHash!==hashText(s.doc.getText())||live.source.rawHash!==d.baseHash||live.orphan||s.diskConflict||s.diskPending||s.doc.isClosed){this.diagnostics?.cancel('revise',Date.now()-started);return;}
      const safe=explicit.length?validateInlineRevision(s.doc.getText(),live.source,out.changes,explicit):validateRevision(s.doc.getText(),live.source,out.changes);
      this.diagnostics?.record('revise',Date.now()-started);
      const spanEnd=live.source.end+safe.edits.reduce((n,x)=>n+x.text.length-(x.end-x.start),0);
      const englishAfter=safe.result.slice(live.source.start,spanEnd);
      const highRisk=out.changes.some(c=>numOrClaim.test(c.expectedOldText)||numOrClaim.test(c.replacement));
      live.proposal={operationType:'revise',atomEdits:explicit,operationId:randomUUID(),summary:(explicit.length?'包含用户明确修改的公式/符号/数据，必须确认。 ':'')+out.summary,englishBefore:live.source.source,englishAfter,uncertain:out.uncertain||highRisk||explicit.length>0,baseHash:d.baseHash,revision:d.revision,draft:d.text,changes:out.changes};
      live.status='review';live.request=undefined;this.sendSnapshot();
      if(this.mode==='auto'&&cfg.mode!=='mock'&&!live.proposal.uncertain&&out.changes.length>0)await this.confirm(s,live,live.proposal.operationId);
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
    const d:StoredDraft={operationType:'formula',formulaId:target.id,uri:s.uri,id:b.id,kind:b.source.kind,
      source:b.source.source,sourceStart:b.source.start,sourceEnd:b.source.end,baseHash:b.source.rawHash,
      baseDocumentHash:hashText(s.doc.getText()),baseChinese:existing?.baseChinese??b.chinese,text:msg.text,revision,savedAt:Date.now()};
    b.request?.abort();b.request=undefined;b.draft=d;b.proposal=undefined;b.reason=undefined;b.status='draft';
    this.store.putDraft(d);await this.persist();
    const live=s.blocks.find(x=>x.id===b.id);
    if(live&&live.draft?.revision===revision&&live.draft.operationType==='formula'&&live.draft.formulaId===target.id){
      this.prepareFormulaProposal(s,live);
    }
    this.sendSnapshot();
  }
  /** Formula edits are strictly local. Never call a model or auto-apply even in auto mode. */
  private prepareFormulaProposal(s:State,b:Mirror){
    const d=b.draft;
    if(!d||d.operationType!=='formula'||typeof d.formulaId!=='string'||b.orphan||s.diskConflict||s.diskPending||
        s.doc.isClosed||b.source.kind==='table'||b.source.kind==='figure'||b.source.rawHash!==d.baseHash||d.baseDocumentHash!==hashText(s.doc.getText())||this.store.error){
      b.proposal=undefined;b.status='conflict';b.reason='公式编辑的英文基准已变化；草稿已保留。';return;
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
    const table=tableViews(b.source).find(t=>t.id===msg.tableId);
    const target=table?.rows.flatMap(row=>row.cells).find(cell=>cell.id===msg.cellId&&cell.editable);
    if(!table||!target)return;
    const existing=b.draft;
    if(existing&&(existing.operationType!=='table'||existing.tableId!==table.id||existing.cellId!==target.id||
        existing.baseHash!==b.source.rawHash||existing.baseDocumentHash!==hashText(s.doc.getText())))return;
    if(existing&&existing.text===msg.text){if(!b.proposal)this.prepareTableProposal(s,b);this.sendSnapshot();return;}
    if(!existing&&target.tex===msg.text)return;
    const revision=Math.max(existing?.revision??0,...this.store.data.operations.filter(o=>o.uri===s.uri&&o.blockId===b.id).map(o=>o.revision))+1;
    const d:StoredDraft={operationType:'table',tableId:table.id,cellId:target.id,uri:s.uri,id:b.id,kind:b.source.kind,
      source:b.source.source,sourceStart:b.source.start,sourceEnd:b.source.end,baseHash:b.source.rawHash,
      baseDocumentHash:hashText(s.doc.getText()),baseChinese:existing?.baseChinese??b.source.source,text:msg.text,revision,savedAt:Date.now()};
    b.request?.abort();b.request=undefined;b.draft=d;b.proposal=undefined;b.reason=undefined;b.status='draft';
    this.store.putDraft(d);await this.persist();
    const live=s.blocks.find(x=>x.id===b.id);
    if(live&&live.draft?.revision===revision&&live.draft.operationType==='table'&&live.draft.tableId===table.id&&live.draft.cellId===target.id){
      this.prepareTableProposal(s,live);
    }
    this.sendSnapshot();
  }
  private prepareTableProposal(s:State,b:Mirror){
    const d=b.draft;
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
    if(b.draft||b.orphan||s.diskConflict||s.diskPending||s.doc.isClosed||!b.source.editable||!b.chinese||b.status!=='synced'||b.source.kind!=='paragraph'||msg.baseHash!==b.source.rawHash)return;
    if(operationType==='insert'&&(typeof msg.text!=='string'||!msg.text.trim()||msg.text.length>10000))return;
    const revision=Math.max(0,...this.store.data.operations.filter(o=>o.uri===s.uri&&o.blockId===b.id).map(o=>o.revision))+1;
    const d:StoredDraft={operationType,uri:s.uri,id:b.id,kind:b.source.kind,source:b.source.source,sourceStart:b.source.start,sourceEnd:b.source.end,
      baseHash:b.source.rawHash,baseDocumentHash:hashText(s.text),baseChinese:b.chinese,text:operationType==='insert'?msg.text:'',revision,savedAt:Date.now()};
    b.request?.abort();b.request=undefined;b.draft=d;b.status='draft';this.store.putDraft(d);await this.persist();this.sendSnapshot();
    await this.reviseStructure(s,b);
  }
  private async reviseStructure(s:State,b:Mirror){
    const d=b.draft;
    if(!d||d.operationType!=='insert'&&d.operationType!=='delete'||b.orphan||s.diskConflict||s.diskPending||s.doc.isClosed||b.source.rawHash!==d.baseHash){
      b.status='conflict';b.reason='结构操作的英文基准已变化。';this.sendSnapshot();return;
    }
    const kind=d.operationType,request=new AbortController();b.request?.abort();b.request=request;b.status='revising';b.proposal=undefined;this.sendSnapshot();
    const started=Date.now(),phase=kind==='insert'?'create-prose':'apply';
    try{
      let english='',summary='明确删除该普通正文段落';
      if(kind==='insert'){
        validateInsertParagraph(s.doc.getText(),b.source,'A new ordinary paragraph.');
        const {p}=await this.provider(s.doc);
        if(request.signal.aborted||s.diskConflict||s.diskPending||s.doc.isClosed){this.diagnostics?.cancel(phase,Date.now()-started);return;}
        if(!p.createProse)throw new Error('当前模型服务未提供新增段落能力。');
        const result=await p.createProse(createProseModelInput({chinese:d.text,context:modelText(b.source),blockId:b.id},extractLatexComments(b.source.source)),request.signal);
        english=result.english.trim();summary=result.summary;
        if(!english)throw new Error('没有可用的新增英文段落，中文草稿已保留。');
      }
      const live=s.blocks.find(x=>x.id===b.id);
      if(!live||live.request!==request||request.signal.aborted||live.draft?.revision!==d.revision||live.source.rawHash!==d.baseHash||live.orphan||s.diskConflict||s.diskPending||s.doc.isClosed){this.diagnostics?.cancel(phase,Date.now()-started);return;}
      const safe=kind==='insert'?validateInsertParagraph(s.doc.getText(),live.source,english):validateDeleteParagraph(s.doc.getText(),live.source);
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
    void this.panel?.webview.postMessage({type:'ack',status,operationId:id,documentUri:s.uri,blockId:op?.blockId??b?.id,revision:op?.revision??b?.draft?.revision});
  }
  private async confirm(s:State,b:Mirror|undefined,id:string){
    if(typeof id!=='string'||id.length>128)return;
    // Serialize commit attempts. Replayed operation IDs never execute twice.
    const work=this.commitQueue.catch(()=>{}).then(async()=>{
      const old=this.store.operation(id);
      if(old){if(old.uri!==s.uri)return;if(old.status==='pending'){old.status=hashText(s.doc.getText())===old.afterHash?'applied':'failed';await this.persist();}this.ack(s,b,id,old.status==='applied'?'applied':'conflict');return;}
      if(!b||!b.proposal||b.proposal.operationId!==id)return;
      const p=b.proposal,d=b.draft;
      if(!d||b.orphan||s.diskConflict||s.diskPending||s.doc.isClosed||d.revision!==p.revision||d.text!==p.draft||b.source.rawHash!==p.baseHash||this.store.error||
        (p.operationType==='revise'&&(!sameInlineEdits(d.atomEdits,p.atomEdits)||(d.atomEdits?.length??0)>0&&d.baseDocumentHash!==hashText(s.doc.getText())))||
        (p.operationType==='formula'&&(d.operationType!=='formula'||!p.formulaId||p.formulaId!==d.formulaId||d.baseDocumentHash!==hashText(s.doc.getText())))||
        (p.operationType==='table'&&(d.operationType!=='table'||!p.tableId||!p.cellId||p.tableId!==d.tableId||p.cellId!==d.cellId||
          b.source.kind!=='table'||b.source.editable||d.baseDocumentHash!==hashText(s.doc.getText())))){
        b.status='conflict';b.reason='确认过期，源文或草稿已变化。';b.proposal=undefined;this.ack(s,b,id,'conflict');this.sendSnapshot();return;
      }
      const fail=(reason:string)=>{b.status='conflict';b.reason=reason;b.proposal=undefined;this.ack(s,b,id,'conflict');this.sendSnapshot();};
      try{
        const doc=s.doc,orig=doc.getText(),version=doc.version;
        const safe=p.operationType==='insert'?validateInsertParagraph(orig,b.source,p.newEnglish??''):p.operationType==='delete'?validateDeleteParagraph(orig,b.source):
          p.operationType==='formula'?validateFormulaEdit(orig,b.source,p.formulaId!,d.text):
          p.operationType==='table'?validateTableCellEdit(orig,b.source,p.tableId!,p.cellId!,d.text):
          p.operationType==='revise'&&d.atomEdits?.length?validateInlineRevision(orig,b.source,p.changes,d.atomEdits):validateRevision(orig,b.source,p.changes);
        const journal:StoredOperation={id,uri:s.uri,blockId:b.id,baseHash:d.baseHash,revision:d.revision,beforeHash:hashText(orig),afterHash:hashText(safe.result),status:'pending',savedAt:Date.now()};
        this.store.putOperation(journal);await this.persist();
        // Persisting intent can take time. Revalidate immediately before creating the VS Code edit.
        const editor=safe.edits.length?vscode.window.visibleTextEditors.find(e=>e.document===doc)??await vscode.window.showTextDocument(doc,{preserveFocus:true,preview:false}):undefined;
        let currentDisk:string|undefined;
        try{currentDisk=hashText(new TextDecoder('utf-8').decode(await vscode.workspace.fs.readFile(doc.uri)));}catch{/* cannot safely confirm a disk state */}
        if(!currentDisk||!s.diskHash||currentDisk!==s.diskHash||doc.version!==version||doc.getText()!==orig||s.diskConflict||s.diskPending||b.draft?.revision!==p.revision){
          journal.status='failed';await this.persist();fail('准备回写时发现英文或中文已有变化，未执行编辑。');return;
        }
        b.status='applying';s.commit={id,blockId:b.id,afterHash:journal.afterHash,targetStart:b.source.start,targetEnd:p.operationType==='insert'?b.source.end:p.operationType==='delete'?-1:b.source.end+safe.edits.reduce((n,e)=>n+e.text.length-(e.end-e.start),0),targetKind:b.source.kind};this.sendSnapshot();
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
        this.reconcile(s,doc);s.commit=undefined;
        const live=s.blocks.find(x=>x.id===b.id);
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
          live.draft=undefined;live.proposal=undefined;live.reason=undefined;
        }else if(live){s.blocks=s.blocks.filter(x=>x!==live);}
        let authored=(p.operationType==='revise'||p.operationType==='formula'&&formulaPreserved)&&live&&!live.orphan?live:undefined;
        if(p.operationType==='insert'){
          const e=safe.edits[0];
          const inserted=s.blocks.find(n=>n.source.kind==='paragraph'&&n.source.start>=e.start&&n.source.end<=e.start+e.text.length&&n.source.source.trim()===p.newEnglish);
          if(inserted){inserted.chinese=d.text;inserted.status='synced';authored=inserted;}
        }
        if(authored){
          authored.translationOrigin='author';authored.autoTracked=true;
          this.store.data.committed.push({uri:s.uri,hash:authored.source.rawHash,start:authored.source.start,end:authored.source.end,documentHash:hashText(s.doc.getText()),chinese:authored.chinese,at:Date.now()});
        }
        this.store.deleteDraft(s.uri,b.id);
        journal.status='applied';this.store.addHistory({at:Date.now(),uri:s.uri,blockId:b.id,operationId:id,summary:p.summary,status:'applied'});
        // The pending record already exists durably; if completion persistence fails, replay remains at-most-once.
        await this.persist();
        if(authored){
          // An already-authorized exact source edit must not fail or roll back
          // because an auxiliary translation-memory write encounters I/O trouble.
          try{await this.rememberAuthorTranslation(s,authored,p.operationType==='formula'||p.operationType==='revise'&&d.text===removeSourceCommentsFromMirrorText(d.baseChinese,extractLatexComments(b.source.source))?undefined:id);}catch{/* Durable workspace transaction remains authoritative. */}
        }
        s.notice=s.doc.isDirty?'已安全回写到英文编辑缓冲区。按 Ctrl+S 保存后，Codex 读取到磁盘新内容。':'已同步。';
        this.ack(s,live??b,id,'applied');this.sendSnapshot();
        if(p.operationType==='formula'&&live?.source.editable&&!formulaPreserved)this.queueTranslations(s,false,live.id);
      }catch(e){s.commit=undefined;fail('写回拒绝：'+safeError(e));}
    });
    this.commitQueue=work;await work;
  }
  private async discard(s:State,b:Mirror){
    if(b.status==='applying')return;
    const op=b.proposal?.operationId??'discard',priorDraft=b.draft;
    b.request?.abort();b.draft=undefined;b.proposal=undefined;b.reason=undefined;
    this.store.deleteDraft(s.uri,b.id);await this.persist();
    if(b.orphan)s.blocks=s.blocks.filter(x=>x!==b);
    else if(!b.source.editable){b.chinese=b.source.source;b.status='readonly';}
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
        if(!op||op.uri!==s.uri||pending.documentUri!==op.uri||pending.blockId!==op.blockId||pending.revision!==op.revision||pending.baseHash!==op.baseHash)continue;
        if(op.status==='pending'&&hashText(s.doc.getText())===op.afterHash){op.status='applied';await this.persist();}
        this.ack(s,s.blocks.find(x=>x.id===op.blockId),op.id,op.status==='applied'?'applied':'conflict');
      }
      // Restore only drafts belonging to the active source; never replay an acknowledged or pending transaction.
      if(Array.isArray(msg.pendingDrafts))for(const d of msg.pendingDrafts.slice(0,200)){
        const applied=s&&this.store.data.operations.find(o=>o.uri===s.uri&&o.blockId===d.blockId&&o.revision===d.revision&&o.baseHash===d.baseHash);
        if(applied){if(applied.status==='applied')this.ack(s!,s!.blocks.find(x=>x.id===applied.blockId),applied.id,'applied');continue;}
        const hit=this.findBlock(d);if(hit&&(!hit.b.draft||d.revision>hit.b.draft.revision))await this.saveDraft(hit.s,hit.b,d);
      }
      this.sendSnapshot();return;
    }
    if(type==='settings'){await vscode.commands.executeCommand('bilingualStudio.configure');return;}
    if(type==='setMode'){
      if(msg.mode==='confirm'||msg.mode==='auto'){
        // UI offers an explicit toggle; only plain, non-risky, safe revisions can be auto-applied.
        this.mode=msg.mode;this.sendSnapshot();
      }return;
    }
    if(type==='selectFile'&&typeof msg.uri==='string'){
      if(this.projectFiles.some(x=>x.uri===msg.uri)){const doc=await vscode.workspace.openTextDocument(vscode.Uri.parse(msg.uri));await this.openDocument(doc,false);}
      return;
    }
    if(type==='stop'){
      const s=this.current();if(s){this.translationQueue=this.translationQueue.filter(x=>x.state!==s);
        if(s.timer){clearTimeout(s.timer);s.timer=undefined;}
        s.translationPaused='用户暂停';s.notice='翻译已停止；已有译文与草稿保留，点击同步继续。';
        for(const b of s.blocks){b.request?.abort();b.request=undefined;if(b.status==='revising'||b.status==='translating')b.status=b.draft?'draft':'idle';}this.sendSnapshot();}
      return;
    }
    if(type==='refresh'){const s=this.current();if(s){
      this.reconcile(s,s.doc);this.updateFigures(s,true);void this.updateReferences(s);s.partialMode=false;s.translationPaused=undefined;
      if(s.notice?.startsWith('翻译暂停：')||s.notice?.startsWith('翻译已停止'))s.notice=undefined;
      for(const b of s.blocks)if(b.status==='failed'&&b.source.editable&&!b.draft&&!b.orphan&&!b.request){
        b.status=b.chinese&&atomsPreserved(modelText(b.source),b.chinese)?'synced':'idle';b.reason=undefined;
      }
      this.queueTranslations(s,false);this.sendSnapshot();
    }return;}
    if(type==='retranslateBlocks'){
      const s=this.current();if(!s||msg.documentUri!==s.uri||!Array.isArray(msg.blocks)||msg.blocks.length>5000)return;
      this.selectedTranslations(s,msg.blocks);return;
    }
    const s=this.current();
    if(type==='confirm'&&s&&typeof msg.operationId==='string'){
      if(msg.documentUri!==undefined&&msg.documentUri!==s.uri)return;
      const hit=this.findBlock(msg);await this.confirm(s,hit?.b,msg.operationId);return;
    }
    const hit=this.findBlock(msg);if(!hit)return;
    const {b}=hit;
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
    await this.openDocument(doc,false);
    const root=await fs.realpath(vscode.workspace.getWorkspaceFolder(doc.uri)?.uri.fsPath??path.dirname(doc.uri.fsPath));
    this.projectRoot=doc.uri.toString();const out:Array<{uri:string,label:string}>=[],seen=new Set<string>(),warnings:string[]=[];
    const inside=(f:string)=>{const r=path.relative(root,f);return !!r&&!r.startsWith('..'+path.sep)&&r!=='..'&&!path.isAbsolute(r);};
    const walk=async(uri:vscode.Uri,depth:number)=>{
      if(depth>30||out.length>128){warnings.push('引用层级/文件数量超出安全上限');return;}
      let actual:string;try{actual=await fs.realpath(uri.fsPath);}catch{warnings.push('引用文件不存在');return;}
      if(!inside(actual)){warnings.push('已忽略工作区外部引用');return;}
      const key=vscode.Uri.file(actual).toString();if(seen.has(key)){warnings.push('发现重复或循环引用');return;}seen.add(key);
      out.push({uri:key,label:path.relative(root,actual)});
      const buffer=vscode.workspace.textDocuments.find(d=>d.uri.toString()===key);
      let raw='';try{raw=buffer?.getText()??await fs.readFile(actual,'utf8');}catch{return;}
      // Accept only literal, line-level input/include commands, outside comments and unsafe environments.
      for(const b of parseSource(raw,key)){
        if(!b.source.trim().startsWith('\\input')&&!b.source.trim().startsWith('\\include'))continue;
        const m=/^\\(?:input|include)\s*\{([A-Za-z0-9_.\/-]+)\}\s*(?:%[^\r\n]*)?\s*$/.exec(b.source.trim());
        if(!m||path.isAbsolute(m[1]))continue;
        const target=path.resolve(path.dirname(actual),m[1].endsWith('.tex')?m[1]:m[1]+'.tex');
        if(inside(target))await walk(vscode.Uri.file(target),depth+1);
      }
    };
    await walk(doc.uri,0);this.projectFiles=out;
    const s=this.current();if(s&&warnings.length)s.notice='工程索引：'+[...new Set(warnings)].join('；');
    this.ensurePanel();this.sendSnapshot();
  }
  async clearTranslationCache(){await vscode.window.showInformationMessage('长期翻译记录已保护，不会整篇清空。要更新某处译文，请选中段落后右键重新翻译。');}
  async movePanelToWindow(){if(!this.panel){await this.notice('请先打开中文镜像。');return;}this.panel.reveal(undefined,false);await vscode.commands.executeCommand('workbench.action.moveEditorToNewWindow');}
  async flushPersistence(){await this.persist();await this.store.flush();}
  async reopenForTests(){
    const s=this.current();if(!s)return;
    await this.flushPersistence();for(const b of s.blocks)b.request?.abort();if(s.timer)clearTimeout(s.timer);this.files.delete(s.uri);await this.openDocument(s.doc,false);
  }
  dispose(){
    this.disposed=true;if(this.progressPoll)clearInterval(this.progressPoll);if(this.translationSnapshotTimer)clearTimeout(this.translationSnapshotTimer);this.translationQueue=[];if(this.providerRefreshTimer)clearTimeout(this.providerRefreshTimer);for(const s of this.files.values()){if(s.timer)clearTimeout(s.timer);for(const b of s.blocks)b.request?.abort();}
    for(const d of this.subscriptions)d.dispose();this.panel?.dispose();void this.store.flush().catch(()=>{});
  }
}
