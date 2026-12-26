'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const vm=require('node:vm');
const root=path.resolve(__dirname,'..');
const code=fs.readFileSync(path.join(root,'media','api-settings.js'),'utf8');

function html(base='file:///test'){
  const {stripTypeScriptTypes}=require('node:module');
  const source=fs.readFileSync(path.join(root,'src','settingsWebview.ts'),'utf8');
  const js=stripTypeScriptTypes(source).replace("import * as vscode from 'vscode';","const vscode=require('vscode');").replace("import { randomBytes } from 'node:crypto';","const {randomBytes}=require('node:crypto');").replace("export function getSettingsHtml","function getSettingsHtml")+'\nmodule.exports={getSettingsHtml};';
  const mod={exports:{}};
  vm.runInNewContext(js,{module:mod,exports:mod.exports,require:name=>name==='vscode'?{Uri:{joinPath:(base,...parts)=>[base,...parts].join('/')}}:require(name)});
  return mod.exports.getSettingsHtml({cspSource:"'self'",asWebviewUri:x=>({toString:()=>x})},base);
}

test('settings panel static form is non-modal, strict CSP and password masked',()=>{
  assert.doesNotThrow(()=>new vm.Script(code));
  assert.doesNotMatch(code,/\.(?:innerHTML|outerHTML)\s*=|insertAdjacentHTML\s*\(/);
  const page=html();
  assert.match(page,/default-src 'none'/);
  assert.match(page,/form-action 'none'/);
  assert.match(page,/id="api-key" name="apiKey" type="password"/);
  assert.match(page,/id="settings-form"/);
  for(const term of ["\u81ea\u52a8\u53d1\u9001\u8bf7\u6c42","\u624b\u52a8\u91cd\u8bd1\u3001\u4fee\u8ba2\u548c\u6da6\u8272","\u9002\u7528\u672f\u8bed\u4e0e\u5199\u4f5c\u89c4\u5219","\u4e0d\u505a\u533f\u540d\u5316","API Key \u4ec5\u7528\u4e8e\u8ba4\u8bc1","\u5904\u7406\u5730\u533a\u3001\u4fdd\u7559\u671f\u9650\u53ca\u8d39\u7528","\u56fa\u5b9a\u5408\u6210\u793a\u4f8b\u53e5","PRIVACY.md"])assert.ok(page.includes(term), 'consent notice is missing '+term);
  assert.match(page,/api-settings\.js/);
});

const {playwright:pw,executable,available}=require('./browser-test-runtime.cjs').browserRuntime();
const initial={type:'settingsSnapshot',mode:'openai',baseUrl:'https://original.test/v1',model:'test-model',timeoutMs:60000,hasKey:true};
const dummy='dummy-secret-local-test-012345';
async function boot(page,state={}){
  const raw=html().replace(/<meta http-equiv="Content-Security-Policy"[^>]*>/,'').replace(/<script\b[^>]*>[\s\S]*?<\/script>/g,'').replace(/<link rel="stylesheet"[^>]*>/,'');
  await page.setContent(raw);
  await page.evaluate(st=>{
    window.sent=[];window.webviewState=st;
    window.acquireVsCodeApi=()=>({postMessage:m=>window.sent.push(m),getState:()=>window.webviewState,setState:s=>window.webviewState=s});
  },state);
  await page.addScriptTag({content:code});
}
async function send(page,msg){await page.evaluate(m=>window.dispatchEvent(new MessageEvent('message',{data:m})),msg);}
async function messages(page,type){return page.evaluate(t=>window.sent.filter(m=>m.type===t),type);}

test('browser: fixed settings survive window blur and test; save clears secret and persists no password',{skip:!available?'Playwright and Chromium/Edge required':false,timeout:30000},async()=>{
  const browser=await pw.chromium.launch({executablePath:executable,headless:true,args:['--no-sandbox']});
  try{
    const page=await browser.newPage();
    page.setDefaultTimeout(3500);
    await boot(page);
    assert.equal((await messages(page,'ready')).length,1);
    await send(page,initial);
    assert.equal(await page.locator('#api-key').inputValue(),'');
    assert.match(await page.locator('#key-indicator').textContent(),/安全保存/);
    await page.locator('#base-url').fill('http://127.0.0.1:7777/v1');
    assert.equal(await page.locator('#endpoint-warning').isVisible(),true);
    await page.locator('#model').fill('mock-fixture');
    await page.locator('#timeout').fill('12000');
    await page.locator('#api-key').fill(dummy);
    await page.locator('#toggle-key').click();
    assert.equal(await page.locator('#api-key').getAttribute('type'),'text');
    // Simulate an actual window leaving focus. Native blur only remasks the key.
    const second=await browser.newPage();
    await second.bringToFront();
    await page.evaluate(()=>window.dispatchEvent(new Event('blur')));
    await page.bringToFront();
    await second.close();
    assert.equal(await page.locator('#api-key').getAttribute('type'),'password');
    assert.equal(await page.locator('#api-key').inputValue(),dummy);
    assert.equal(await page.locator('#base-url').inputValue(),'http://127.0.0.1:7777/v1');
    assert.equal(await page.locator('#model').inputValue(),'mock-fixture');
    const stored=await page.evaluate(()=>window.webviewState);
    assert.doesNotMatch(JSON.stringify(stored),new RegExp(dummy));
    assert.equal(stored.draft.consent,false);
    await page.locator('#test-settings').click();
    assert.equal((await messages(page,'testSettings')).length,0);
    assert.match(await page.locator('#status').textContent(),/确认/);
    await page.locator('#consent').check();
    await page.locator('#test-settings').click();
    const request=(await messages(page,'testSettings'))[0];
    assert.deepEqual(request,{type:'testSettings',mode:'openai',baseUrl:'http://127.0.0.1:7777/v1',model:'mock-fixture',apiKey:dummy,timeoutMs:12000,translationConcurrency:30,consent:true});
    await send(page,{type:'settingsResult',operation:'test',ok:true,message:'Connection successful'});
    assert.equal(await page.locator('#api-key').inputValue(),dummy,'test does not discard unsaved key');
    await page.locator('#save-settings').click();
    assert.equal((await messages(page,'saveSettings'))[0].apiKey,dummy);
    await send(page,{type:'settingsResult',operation:'save',ok:true,message:'Saved: '+dummy,
      snapshot:{mode:'openai',baseUrl:request.baseUrl,model:request.model,timeoutMs:12000,hasKey:true}});
    assert.equal(await page.locator('#api-key').inputValue(),'');
    assert.equal(await page.locator('#api-key').getAttribute('type'),'password');
    assert.doesNotMatch(await page.locator('#status').textContent(),new RegExp(dummy));
    assert.doesNotMatch(JSON.stringify(await page.evaluate(()=>window.webviewState)),new RegExp(dummy));
    assert.equal(await page.locator('#endpoint-warning').isVisible(),false);
    // The reloaded page can recover non-sensitive unsaved input but never reveals stored key.
    const restoredPage=await browser.newPage();
    await boot(restoredPage,stored);
    await send(restoredPage,initial);
    assert.equal(await restoredPage.locator('#base-url').inputValue(),'http://127.0.0.1:7777/v1');
    assert.equal(await restoredPage.locator('#model').inputValue(),'mock-fixture');
    assert.equal(await restoredPage.locator('#api-key').inputValue(),'');
    assert.equal(await restoredPage.locator('#endpoint-warning').isVisible(),true);
    await restoredPage.close();
  } finally{await browser.close();}
});

test('browser: invalid endpoint is rejected and mock omits typed key',{skip:!available?'Playwright and Chromium/Edge required':false,timeout:30000},async()=>{
  const browser=await pw.chromium.launch({executablePath:executable,headless:true,args:['--no-sandbox']});
  try{
    const page=await browser.newPage();page.setDefaultTimeout(3500);
    await boot(page);await send(page,initial);
    await page.locator('#base-url').fill('https://user:password@example.org/v1');
    await page.locator('#consent').check();
    await page.locator('#api-key').fill(dummy);
    await page.locator('#save-settings').click();
    assert.equal((await messages(page,'saveSettings')).length,0);
    assert.match(await page.locator('#status').textContent(),/有效/);
    assert.doesNotMatch(JSON.stringify(await page.evaluate(()=>window.webviewState)),/password@example.org/);
    await page.locator('input[name="mode"][value="mock"]').check();
    await page.locator('#save-settings').click();
    assert.equal((await messages(page,'saveSettings'))[0].apiKey,'');
    await send(page,{type:'settingsResult',operation:'save',ok:true,message:'Mock enabled',snapshot:{mode:'mock',baseUrl:initial.baseUrl,model:initial.model,timeoutMs:60000,hasKey:true}});
    assert.equal(await page.locator('#api-key').inputValue(),'');
    assert.equal(await page.locator('#test-settings').isDisabled(),true);
  } finally{await browser.close();}
});

test('browser: missing remote key diagnosed; saved consent bound to endpoint, local no-key still valid',{skip:!available?'Playwright and Chromium/Edge required':false,timeout:30000},async()=>{
  const browser=await pw.chromium.launch({executablePath:executable,headless:true,args:['--no-sandbox']});
  try{
    const page=await browser.newPage();page.setDefaultTimeout(3500);
    await boot(page);
    await send(page,{...initial,hasKey:false,consent:false});
    assert.equal(await page.locator('#missing-key-warning').isVisible(),true);
    assert.match(await page.locator('#status').textContent(),/API Key 尚未保存/);
    await page.locator('#test-settings').click();
    assert.match(await page.locator('#status').textContent(),/缺少 API Key/);
    await page.locator('#save-settings').click();
    assert.equal((await messages(page,'saveSettings')).length,0);
    assert.equal((await messages(page,'testSettings')).length,0);
    await page.locator('#api-key').fill(dummy);
    assert.equal(await page.locator('#missing-key-warning').isVisible(),false);
    await page.locator('#consent').check();
    await page.locator('#save-settings').click();
    assert.equal((await messages(page,'saveSettings')).length,1);
    await send(page,{type:'settingsResult',operation:'save',ok:true,message:'已保存配置，尚未测试连接。',snapshot:{...initial,consent:true}});
    assert.match(await page.locator('#status').textContent(),/尚未测试/);
    assert.equal(await page.locator('#api-key').inputValue(),'');
    assert.equal(await page.locator('#consent').isChecked(),true);
    await page.locator('#test-settings').click();
    assert.equal((await messages(page,'testSettings'))[0].apiKey,'');
    await send(page,{type:'settingsResult',operation:'test',ok:false,message:'[接口诊断 HTTP] HTTP 401：请检查 API Key。'});
    assert.match(await page.locator('#status').textContent(),/HTTP 401/);
    await page.locator('#base-url').fill('https://new.example.test/v1');
    assert.equal(await page.locator('#consent').isChecked(),false);
    assert.equal(await page.locator('#missing-key-warning').isVisible(),true);
    await page.locator('#consent').check();
    const restored=await page.evaluate(()=>window.webviewState);
    const reopened=await browser.newPage();await boot(reopened,restored);
    await send(reopened,{...initial,consent:true});
    assert.equal(await reopened.locator('#consent').isChecked(),false,'unsaved changed endpoint must re-confirm after reload');
    await reopened.close();
    await page.locator('#base-url').fill('http://127.0.0.1:11434/v1');
    assert.equal(await page.locator('#missing-key-warning').isVisible(),false);
    await page.locator('#consent').check();
    await page.locator('#test-settings').click();
    const last=(await messages(page,'testSettings')).at(-1);
    assert.equal(last.baseUrl,'http://127.0.0.1:11434/v1');
    assert.equal(last.apiKey,'');
  }finally{await browser.close();}
});
test('browser: translation concurrency validates 1–100, persists nonsecret draft, and saves independently in Mock and remote mode',{skip:!available?'Playwright and Chromium/Edge required':false,timeout:30000},async()=>{
 const browser=await pw.chromium.launch({executablePath:executable,headless:true,args:['--no-sandbox']});
 try{
  const page=await browser.newPage();await boot(page);
  const mock={...initial,mode:'mock',translationConcurrency:30,consent:false};
  await send(page,mock);
  const input=page.locator('#translation-concurrency');
  assert.equal(await input.inputValue(),'30');
  assert.equal(await input.isEnabled(),true);
  for(const value of ['0','101','1.5','']){
   await input.fill(value);await page.locator('#save-settings').click();
   assert.equal((await messages(page,'saveSettings')).length,0);
   assert.match(await page.locator('#status').textContent(),/1 至 100/);
  }
  await input.fill('58');
  const local=await page.evaluate(()=>window.webviewState);
  assert.equal(local.draft.translationConcurrency,58);
  assert.doesNotMatch(JSON.stringify(local),/apiKey/);
  const reloaded=await browser.newPage();await boot(reloaded,local);await send(reloaded,mock);
  assert.equal(await reloaded.locator('#translation-concurrency').inputValue(),'58');
  await reloaded.locator('#save-settings').click();
  const sent=(await messages(reloaded,'saveSettings'))[0];
  assert.equal(sent.translationConcurrency,58);assert.equal(sent.mode,'mock');assert.equal(sent.apiKey,'');
  await send(reloaded,{type:'settingsResult',operation:'save',ok:true,concurrencyOnly:true,message:'已保存并发',snapshot:{...mock,translationConcurrency:58}});
  assert.equal(await reloaded.locator('#translation-concurrency').inputValue(),'58');
  assert.equal((await reloaded.evaluate(()=>window.webviewState)).draft,null);
  // A Mock-mode concurrency-only save must not erase unsaved API text entered
  // before switching back to Mock, and the password remains out of persisted state.
  await reloaded.locator('input[name="mode"][value="openai"]').check();
  await reloaded.locator('#base-url').fill('https://future.test/v1');
  await reloaded.locator('#model').fill('future-model');
  await reloaded.locator('#api-key').fill(dummy);
  await reloaded.locator('input[name="mode"][value="mock"]').check();
  await reloaded.locator('#translation-concurrency').fill('59');
  await reloaded.locator('#save-settings').click();
  assert.equal((await messages(reloaded,'saveSettings')).at(-1).apiKey,'');
  await send(reloaded,{type:'settingsResult',operation:'save',ok:true,concurrencyOnly:true,message:'已保存并发',snapshot:{...mock,translationConcurrency:59}});
  assert.equal(await reloaded.locator('#base-url').inputValue(),'https://future.test/v1');
  assert.equal(await reloaded.locator('#api-key').inputValue(),dummy);
  assert.doesNotMatch(JSON.stringify(await reloaded.evaluate(()=>window.webviewState)),new RegExp(dummy));
  const remote=await browser.newPage();await boot(remote);await send(remote,{...initial,translationConcurrency:58,hasKey:false,consent:false});
  assert.equal(await remote.locator('#missing-key-warning').isVisible(),true);
  await remote.locator('#translation-concurrency').fill('100');
  assert.equal(await remote.locator('#save-settings').textContent(),'保存并发设置');
  await remote.locator('#save-settings').click();
  const remoteSave=(await messages(remote,'saveSettings'))[0];
  assert.equal(remoteSave.translationConcurrency,100);assert.equal(remoteSave.mode,'openai');assert.equal(remoteSave.baseUrl,initial.baseUrl);assert.equal(remoteSave.apiKey,'');assert.equal(remoteSave.consent,false);
  await send(remote,{type:'settingsResult',operation:'save',ok:true,message:'已保存并发',snapshot:{...initial,translationConcurrency:100,hasKey:false,consent:false}});
  await remote.locator('#base-url').fill('https://changed.test/v1');
  await remote.locator('#translation-concurrency').fill('31');
  await remote.locator('#save-settings').click();
  assert.equal((await messages(remote,'saveSettings')).length,1,'changing endpoint still requires key and consent');
 }finally{await browser.close();}
});

test('settings host persists concurrency without touching provider mode, credentials or API; invalid values rejected',async()=>{
 const ts=require('typescript');
 const source=fs.readFileSync(path.join(root,'src','host','apiSettings.ts'),'utf8');
 const js=ts.transpileModule(source,{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}}).outputText;
 const config={providerMode:'openai',baseUrl:'https://example.invalid/v1',model:'model-fixture',timeoutMs:60000,translationConcurrency:30};
 const updates=[],stored=[],consentUpdates=[],output=[];let createdProviders=0;
 const panel={webview:{postMessage:async m=>{output.push(m);return true;},onDidReceiveMessage:()=>{}},onDidDispose:()=>{},dispose:()=>{}};
 const vs={workspace:{onDidChangeConfiguration:()=>({dispose(){}}),getConfiguration:()=>({get:(k,d)=>config[k]??d,update:async(k,v,target)=>{updates.push([k,v,target]);config[k]=v;}})},ConfigurationTarget:{Global:1},ViewColumn:{Active:1},Uri:{joinPath:(...x)=>x.join('/')},window:{createWebviewPanel:()=>panel}};
 class FakeProviderError extends Error{}
 const mockRequire=name=>{
  if(name==='vscode')return vs;
  if(name==='../core/provider')return {ProviderError:FakeProviderError,createProvider:()=>{createdProviders++;throw Error('should not be called on concurrency-only save');}};
  if(name==='./secrets')return {secretForEndpoint:()=> 'fixture-id'};
  if(name==='./endpointConsent')return {endpointConsentId:()=> 'fixture-id',EndpointConsent:class{async isAuthorized(){return false;}async authorize(...x){consentUpdates.push(['authorize',...x]);}async revoke(){consentUpdates.push(['revoke']);}}};
  if(name==='../settingsWebview')return {getSettingsHtml:()=>''};
  if(name==='./diagnostics')return {};
  if(name==='./usage'||name==='./translationLimiter')return {};
  throw Error(name);
 };
 const mod={exports:{}};vm.runInNewContext(js,{module:mod,exports:mod.exports,require:mockRequire,URL,AbortController,Date});
 const Host=mod.exports.ApiSettingsPanel;
 const h=new Host({extensionUri:'fixture',globalStorageUri:{fsPath:'synthetic-fixture'},secrets:{get:async()=>undefined,store:async(...x)=>stored.push(x)},globalState:{get:()=>undefined,update:async(...x)=>consentUpdates.push(x)}});
 h.open();
 const data={type:'saveSettings',mode:'openai',baseUrl:config.baseUrl,model:config.model,timeoutMs:60000,apiKey:'',consent:false,translationConcurrency:45};
 await h.receive(panel,{...data});
 assert.deepEqual(updates,[['translationConcurrency',45,1]]);
 assert.equal(output.at(-1).ok,true);
 assert.equal(output.at(-1).snapshot.translationConcurrency,45);
 assert.equal(output.at(-1).concurrencyOnly,true);
 assert.equal(createdProviders,0);assert.deepEqual(stored,[]);assert.deepEqual(consentUpdates,[]);
 for(const concurrency of [0,101,1.5,'30']){
  await h.receive(panel,{...data,translationConcurrency:concurrency});
  assert.equal(output.at(-1).ok,false);
 }
 assert.equal(updates.length,1);
 config.providerMode='mock';
 await h.receive(panel,{...data,mode:'mock',translationConcurrency:1});
 assert.deepEqual(updates.at(-1),['translationConcurrency',1,1]);
 assert.equal(output.at(-1).snapshot.mode,'mock');
 assert.deepEqual(consentUpdates,[]);
 assert.equal(createdProviders,0);
});
