const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const crypto=require('node:crypto');
const http=require('node:http');
const vscode=require('vscode');
const delay=ms=>new Promise(r=>setTimeout(r,ms));
async function until(fn,desc,timeout=10000){const end=Date.now()+timeout;let last;while(Date.now()<end){try{last=await fn();if(last)return last;}catch(e){last=e;}await delay(120);}throw Error('Timeout: '+desc+'; last '+String(last));}
class CDP {
  constructor(url){this.ws=new WebSocket(url);this.id=0;this.pending=new Map();}
  async open(){await new Promise((resolve,reject)=>{this.ws.addEventListener('open',resolve,{once:true});this.ws.addEventListener('error',reject,{once:true});});
    this.ws.addEventListener('message',e=>{try{const m=JSON.parse(e.data);if(!m.id)return;const p=this.pending.get(m.id);if(!p)return;this.pending.delete(m.id);clearTimeout(p.timeout);m.error?p.reject(Error(JSON.stringify(m.error))):p.resolve(m.result);}catch{}});
  }
  send(method,params={},sessionId){return new Promise((resolve,reject)=>{const id=++this.id;const timeout=setTimeout(()=>{this.pending.delete(id);reject(Error('CDP request timed out '+method));},5000);this.pending.set(id,{resolve,reject,timeout});this.ws.send(JSON.stringify({id,method,params,...(sessionId?{sessionId}:{})}));});}
  async eval(sessionId,expression,contextId){const r=await this.send('Runtime.evaluate',{expression,returnByValue:true,awaitPromise:true,...(contextId?{contextId}:{})},sessionId);if(r.exceptionDetails)throw Error('Isolated Webview evaluation failed');return r.result?.value;}
  close(){this.ws.close();}
}
const findDoc="(d=>{if(d.querySelector('#base-url')&&d.querySelector('#api-key'))return d;const scan=Array.from(d.querySelectorAll('iframe'));for(const f of scan){try{const x=f.contentDocument;if(x){const z=arguments.callee?.(x);if(z)return z;}}catch{}}return null;})";
// Named recursive function allows same-origin nested frames without leaking any document content.
const prefix="(()=>{function seek(d){if(d.querySelector('#base-url')&&d.querySelector('#api-key'))return d;for(const f of d.querySelectorAll('iframe')){try{if(f.contentDocument){const x=seek(f.contentDocument);if(x)return x;}}catch{}}return null;}const d=seek(document);if(!d)return null;";
const wrap=(code)=>prefix+code+"})()";
async function settingsFrame(c,sessionMap){
  return await until(async()=>{
    const {targetInfos}=await c.send('Target.getTargets');
    for(const t of targetInfos.filter(x=>['page','iframe'].includes(x.type))){
      let session=sessionMap.get(t.targetId);
      try{if(!session){session=(await c.send('Target.attachToTarget',{targetId:t.targetId,flatten:true})).sessionId;sessionMap.set(t.targetId,session);}
        if(await c.eval(session,wrap('return true;')))return {session};
        // Same renderer may contain child frames that are inaccessible from root JS. Create an isolated world in each.
        let frames=[];try{const tree=await c.send('Page.getFrameTree',{},session);const walk=n=>{frames.push(n.frame.id);for(const f of n.childFrames||[])walk(f)};walk(tree.frameTree);}catch{}
        for(const frameId of frames){try{
          const {executionContextId}=await c.send('Page.createIsolatedWorld',{frameId,worldName:'bls-settings-test'},session);
          if(await c.eval(session,wrap('return true;'),executionContextId))return{session,contextId:executionContextId};
        }catch{}}
      }catch{sessionMap.delete(t.targetId);}
    }
    return undefined;
  },'actual Settings Webview DOM',15000);
}
async function run(){
  const report={passed:0,failures:0,skipped:0,tests:[],environment:{vscode:vscode.version,node:process.version,mode:'installed VSIX, isolated profile, real API Settings Webview via loopback CDP',provider:'loopback synthetic mock; no real service'}};
  const workspace=process.env.BLS_TEST_WORKSPACE,project=process.env.BLS_TEST_PROJECT,reportFile=process.env.BLS_TEST_REPORT;
  let server,cdp,api,controller,doc,editor,settingsTab;
  const sessionMap=new Map(),requests=[];
  const dummy='bls-fake-key-'+crypto.randomUUID(),model='bls-settings-mock-model';
  let endpointA,endpointB;
  async function test(name,fn){try{await fn();report.passed++;report.tests.push({name,status:'PASS'});console.log('[PASS] '+name);}catch(e){report.failures++;const safe=String(e.stack||e).replaceAll(dummy,'<redacted-dummy>');report.tests.push({name,status:'FAIL',error:safe});console.error('[FAIL] '+name+' '+safe);}}
  async function evalSettings(code){const ctx=await settingsFrame(cdp,sessionMap);return cdp.eval(ctx.session,wrap(code),ctx.contextId);}
  async function fill(sel,value){assert.ok(await evalSettings("const e=d.querySelector("+JSON.stringify(sel)+");if(!e)return false;e.value="+JSON.stringify(value)+";e.dispatchEvent(new d.defaultView.Event('input',{bubbles:true}));e.dispatchEvent(new d.defaultView.Event('change',{bubbles:true}));return true;"),'missing input '+sel);}
  async function click(sel){assert.ok(await evalSettings("const e=d.querySelector("+JSON.stringify(sel)+");if(!e||e.disabled)return false;e.click();return true;"),'missing or disabled button '+sel);}
  const secretId=base=>{const u=new URL(base);return 'bilingualStudio.apiKey.'+crypto.createHash('sha256').update(u.origin+u.pathname.replace(/\/+$/,'')).digest('hex')};
  async function requestCount(n){return until(()=>requests.length>=n&&requests[n-1],'loopback sample request '+n,12000);}
  async function consent(){if(!await evalSettings("return d.querySelector('#consent').checked;"))await click('#consent');}
  async function testSuccess(){return until(async()=>await evalSettings("return d.querySelector('#status').dataset.level==='success'&&!d.querySelector('#test-settings').disabled;"),'API connection test completion',12000);}
  function assertSample(request,endpoint,auth){
    assert.equal(request.path,new URL(endpoint).pathname+'/chat/completions');
    assert.equal(request.auth,auth,'endpoint Authorization did not match scoped dummy expectation');
    const user=request.body.messages.find(m=>m.role==='user');
    assert.equal(JSON.parse(user.content).text,'This is a test.','settings must use only fixed sample sentence');
    assert.equal(request.body.model,model);
    assert.ok(!JSON.stringify(request.body).includes('synthetic paper for integration testing'),'manuscript leaked to connection test');
  }
  try{
    report.environment.vsixSha256=crypto.createHash('sha256').update(fs.readFileSync(process.env.BLS_TEST_VSIX)).digest('hex');
    server=http.createServer((req,res)=>{let chunks=[];req.on('data',c=>chunks.push(c));req.on('end',()=>{
      try{const body=JSON.parse(Buffer.concat(chunks).toString('utf8'));
        requests.push({path:req.url,auth:req.headers.authorization,body});
        res.writeHead(200,{'content-type':'application/json'});res.end(JSON.stringify({choices:[{message:{content:JSON.stringify({translation:'这是一个测试。'})},finish_reason:'stop'}]}));
      }catch{res.writeHead(400);res.end('{}');}
    });});
    await new Promise((r,j)=>{server.once('error',j);server.listen(0,'127.0.0.1',r)});
    const port=server.address().port;endpointA='http://127.0.0.1:'+port+'/a/v1';endpointB='http://127.0.0.1:'+port+'/b/v1';
    await test('installed Settings command opens a persistent editor Webview instead of QuickInput',async()=>{
      const pkg=JSON.parse(fs.readFileSync((process.env.BLS_TEST_MANIFEST||path.join(project,'package.json')),'utf8'));const ext=vscode.extensions.getExtension(pkg.publisher+'.'+pkg.name);assert.ok(ext);assert.notEqual(path.resolve(ext.extensionPath).toLowerCase(),path.resolve(project).toLowerCase());assert.equal(ext.packageJSON.version,pkg.version);report.environment.extensionVersion=ext.packageJSON.version;
      api=await ext.activate();controller=api.controller;assert.ok(controller?.context?.secrets,'isolated test controller not available');
      doc=await vscode.workspace.openTextDocument(vscode.Uri.file(path.join(workspace,'main.tex')));editor=await vscode.window.showTextDocument(doc,{preview:false,preserveFocus:false});
      await vscode.commands.executeCommand('bilingualStudio.configure');
      settingsTab=await until(()=>vscode.window.tabGroups.all.flatMap(g=>g.tabs).find(t=>t.input instanceof vscode.TabInputWebview&&t.label.includes('API 设置')),'actual settings editor tab');
      const cdpPort=Number(process.env.BLS_TEST_CDP_PORT);const version=await until(async()=>{const r=await fetch('http://127.0.0.1:'+cdpPort+'/json/version',{signal:AbortSignal.timeout(1000)});return await r.json()},'local isolated DevTools');
      cdp=new CDP(version.webSocketDebuggerUrl);await cdp.open();await cdp.send('Target.setDiscoverTargets',{discover:true});await settingsFrame(cdp,sessionMap);
      await until(async()=>await evalSettings("return !d.querySelector('input[name=mode][value=openai]').disabled&&!d.querySelector('#save-settings').disabled;"),'settings initial host snapshot');
      const inputs=await evalSettings("return {password:d.querySelector('#api-key').type,url:!!d.querySelector('#base-url'),model:!!d.querySelector('#model')};");
      assert.equal(inputs.password,'password');assert.ok(inputs.url&&inputs.model);
      assert.equal(vscode.workspace.getConfiguration('bilingualStudio').get('providerMode'),'mock');
    });
    if(!cdp||!controller)throw Error('Settings UI infrastructure unavailable');
    await test('actual typed unsaved URL/model/password survive focus switching away and reopening',async()=>{
      await click('input[name=mode][value=openai]');await fill('#base-url',endpointA);await fill('#model',model);await fill('#api-key',dummy);
      // Switch to ordinary editor in the same editor group, hiding Settings itself.
      const plainPath=path.join(workspace,'focus-switch.txt');fs.writeFileSync(plainPath,'Isolated focus target.');const plain=await vscode.workspace.openTextDocument(vscode.Uri.file(plainPath));
      const group=vscode.window.tabGroups.all.find(g=>g.tabs.includes(settingsTab));
      await vscode.window.showTextDocument(plain,{viewColumn:group?.viewColumn??vscode.ViewColumn.Active,preview:false,preserveFocus:false});
      assert.equal(vscode.window.activeTextEditor?.document.uri.toString(),plain.uri.toString());
      assert.ok(vscode.window.tabGroups.all.flatMap(g=>g.tabs).some(t=>t.label.includes('API 设置')),'Settings tab closed when focus changed');
      await vscode.commands.executeCommand('bilingualStudio.configure');await settingsFrame(cdp,sessionMap);
      const state=await evalSettings("return {url:d.querySelector('#base-url').value,model:d.querySelector('#model').value,keyMatches:d.querySelector('#api-key').value==="+JSON.stringify(dummy)+",masked:d.querySelector('#api-key').type==='password',keyInText:d.body.innerText.includes("+JSON.stringify(dummy)+")};");
      assert.equal(state.url,endpointA);assert.equal(state.model,model);assert.ok(state.keyMatches&&state.masked&&!state.keyInText,'unsaved password was lost or exposed');
    });
    await test('connection Test sends only sample text with typed endpoint key; does not enable or save',async()=>{
      const before=vscode.workspace.getConfiguration('bilingualStudio').get('providerMode');
      await consent();await click('#test-settings');const req=await requestCount(1);assertSample(req,endpointA,'Bearer '+dummy);
      await until(async()=>{const s=await evalSettings("return d.querySelector('#status').innerText;");return /成功|通过|已连接/.test(s)&&!s.includes(dummy)},'sample connection success state');
      assert.equal(vscode.workspace.getConfiguration('bilingualStudio').get('providerMode'),before);
      assert.equal(await controller.context.secrets.get(secretId(endpointA)),undefined,'Test must not save dummy key');
    });
    await test('Save & Enable persists endpoint/model/mode and uses SecretStorage for key only',async()=>{
      const checked=await evalSettings("return d.querySelector('#consent').checked;");if(!checked)await click('#consent');
      await click('#save-settings');
      await until(()=>vscode.workspace.getConfiguration('bilingualStudio').get('providerMode')==='openai','saved providerMode');
      const cfg=vscode.workspace.getConfiguration('bilingualStudio');assert.equal(cfg.get('baseUrl'),endpointA);assert.equal(cfg.get('model'),model);assert.ok(await controller.context.secrets.get(secretId(endpointA))===dummy,'matching endpoint secret missing');
      const safe=await until(async()=>await evalSettings("return d.querySelector('#status').dataset.level==='success'&&!d.body.innerText.includes("+JSON.stringify(dummy)+")&&d.querySelector('#api-key').type==='password'&&d.querySelector('#api-key').value==='';"),'save acknowledgement and password clearing');assert.ok(safe,'UI leaks dummy key as displayed text');
      const settingsFile=path.join(path.dirname(workspace),'user-data','User','settings.json');const serialized=fs.readFileSync(settingsFile,'utf8');assert.ok(!serialized.includes(dummy),'dummy secret appeared in settings.json');
      assert.ok(serialized.includes(model)&&serialized.includes(endpointA),'config persistence evidence missing');
    });
    if(report.environment.extensionVersion.startsWith('0.1.11')){
      await test('installed settings saves global concurrency 30 → 7 independently and restores it after reopening',async()=>{
        const cfg=vscode.workspace.getConfiguration('bilingualStudio');
        const beforeRequests=requests.length;
        assert.equal(cfg.get('translationConcurrency'),30);
        assert.equal(await evalSettings("return d.querySelector('#translation-concurrency').value;"),'30');
        const mode=cfg.get('providerMode'),endpoint=cfg.get('baseUrl'),beforeModel=cfg.get('model'),timeout=cfg.get('timeoutMs');
        assert.equal(mode,'openai');assert.equal(endpoint,endpointA);assert.equal(beforeModel,model);
        assert.equal(await controller.context.secrets.get(secretId(endpointA)),dummy);
        await fill('#translation-concurrency','7');
        assert.equal(await evalSettings("return d.querySelector('#save-settings').textContent;"),'保存并发设置');
        await click('#save-settings');
        await until(()=>vscode.workspace.getConfiguration('bilingualStudio').get('translationConcurrency')===7,'global concurrency preference saved');
        await until(async()=>await evalSettings("return d.querySelector('#status').dataset.level==='success'&&d.querySelector('#status').textContent.includes('并发上限')&&!d.querySelector('#save-settings').disabled;"),'independent concurrency save acknowledged');
        const saved=vscode.workspace.getConfiguration('bilingualStudio');
        assert.equal(saved.inspect('translationConcurrency').globalValue,7);
        assert.equal(saved.get('providerMode'),mode);assert.equal(saved.get('baseUrl'),endpoint);assert.equal(saved.get('model'),beforeModel);assert.equal(saved.get('timeoutMs'),timeout);
        assert.equal(await controller.context.secrets.get(secretId(endpointA)),dummy);
        assert.equal(requests.length,beforeRequests,'concurrency setting must not invoke API');
        const oldTab=vscode.window.tabGroups.all.flatMap(g=>g.tabs).find(t=>t.input instanceof vscode.TabInputWebview&&t.label.includes('API 设置'));
        assert.ok(oldTab);await vscode.window.tabGroups.close(oldTab);
        await vscode.commands.executeCommand('bilingualStudio.configure');
        await until(async()=>await evalSettings("return d.querySelector('#translation-concurrency').value==='7'&&!d.querySelector('#save-settings').disabled&&d.querySelector('#consent').checked&&d.querySelector('#key-indicator').classList.contains('saved')&&d.querySelector('#api-key').value==='';"),'reopened settings restore concurrency and secured key state');
        const restored=await evalSettings("return {endpoint:d.querySelector('#base-url').value,model:d.querySelector('#model').value,mode:d.querySelector('input[name=mode]:checked').value};");
        assert.deepEqual(restored,{endpoint:endpointA,model,mode:'openai'});
        assert.equal(requests.length,beforeRequests);
        assert.equal(await controller.context.secrets.get(secretId(endpointA)),dummy);
        report.environment.concurrencySettings={default:30,saved:7,globalValue:saved.inspect('translationConcurrency').globalValue,reopened:true,providerConfigUnchanged:true,keyUnchanged:true,additionalRequests:requests.length-beforeRequests};
      });
    }
    await test('saved key is bound to exact endpoint and never forwarded to a different base URL',async()=>{
      await fill('#base-url',endpointB);await fill('#api-key','');await consent();await click('#test-settings');
      const b=await requestCount(2);assertSample(b,endpointB,undefined);await testSuccess();
      assert.equal(await controller.context.secrets.get(secretId(endpointB)),undefined);
      assert.ok(await controller.context.secrets.get(secretId(endpointA))===dummy);
      await fill('#base-url',endpointA);await fill('#api-key','');await consent();await click('#test-settings');
      const a=await requestCount(3);assertSample(a,endpointA,'Bearer '+dummy);await testSuccess();
      assert.equal(vscode.workspace.getConfiguration('bilingualStudio').get('baseUrl'),endpointA,'Test must not overwrite saved config');
    });
    if(Number(report.environment.extensionVersion.split('.')[1])>=2||report.environment.extensionVersion.startsWith('0.1.4')){
      await test('saved key shown green and consent survives actual Settings tab recreation',async()=>{
        const cfg=vscode.workspace.getConfiguration('bilingualStudio');
        assert.equal(cfg.get('baseUrl'),endpointA);
        const oldTab=vscode.window.tabGroups.all.flatMap(g=>g.tabs).find(t=>t.input instanceof vscode.TabInputWebview&&t.label.includes('API'));
        assert.ok(oldTab);await vscode.window.tabGroups.close(oldTab);
        await vscode.commands.executeCommand('bilingualStudio.configure');
        await until(async()=>await evalSettings("return d.querySelector('#key-indicator').classList.contains('saved')&&d.querySelector('#consent').checked&&d.querySelector('#missing-key-warning').hidden&&d.querySelector('#api-key').value==='';"),'reopened protected key and consent');
        assert.equal(await controller.context.secrets.get(secretId(endpointA)),dummy);
      });
      await test('remote missing protected key warns and rejects Test/Save before outbound fetch',async()=>{
        const cfg=vscode.workspace.getConfiguration('bilingualStudio');
        const remote='https://example.invalid/compatible-mode/v1';
        await cfg.update('providerMode','mock',vscode.ConfigurationTarget.Global);
        await cfg.update('baseUrl',remote,vscode.ConfigurationTarget.Global);
        await cfg.update('model','qwen3.8-flash',vscode.ConfigurationTarget.Global);
        await cfg.update('providerMode','openai',vscode.ConfigurationTarget.Global);
        const oldTab=vscode.window.tabGroups.all.flatMap(g=>g.tabs).find(t=>t.input instanceof vscode.TabInputWebview&&t.label.includes('API'));
        assert.ok(oldTab);await vscode.window.tabGroups.close(oldTab);
        await vscode.commands.executeCommand('bilingualStudio.configure');
        await until(async()=>await evalSettings("return !d.querySelector('#missing-key-warning').hidden&&!d.querySelector('#key-indicator').classList.contains('saved')&&d.querySelector('#status').dataset.level==='error'&&d.querySelector('#api-key').value==='';"),'configured remote missing-key initial warning');
        assert.equal(await controller.context.secrets.get(secretId(remote)),undefined);
        const originalFetch=globalThis.fetch;let outbound=0;
        globalThis.fetch=(input,init)=>{if(String(input?.url||input).startsWith(remote)){outbound++;throw Error('Test network guard: remote request forbidden');}return originalFetch(input,init);};
        try{
          await consent();
          for(const btn of ['#test-settings','#save-settings']){
            await click(btn);
            await until(async()=>await evalSettings("return d.querySelector('#status').dataset.level==='error'&&d.querySelector('#status').innerText.includes('API Key')&&d.querySelector('#status').innerText.includes('URL')&&!d.querySelector('#save-settings').disabled;"),'local missing-key rejection');
          }
          assert.equal(outbound,0,'remote provider attempted outbound fetch');
          assert.equal(requests.length,3,'unexpected loopback provider traffic');
          assert.equal(await controller.context.secrets.get(secretId(remote)),undefined);
        }finally{globalThis.fetch=originalFetch;}
      });
      await test('Qwen3.8-Flash compatible-mode parameters and keyless local endpoint validated end to end',async()=>{
        const endpointQ='http://127.0.0.1:'+port+'/compatible-mode/v1';
        await fill('#base-url',endpointQ);await fill('#model','qwen3.8-flash');await fill('#api-key','');
        await until(async()=>await evalSettings("return d.querySelector('#missing-key-warning').hidden&&!d.querySelector('#key-indicator').classList.contains('saved');"),'local endpoint key optional');
        await consent();await click('#test-settings');const q=await requestCount(4);await testSuccess();
        assert.equal(q.path,'/compatible-mode/v1/chat/completions');assert.equal(q.auth,undefined);
        assert.equal(q.body.model,'qwen3.8-flash');assert.equal(q.body.enable_thinking,false);
        assert.deepEqual(q.body.response_format,{type:'json_object'});
        assert.equal(q.body.temperature,undefined);assert.equal(q.body.n,undefined);
        assert.equal(JSON.parse(q.body.messages.find(m=>m.role==='user').content).text,'This is a test.');
        assert.equal(requests.length,4,'unexpected retry');
        await consent();await click('#save-settings');
        await until(()=>vscode.workspace.getConfiguration('bilingualStudio').get('baseUrl')===endpointQ&&vscode.workspace.getConfiguration('bilingualStudio').get('providerMode')==='openai','save keyless local endpoint');
        await until(async()=>await evalSettings("return d.querySelector('#status').dataset.level==='success'&&d.querySelector('#missing-key-warning').hidden;"),'keyless local save successful');
        assert.equal(await controller.context.secrets.get(secretId(endpointQ)),undefined);
        assert.equal(await controller.context.secrets.get(secretId(endpointA)),dummy);
        await click('input[name=mode][value=mock]');await click('#save-settings');
        await until(()=>vscode.workspace.getConfiguration('bilingualStudio').get('providerMode')==='mock','enable offline mode without key');
        assert.equal(requests.length,4);
      });
    }
    await test('no plaintext dummy secret in isolated user settings, draft/storage files or logs',async()=>{
      const userData=path.join(path.dirname(workspace),'user-data');
      const roots=[path.join(userData,'User'),path.join(userData,'logs')];
      let count=0;const visit=p=>{for(const ent of fs.readdirSync(p,{withFileTypes:true})){
        const f=path.join(p,ent.name);if(ent.isDirectory())visit(f);else if(ent.isFile()){
          const st=fs.statSync(f);if(st.size>16*1024*1024)continue;const content=fs.readFileSync(f);count++;assert.ok(!content.includes(Buffer.from(dummy,'utf8')),'dummy secret appeared in isolated persisted file '+path.basename(f));
        }
      }};
      for(const r of roots)if(fs.existsSync(r))visit(r);
      report.environment.searchedIsolatedFiles=count;assert.ok(count>0);
      report.environment.loopbackRequests=requests.map(r=>({route:r.path,hasAuthorization:!!r.auth,sampleTextOnly:JSON.parse(r.body.messages.find(m=>m.role==='user').content).text==='This is a test.'}));
    });
    try{
      const targets=(await cdp.send('Target.getTargets')).targetInfos;
      const page=targets.find(t=>t.type==='page'&&t.title.includes('Extension Development Host'));
      if(page){let session=sessionMap.get(page.targetId);if(!session)session=(await cdp.send('Target.attachToTarget',{targetId:page.targetId,flatten:true})).sessionId;const s=await cdp.send('Page.captureScreenshot',{format:'png'},session);const f=path.join(path.dirname(reportFile),'api-settings-after.png');fs.writeFileSync(f,Buffer.from(s.data,'base64'));report.environment.screenshot=f;}
    }catch{}
  }catch(e){report.failures++;report.tests.push({name:'settings infrastructure',status:'FAIL',error:String(e.stack||e).replaceAll(dummy,'<redacted-dummy>')});}
  finally{cdp?.close();if(server)await new Promise(r=>server.close(r));fs.writeFileSync(reportFile,JSON.stringify(report,null,2));}
  if(report.failures)throw Error(report.failures+' settings integration test(s) failed');
}
module.exports={run};
