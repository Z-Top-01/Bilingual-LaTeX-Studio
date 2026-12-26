(function(){
  'use strict';
  const vscode=acquireVsCodeApi();
  const $=id=>document.getElementById(id);
  const form=$('settings-form'), apiSection=$('api-section'), base=$('base-url'),model=$('model'),key=$('api-key'),timeout=$('timeout'),consent=$('consent'),concurrency=$('translation-concurrency');
  const save=$('save-settings'),test=$('test-settings'),toggle=$('toggle-key'),status=$('status');
  const modeInputs=Array.from(document.querySelectorAll('input[name=mode]'));
  let baseline=null,busy=null,dirty=false,ready=false,consentEndpoint="";
  let restored=null;
  const saved=vscode.getState();
  if(saved && saved.draft && typeof saved.draft==='object') restored=saved.draft;

  function selectedMode(){return modeInputs.find(x=>x.checked)?.value==='openai'?'openai':'mock';}
  function parsedEndpoint(value){
    try {
      const u=new URL(String(value||'').trim());
      if(!['http:','https:'].includes(u.protocol)||!u.hostname||u.username||u.password||u.search||u.hash) return null;
      return u;
    } catch{return null;}
  }
  function endpointIdentity(value){
    const u=parsedEndpoint(value);
    if(!u)return '';
    return u.origin+u.pathname.replace(/\/+$/,'');
  }
  function isLoopback(value){const u=parsedEndpoint(value);return !!u&&['localhost','127.0.0.1','[::1]'].includes(u.hostname);}
  function hasStoredKey(){return !!baseline?.hasKey&&endpointIdentity(base.value)!==''&&endpointIdentity(base.value)===endpointIdentity(baseline.baseUrl);}
  function missingRemoteKey(){return selectedMode()==='openai'&&!!parsedEndpoint(base.value)&&!isLoopback(base.value)&&!key.value.trim()&&!hasStoredKey();}
  function endpointChanged(){
    return !!baseline?.hasKey && endpointIdentity(base.value)!==endpointIdentity(baseline.baseUrl);
  }
  function readDraft(){
    return {mode:selectedMode(),baseUrl:base.value,model:model.value,timeoutMs:Number(timeout.value),translationConcurrency:concurrency.value===''?NaN:Number(concurrency.value),consent:consent.checked&&consentEndpoint===endpointIdentity(base.value)};
  }
  function safeDraft(){
    const d=readDraft();
    // Never save the password value, even if a user accidentally pasted it into another field.
    const secret=key.value;
    if(!parsedEndpoint(d.baseUrl)||(secret&&d.baseUrl.includes(secret)))d.baseUrl='';
    if(secret&&d.model.includes(secret))d.model='';
    if(secret&&String(d.translationConcurrency).includes(secret))d.translationConcurrency=baseline?.translationConcurrency??30;
    if(secret&&String(d.timeoutMs).includes(secret))d.timeoutMs=baseline?.timeoutMs??60000;
    return d;
  }
  function persist(){
    vscode.setState({draft:dirty?safeDraft():null});
  }
  function setStatus(text,level){
    let value=String(text||'');
    if(key.value)value=value.split(key.value).join('[已隐藏密钥]');
    if(key.value.trim())value=value.split(key.value.trim()).join('[已隐藏密钥]');
    status.textContent=value;
    status.dataset.level=level||'';
  }
  function maskKey(){
    key.type='password';toggle.textContent='显示';toggle.setAttribute('aria-pressed','false');
  }
  function showState(){
    const open=selectedMode()==='openai';
    apiSection.disabled=!open||!!busy;
    const moved=endpointChanged();
    $('key-indicator').textContent=baseline?.hasKey?(moved?'已保存于原接口':'已安全保存'):'尚未保存';
    $('key-indicator').classList.toggle('saved',!!baseline?.hasKey&&!moved);
    $('endpoint-warning').hidden=!moved;
    $('missing-key-warning').hidden=!missingRemoteKey();
    if(open&&isLoopback(base.value)&&!hasStoredKey())$('key-indicator').textContent='本地接口可免密钥';
    save.disabled=!ready||!!busy;
    concurrency.disabled=!ready||!!busy;
    test.disabled=!ready||!!busy||!open;
    modeInputs.forEach(n=>n.disabled=!!busy||!ready);
    save.textContent=busy==='save'?'正在保存…':concurrencyOnly(readDraft())?'保存并发设置':'保存并启用';
    test.textContent=busy==='test'?'正在测试…':'测试连接';
  }
  function applyValues(s){
    if(s.mode==='openai'||s.mode==='mock')modeInputs.forEach(n=>n.checked=n.value===s.mode);
    if(typeof s.baseUrl==='string')base.value=s.baseUrl;
    if(typeof s.model==='string')model.value=s.model;
    if(Number.isFinite(s.timeoutMs))timeout.value=String(s.timeoutMs);
    if(Number.isInteger(s.translationConcurrency)&&s.translationConcurrency>=1&&s.translationConcurrency<=100)concurrency.value=String(s.translationConcurrency);
    consent.checked=s.consent===true;
    consentEndpoint=consent.checked?endpointIdentity(base.value):'';
  }
  function updateBaseline(snapshot,force=false){
    baseline={mode:snapshot.mode==='openai'?'openai':'mock',
      baseUrl:typeof snapshot.baseUrl==='string'?snapshot.baseUrl:'',
      model:typeof snapshot.model==='string'?snapshot.model:'',
      timeoutMs:Number.isFinite(snapshot.timeoutMs)?snapshot.timeoutMs:60000,
      translationConcurrency:Number.isInteger(snapshot.translationConcurrency)&&snapshot.translationConcurrency>=1&&snapshot.translationConcurrency<=100?snapshot.translationConcurrency:30,
      hasKey:snapshot.hasKey===true,consent:snapshot.consent===true};
    if(force || !dirty){
      if(restored && !force){
        const savedEndpoint=endpointIdentity(restored.baseUrl??baseline.baseUrl);
        // Restored non-secret fields are allowed, but consent is bound to the
        // Host's current saved, previously authorized endpoint.
        applyValues({...baseline,...restored,consent:baseline.consent&&savedEndpoint===endpointIdentity(baseline.baseUrl)});
        dirty=true;
        restored=null;
      } else {
        applyValues(baseline);
        restored=null;
        dirty=false;
      }
    }
    ready=true;
    showState();
    persist();
  }
  function edited(event){
    if(event?.target===base&&consentEndpoint!==endpointIdentity(base.value)){consent.checked=false;consentEndpoint='';}
    if(event?.target===consent)consentEndpoint=consent.checked?endpointIdentity(base.value):'';
    dirty=true;showState();persist();
  }
  for(const input of [...modeInputs,base,model,timeout,concurrency,consent]){
    input.addEventListener(input.type==='radio'||input.type==='checkbox'?'change':'input',edited);
  }
  // No password field is added to webview state or readback messages.
  key.addEventListener('input',()=>{dirty=true;showState();persist();});
  toggle.addEventListener('click',()=>{
    const show=key.type==='password';
    key.type=show?'text':'password';
    toggle.textContent=show?'隐藏':'显示';
    toggle.setAttribute('aria-pressed',String(show));
  });
  window.addEventListener('blur',maskKey);
  document.addEventListener('visibilitychange',()=>{if(document.hidden)maskKey();});
  function concurrencyOnly(d){
    if(!baseline||d.translationConcurrency===baseline.translationConcurrency||d.mode!==baseline.mode)return false;
    if(d.mode==='mock')return true;
    return !key.value.trim()&&d.baseUrl.trim().replace(/\/+$/,'')===baseline.baseUrl.trim().replace(/\/+$/,'')&&d.model.trim()===baseline.model.trim()&&d.timeoutMs===baseline.timeoutMs&&d.consent===baseline.consent;
  }
  function validation(d,operation){
    if(!Number.isInteger(d.translationConcurrency)||d.translationConcurrency<1||d.translationConcurrency>100)return '并发数必须是 1 至 100 的整数。';
    if(operation==='save'&&concurrencyOnly(d))return '';
    if(d.mode==='mock') return operation==='test'?'请先选择 API 服务。':'';
    if(!parsedEndpoint(d.baseUrl))return '请输入有效的 HTTP 或 HTTPS Base URL，不要包含账号、密码、查询参数或片段。';
    if(!d.model.trim())return '请输入模型名称。';
    if(missingRemoteKey())return '远程接口缺少 API Key，请重新粘贴对应密钥。URL 和模型名称保存不代表认证成功。';
    if(!Number.isInteger(d.timeoutMs)||d.timeoutMs<1000||d.timeoutMs>300000)return '超时必须是 1000 至 300000 毫秒的整数。';
    if(!d.consent)return '请先确认允许将请求发送至该接口。';
    return '';
  }
  function perform(operation){
    if(!ready||busy)return;
    const draft=readDraft();
    const failure=validation(draft,operation);
    if(failure){setStatus(failure,'error');return;}
    // Capture a single immutable request payload. Never read or echo a stored key.
    const payload={...draft,baseUrl:draft.baseUrl.trim(),model:draft.model.trim(),apiKey:draft.mode==='openai'?key.value:''};
    if(draft.mode==='mock'&&(!Number.isInteger(payload.timeoutMs)||payload.timeoutMs<1000||payload.timeoutMs>300000))payload.timeoutMs=baseline?.timeoutMs||60000;
    busy=operation;maskKey();showState();
    setStatus(operation==='save'?'正在保存设置…':'正在发送内置示例句，测试连接…','pending');
    vscode.postMessage({type:operation==='save'?'saveSettings':'testSettings',...payload});
  }
  form.addEventListener('submit',event=>{event.preventDefault();perform('save');});
  test.addEventListener('click',()=>perform('test'));
  $('close-settings').addEventListener('click',()=>{maskKey();vscode.postMessage({type:'close'});});
  window.addEventListener('message',event=>{
    const msg=event.data;
    if(!msg||typeof msg!=='object')return;
    if(msg.type==='settingsSnapshot'){
      updateBaseline(msg);
      if(!busy){
        if(missingRemoteKey()) setStatus('远程 API Key 尚未保存，请在密钥框粘贴对应 Key。','error');
        else if(selectedMode()==='openai')setStatus('当前 API 配置已保存；本次尚未测试连接。点击「测试连接」验证认证及模型。','');
        else setStatus('当前配置已加载：本地模拟模式。','');
      }
      return;
    }
    if(msg.type==='settingsResult'&&(msg.operation==='save'||msg.operation==='test')){
      if(busy&&msg.operation!==busy)return;
      // Redact before clearing the secret; late/failed tests cannot expose it.
      setStatus(msg.message||(msg.ok?'操作完成。':'操作失败。'),msg.ok?'success':'error');
      busy=null;
      if(msg.operation==='save'&&msg.ok&&msg.concurrencyOnly===true&&msg.snapshot){
        // Only the global concurrency preference was committed. Keep any
        // local unsaved API fields/password (e.g. mock mode draft) intact.
        dirty=true;restored=null;updateBaseline(msg.snapshot);
        concurrency.value=String(baseline.translationConcurrency);
        const current=readDraft();
        dirty=!!key.value||current.mode!==baseline.mode||current.baseUrl!==baseline.baseUrl||current.model!==baseline.model||current.timeoutMs!==baseline.timeoutMs||current.consent!==baseline.consent;
        maskKey();persist();
      } else if(msg.operation==='save'&&msg.ok){
        key.value='';maskKey();dirty=false;restored=null;
        if(msg.snapshot)updateBaseline(msg.snapshot,true);
        else {
          // Host will send an authoritative snapshot; never infer saved-key status from typed text.
          baseline={...baseline,...readDraft()};
          baseline.hasKey=false;
        }
        persist();
      } else if(msg.snapshot)updateBaseline(msg.snapshot);
      showState();
    }
  });
  showState();
  vscode.postMessage({type:'ready'});
})();
