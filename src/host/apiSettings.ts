import * as vscode from 'vscode';
import { createProvider, ProviderConfig, ProviderError } from '../core/provider';
import { secretForEndpoint } from './secrets';
import { getSettingsHtml } from '../settingsWebview';
import { Diagnostics } from './diagnostics';
import { UsageStore } from './usage';
import { GlobalTranslationLimiter } from './translationLimiter';

type SettingsInput={mode:'mock'|'openai';baseUrl:string;model:string;apiKey:string;timeoutMs:number;translationConcurrency:number;consent:boolean};
type Operation='save'|'test';
const SECTION='bilingualStudio';
const DEFAULT_URL='https://api.openai.com/v1';
const DEFAULT_CONCURRENCY=30;
function validConcurrency(value:unknown):value is number{return typeof value==='number'&&Number.isInteger(value)&&value>=1&&value<=100;}
function configuredConcurrency(config:vscode.WorkspaceConfiguration):number{const v=config.get<unknown>('translationConcurrency',DEFAULT_CONCURRENCY);return validConcurrency(v)?v:DEFAULT_CONCURRENCY;}
const CONSENT_KEY='bilingualStudio.apiSettings.authorizedEndpoint';
class SettingsInputError extends Error {}
function endpointIdentity(value:string):string {try {const u=new URL(value.trim());return u.origin+u.pathname.replace(/\/+$/,'');}catch{return '';}}
function isLoopback(value:string):boolean {try{return ['localhost','127.0.0.1','[::1]'].includes(new URL(value).hostname);}catch{return false;}}
/** Fixed editor tab: no QuickInput, no modal, no secret in Webview state/config. */
export class ApiSettingsPanel implements vscode.Disposable {
  private panel?:vscode.WebviewPanel;
  private busy=false;
  private testing?:AbortController;
  private readonly offlineWatcher:vscode.Disposable;
  constructor(private readonly context:vscode.ExtensionContext,private readonly diagnostics?:Diagnostics){this.offlineWatcher=vscode.workspace.onDidChangeConfiguration(e=>{if(e.affectsConfiguration(SECTION+'.offlineMode')&&vscode.workspace.getConfiguration(SECTION).get<boolean>('offlineMode',false))this.testing?.abort();});}
  open(){
    if(this.panel){this.panel.reveal(undefined,false);return;}
    const panel=vscode.window.createWebviewPanel('bilingualStudio.apiSettings','双语 LaTeX Studio · API 设置',vscode.ViewColumn.Active,{
      enableScripts:true,retainContextWhenHidden:true,localResourceRoots:[vscode.Uri.joinPath(this.context.extensionUri,'media')]
    });
    this.panel=panel;
    panel.webview.html=getSettingsHtml(panel.webview,this.context.extensionUri);
    panel.webview.onDidReceiveMessage(m=>{void this.receive(panel,m);});
    panel.onDidDispose(()=>{if(this.panel===panel){this.testing?.abort();this.testing=undefined;this.panel=undefined;}});
  }
  private async snapshot(){
    const config=vscode.workspace.getConfiguration(SECTION);
    const baseUrl=config.get<string>('baseUrl',DEFAULT_URL);
    const hasKey=Boolean(await this.context.secrets.get(secretForEndpoint(baseUrl)));
    const mode=config.get<'mock'|'openai'>('providerMode','mock');
    const savedConsent=this.context.globalState.get<string>(CONSENT_KEY);
    const endpoint=endpointIdentity(baseUrl);
    // Older releases saved an explicit enable operation but no consent record. Only
    // restore a migrated authorization when the enabled endpoint has its own saved
    // secret (or is loopback). A missing remote key still requires user action.
    const consent=mode==='openai'&&!!endpoint&&(savedConsent===endpoint||(savedConsent===undefined&&(hasKey||isLoopback(baseUrl))));
    return {type:'settingsSnapshot',mode,baseUrl,model:config.get<string>('model',''),timeoutMs:config.get<number>('timeoutMs',60000),translationConcurrency:configuredConcurrency(config),hasKey,consent};
  }
  private parsed(message:Record<string,unknown>):SettingsInput{
    if(message.mode!=='mock'&&message.mode!=='openai')throw new SettingsInputError('请选择有效接口模式。');
    if(typeof message.baseUrl!=='string'||message.baseUrl.length>2048||
      typeof message.model!=='string'||message.model.length>256||
      typeof message.apiKey!=='string'||message.apiKey.length>4096||
      typeof message.timeoutMs!=='number'||!Number.isInteger(message.timeoutMs)||message.timeoutMs<1000||message.timeoutMs>300000){
      throw new SettingsInputError('请检查接口地址、模型、密钥和超时设置。');
    }
    if(/[\r\n\u0000]/.test(message.apiKey))throw new SettingsInputError('API Key 必须是单行文本。');
    const concurrency=message.translationConcurrency===undefined?configuredConcurrency(vscode.workspace.getConfiguration(SECTION)):message.translationConcurrency;
    if(!validConcurrency(concurrency))throw new SettingsInputError('并发数必须是 1 至 100 的整数。');
    const baseUrl=message.baseUrl.trim().replace(/\/+$/,'');
    const model=message.model.trim();
    // The provider independently verifies HTTPS/local-only, credential-free URLs and key requirements.
    return {mode:message.mode,baseUrl,model,apiKey:message.apiKey.trim(),timeoutMs:message.timeoutMs,translationConcurrency:concurrency,consent:message.consent===true};
  }
  private async settingsConfig(input:SettingsInput):Promise<ProviderConfig>{
    const current=vscode.workspace.getConfiguration(SECTION);
    const saved=input.mode==='openai'?(await this.context.secrets.get(secretForEndpoint(input.baseUrl)))??'':'';
    return {mode:input.mode,baseUrl:input.baseUrl,model:input.model,apiKey:input.apiKey||saved,timeoutMs:input.timeoutMs,
      glossary:current.get<Record<string,string>>('glossary',{}),styleRules:current.get<string[]>('styleRules',[])};
  }
  private async write(input:SettingsInput,cfg:ProviderConfig){
    const config=vscode.workspace.getConfiguration(SECTION);
    if(input.mode==='mock'){
      await config.update('translationConcurrency',input.translationConcurrency,vscode.ConfigurationTarget.Global);
      if(config.get('providerMode','mock')!=='mock')await config.update('providerMode','mock',vscode.ConfigurationTarget.Global);
      await this.context.globalState.update(CONSENT_KEY,undefined);
      return;
    }
    // Save must be an explicit authorization to use the exact displayed endpoint for manuscript text.
    if(!input.consent)throw new SettingsInputError('请先勾选接口数据发送说明，再保存并启用。');
    // Validate *all* values before writing any configuration. Store the key by endpoint.
    createProvider(cfg);
    const secretId=secretForEndpoint(input.baseUrl);
    if(input.apiKey)await this.context.secrets.store(secretId,input.apiKey);
    // Confirm persistence as a Boolean only; never return or log SecretStorage contents.
    if(!isLoopback(input.baseUrl)&&!Boolean(await this.context.secrets.get(secretId)))throw new SettingsInputError('API Key 未能保存至安全存储，未启用新的远程配置。请重新粘贴并保存。');
    // Disable remote requests while the endpoint and model are changing.
    if(config.get('providerMode','mock')!=='mock')await config.update('providerMode','mock',vscode.ConfigurationTarget.Global);
    await config.update('baseUrl',input.baseUrl,vscode.ConfigurationTarget.Global);
    await config.update('model',input.model,vscode.ConfigurationTarget.Global);
    await config.update('timeoutMs',input.timeoutMs,vscode.ConfigurationTarget.Global);
    await config.update('translationConcurrency',input.translationConcurrency,vscode.ConfigurationTarget.Global);
    await this.context.globalState.update(CONSENT_KEY,endpointIdentity(input.baseUrl));
    await config.update('providerMode','openai',vscode.ConfigurationTarget.Global);
  }
  private async receive(panel:vscode.WebviewPanel,m:unknown){
    if(this.panel!==panel||!m||typeof m!=='object'||Array.isArray(m))return;
    const msg=m as Record<string,unknown>;
    if(msg.type==='ready'){
      try{await panel.webview.postMessage(await this.snapshot());}
      catch{await panel.webview.postMessage({type:'settingsResult',operation:'save',ok:false,message:'无法读取现有配置，请重试。'});}
      return;
    }
    if(msg.type==='close'){panel.dispose();return;}
    if(msg.type!=='saveSettings'&&msg.type!=='testSettings')return;
    const op:Operation=msg.type==='saveSettings'?'save':'test';
    if(this.busy){await panel.webview.postMessage({type:'settingsResult',operation:op,ok:false,message:'当前操作尚未完成，请稍候。'});return;}
    this.busy=true;
    const started=Date.now(),phase=op==='test'?'api-test':'settings-save';
    let secretToRedact='';
    try{
      const input=this.parsed(msg);
      // A concurrency-only save is independent of API credentials/configuration.
      // Revalidate this on the host using the current authoritative preferences;
      // the Webview is never trusted to claim that remote configuration is unchanged.
      if(op==='save'){
        const current=await this.snapshot();
        const unchangedMode=input.mode===current.mode;
        const unchangedRemote=!input.apiKey&&input.baseUrl===current.baseUrl.trim().replace(/\/+$/,'')&&input.model===current.model.trim()&&input.timeoutMs===current.timeoutMs&&input.consent===current.consent;
        if(unchangedMode&&input.translationConcurrency!==current.translationConcurrency&&(input.mode==='mock'||unchangedRemote)){
          msg.apiKey='';
          await vscode.workspace.getConfiguration(SECTION).update('translationConcurrency',input.translationConcurrency,vscode.ConfigurationTarget.Global);
          this.diagnostics?.record(phase,Date.now()-started);
          await panel.webview.postMessage({type:'settingsResult',operation:'save',ok:true,concurrencyOnly:true,message:'已保存并发上限：'+input.translationConcurrency+' 路。当前接口配置未更改，已在途请求继续完成。',snapshot:await this.snapshot()});
          return;
        }
      }
      if(input.mode==='openai'&&!input.consent)throw new SettingsInputError('请先确认允许请求发送至该接口。');
      secretToRedact=input.apiKey;
      // Never retain the original message or include the key in a response.
      msg.apiKey='';
      const cfg=await this.settingsConfig(input);
      secretToRedact=cfg.apiKey;
      if(input.mode==='openai')createProvider(cfg);
      if(op==='save'){
        await this.write(input,cfg);
        this.diagnostics?.record(phase,Date.now()-started);
        await panel.webview.postMessage({type:'settingsResult',operation:'save',ok:true,
          message:input.mode==='mock'?'已保存：本地模拟模式，不使用真实 API。':'已保存并启用配置，尚未测试连接或验证认证。请点击「测试连接」检查 API。',
          snapshot:await this.snapshot()});
      }else{
        if(input.mode==='mock'){this.diagnostics?.record(phase,Date.now()-started);await panel.webview.postMessage({type:'settingsResult',operation:'test',ok:true,message:'Mock 本地模拟无需联网；请选择实际模型接口测试真实 API。'});return;}
        if(vscode.workspace.getConfiguration(SECTION).get<boolean>('offlineMode',false))throw new SettingsInputError('离线模式已启用。请先切换在线再测试实际接口。');
        const request=new AbortController();this.testing=request;
        try{
          // The user explicitly clicked Test. Only this nonsensitive synthetic sentence is sent.
          const usage=new UsageStore(this.context.globalStorageUri.fsPath);const p=createProvider({...cfg,glossary:{},styleRules:[]},fetch,e=>usage.record(e));
          const limit=configuredConcurrency(vscode.workspace.getConfiguration(SECTION)),limiter=new GlobalTranslationLimiter(this.context.globalStorageUri.fsPath);
          const permit=await limiter.acquire(limit,request.signal);
          try{if(request.signal.aborted||vscode.workspace.getConfiguration(SECTION).get<boolean>('offlineMode',false))throw new SettingsInputError('测试已取消，未发起请求。');await p.translate({text:'This is a test.',blockId:'api-settings-connection-test'},request.signal);try{await limiter.reportSuccess(limit);}catch{}}
          catch(e){if(e instanceof ProviderError&&!request.signal.aborted&&(e.status===429||['NETWORK','TIMEOUT'].includes(e.code)||e.code==='HTTP'&&(e.status??0)>=500))await limiter.backoff(limit,e.retryAfterMs,e.status===429?'rate':'network');throw e;}
          finally{let released=false;for(let i=0;i<3&&!released;i++)try{await permit.release();released=true;}catch{}if(!released)throw new SettingsInputError('并发许可释放失败，请重新加载 VS Code。');}
          if(request.signal.aborted)this.diagnostics?.cancel(phase,Date.now()-started);else this.diagnostics?.record(phase,Date.now()-started);
          if(!request.signal.aborted&&this.panel===panel)await panel.webview.postMessage({type:'settingsResult',operation:'test',ok:true,message:'API 连接成功，模型返回了合法翻译。测试仅发送固定示例句，未保存配置或发送论文。'});
        }finally{if(this.testing===request)this.testing=undefined;}
      }
    }catch(e){
      this.diagnostics?.record(phase,Date.now()-started,e);
      const message=e instanceof ProviderError?('[接口诊断 '+e.code+'] '+e.message):e instanceof SettingsInputError?('配置错误：'+e.message):'操作失败，请检查配置。';
      // Provider errors are already redacted. Additional generic guard protects credential-bearing errors.
      const redacted=message.length>500||(secretToRedact&&message.includes(secretToRedact))||/Bearer\s+\S+|sk-[A-Za-z0-9_-]+/i.test(message)?'操作失败，请检查接口账号、模型和网络。':message;
      if(this.panel===panel)await panel.webview.postMessage({type:'settingsResult',operation:op,ok:false,message:redacted});
    }finally{this.busy=false;}
  }
  dispose(){this.offlineWatcher.dispose();this.testing?.abort();this.panel?.dispose();}
}
