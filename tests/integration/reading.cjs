const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const crypto=require('node:crypto');
const vscode=require('vscode');
const delay=ms=>new Promise(r=>setTimeout(r,ms));
async function until(fn,desc,timeout=15000){const end=Date.now()+timeout;let last;while(Date.now()<end){try{last=await fn();if(last)return last;}catch(e){last=e;}await delay(100);}throw Error('Timeout: '+desc+'; last '+String(last));}
class CDP{
 constructor(url){this.ws=new WebSocket(url);this.id=0;this.pending=new Map();}
 async open(){await new Promise((r,j)=>{this.ws.addEventListener('open',r,{once:true});this.ws.addEventListener('error',j,{once:true});});this.ws.addEventListener('message',e=>{try{const m=JSON.parse(e.data);if(!m.id)return;const p=this.pending.get(m.id);if(!p)return;this.pending.delete(m.id);clearTimeout(p.timeout);m.error?p.reject(Error(JSON.stringify(m.error))):p.resolve(m.result);}catch{}});}
 send(method,params={},sessionId){return new Promise((resolve,reject)=>{const id=++this.id;const timeout=setTimeout(()=>{this.pending.delete(id);reject(Error('CDP timeout '+method));},5000);this.pending.set(id,{resolve,reject,timeout});this.ws.send(JSON.stringify({id,method,params,...(sessionId?{sessionId}:{})}));});}
 async eval(sessionId,expression,contextId){const r=await this.send('Runtime.evaluate',{expression,returnByValue:true,awaitPromise:true,...(contextId?{contextId}:{})},sessionId);if(r.exceptionDetails)throw Error('Isolated Webview evaluation failed');return r.result?.value;}
 close(){this.ws.close();}
}
const prefix="(()=>{function seek(d){if(d.querySelector('#paper')&&d.querySelector('#show-diagnostics')&&d.querySelector('#blocks'))return d;for(const f of d.querySelectorAll('iframe')){try{if(f.contentDocument){const x=seek(f.contentDocument);if(x)return x;}}catch{}}return null;}const d=seek(document);if(!d)return null;const visible=e=>{if(!e||!e.getClientRects().length)return false;for(let n=e;n&&n.nodeType===1;n=n.parentElement){const cs=d.defaultView.getComputedStyle(n);if(n.hidden||cs.visibility==='hidden'||cs.display==='none'||Number(cs.opacity)===0)return false;}return true;};";
const wrap=code=>prefix+code+"})()";
async function mirrorFrame(c,sessions){return until(async()=>{
 const {targetInfos}=await c.send('Target.getTargets');
 for(const t of targetInfos.filter(x=>['page','iframe'].includes(x.type))){
  let session=sessions.get(t.targetId);
  try{
   if(!session){session=(await c.send('Target.attachToTarget',{targetId:t.targetId,flatten:true})).sessionId;sessions.set(t.targetId,session);}
   if(await c.eval(session,wrap('return true;')))return {session};
   let frames=[];try{const tree=await c.send('Page.getFrameTree',{},session);const walk=n=>{frames.push(n.frame.id);for(const f of n.childFrames||[])walk(f)};walk(tree.frameTree);}catch{}
   for(const frameId of frames){try{const {executionContextId}=await c.send('Page.createIsolatedWorld',{frameId,worldName:'bls-reading-test'},session);if(await c.eval(session,wrap('return true;'),executionContextId))return {session,contextId:executionContextId};}catch{}}
  }catch{sessions.delete(t.targetId);}
 }
},'actual isolated mirror Webview DOM',18000);}
async function run(){
 const report={passed:0,failures:0,skipped:0,tests:[],environment:{vscode:vscode.version,node:process.version,mode:'installed VSIX, real isolated VS Code Webview via loopback CDP',provider:'deterministic mock; no service'}};
 const project=process.env.BLS_TEST_PROJECT,workspace=process.env.BLS_TEST_WORKSPACE,reportFile=process.env.BLS_TEST_REPORT;
 const sessions=new Map();let cdp,controller,doc,requestCount=0;
 async function test(name,fn){try{await fn();report.passed++;report.tests.push({name,status:'PASS'});console.log('[PASS] '+name);}catch(e){report.failures++;report.tests.push({name,status:'FAIL',error:String(e.stack||e)});console.error('[FAIL] '+name+' '+String(e.stack||e));}}
 async function evaluate(code){const f=await mirrorFrame(cdp,sessions);return cdp.eval(f.session,wrap(code),f.contextId);}
 try{
  report.environment.vsixSha256=crypto.createHash('sha256').update(fs.readFileSync(process.env.BLS_TEST_VSIX)).digest('hex');
  await test('real installed 0.1.6 opens native reading Webview with mock synthetic six-mode math',async()=>{
   const pkg=JSON.parse(fs.readFileSync((process.env.BLS_TEST_MANIFEST||path.join(project,'package.json')),'utf8'));
   const ext=vscode.extensions.getExtension(pkg.publisher+'.'+pkg.name);assert.ok(ext);assert.notEqual(path.resolve(ext.extensionPath).toLowerCase(),path.resolve(project).toLowerCase());assert.equal(ext.packageJSON.version,pkg.version);report.environment.extensionVersion=ext.packageJSON.version;
   assert.ok(fs.existsSync(path.join(ext.extensionPath,'media/vendor/mathjax/tex-svg-nofont.js')),'self-contained MathJax runtime missing');assert.ok(fs.existsSync(path.join(ext.extensionPath,'media/vendor/mathjax-tex-font/svg.js')),'self-contained MathJax font resources missing');assert.ok(fs.existsSync(path.join(ext.extensionPath,'media/vendor/mathjax/input/tex/extensions/color.js')),'self-contained MathJax color extension missing');assert.ok(!fs.existsSync(path.join(ext.extensionPath,'legacy')),'Marketplace candidate contains Legacy tree');report.environment.selfContainedMathJax=true;const api=await ext.activate();controller=api.controller;assert.ok(controller);
   controller.setTestProvider({async translate(input){requestCount++;return 'Synthetic mirror '+input.text;},async revise(){throw Error('Reading test must not request revision');}});
   const file=path.join(workspace,'reading.tex');
   const latex=String.raw`\documentclass{article}
\usepackage{amsmath}
% synthetic structure must be hidden in default reading mode
\begin{document}
The expression \(M_1(q)=2qhds\) is evaluated for \(q=16{,}384\) and \(64\).

$$P=2q$$

\[R=\frac{1}{2}\]

\begin{equation}
T=3x
\end{equation}

\end{document}
`;
   fs.writeFileSync(file,latex,'utf8');doc=await vscode.workspace.openTextDocument(vscode.Uri.file(file));
   await vscode.window.showTextDocument(doc,{preview:false,preserveFocus:false});
   await vscode.commands.executeCommand('bilingualStudio.open',doc.uri);
   await until(()=>vscode.window.tabGroups.all.flatMap(g=>g.tabs).find(t=>t.input instanceof vscode.TabInputWebview&&String(t.input.viewType).includes('bilingualStudio')),'native mirror Webview tab');
   const port=+process.env.BLS_TEST_CDP_PORT;
   const version=await until(async()=>{const r=await fetch('http://127.0.0.1:'+port+'/json/version',{signal:AbortSignal.timeout(1000)});return r.json();},'local isolated DevTools');
   cdp=new CDP(version.webSocketDebuggerUrl);await cdp.open();await cdp.send('Target.setDiscoverTargets',{discover:true});
   const snap=await until(async()=>{const s=await controller.snapshot();return s.documentUri===doc.uri.toString()&&s.blocks.some(b=>b.status==='synced')&&s;},'actual mock translation');
   report.environment.sourceBlockCount=snap.blocks.length;report.environment.formulas=snap.blocks.flatMap(b=>b.formulas||[]).map(f=>({tex:f.tex,display:f.display,editable:f.editable}));
  });
  if(!cdp||!controller)throw Error('reading Webview infrastructure unavailable');
  await test('actual packaged MathJax emits visible SVG for all six delimiter/environment formulas, no raw fallback',async()=>{
   const math=await until(async()=>{const a=await evaluate("return Array.from(d.querySelectorAll('#blocks .math[data-math-rendered]')).filter(visible).map(e=>({render:e.dataset.mathRendered,svg:!!e.querySelector('mjx-container svg'),error:!!e.querySelector('[data-mjx-error]'),display:e.classList.contains('display-math'),title:e.title,copy:e.dataset.copyText||'',text:e.textContent||''}));");return a?.length>=6&&a.every(x=>x.render!=='pending')&&a;},'all six MathJax SVG containers',25000);
   assert.equal(math.length,6);for(const m of math){assert.equal(m.render,'true',m.title);assert.ok(m.svg&&!m.error,'missing or invalid SVG '+m.title);assert.ok(!/\\\(|\\\[|\$\$|\\begin\{equation\}/.test(m.text),'raw formula fallback visible');}
   assert.equal(math.filter(x=>x.display).length,3);
   for(const expected of ['M_1(q)=2qhds','q=16{,}384','64','P=2q','R=\\frac{1}{2}','T=3x'])assert.ok(math.some(x=>(x.title+' '+x.copy).includes(expected)),'missing rendered formula '+expected);
   report.environment.renderedFormulas=math.map(x=>({svg:x.svg,display:x.display,render:x.render}));
  });
  await test('default reading hides readonly diagnostic structures and source; explicit diagnostic toggle re-exposes',async()=>{
   const initial=await evaluate("const all=Array.from(d.querySelectorAll('#blocks .mirror-block'));return {diag:d.querySelector('#show-diagnostics').checked,source:d.querySelector('#show-source').checked,readonly:all.filter(e=>e.dataset.status==='readonly').length,readonlyVisible:all.filter(e=>e.dataset.status==='readonly'&&visible(e)&&!e.querySelector('.math')).length,toolsVisible:all.filter(e=>e.dataset.calm==='true'&&e.dataset.structure==='false'&&!e.classList.contains('selected')&&!e.matches(':hover,:focus-within')).map(e=>e.querySelector('.block-tools')).filter(visible).length,sourceVisible:Array.from(d.querySelectorAll('#blocks .source-text, #blocks .en-source, #blocks .source')).filter(visible).length,body:d.body.innerText};");
   assert.ok(!initial.diag&&!initial.source);assert.ok(initial.readonly>0);assert.equal(initial.readonlyVisible,0);assert.equal(initial.sourceVisible,0);
   assert.ok(!initial.body.includes('Preamble/document opener')&&!initial.body.includes('Document closer/postamble'),'default shows structural diagnostics');
   assert.equal(initial.toolsVisible,0,'reading tools visible without interaction');
   assert.ok(await evaluate("const e=d.querySelector('#show-diagnostics');e.click();return e.checked;"));
   const revealed=await until(async()=>await evaluate("return Array.from(d.querySelectorAll('#blocks .mirror-block[data-status=readonly]')).some(e=>visible(e)&&!e.querySelector('.math'));"),'diagnostic structure explicitly revealed');
   assert.ok(revealed);
   assert.ok(await evaluate("const e=d.querySelector('#show-diagnostics');e.click();return !e.checked;"));
  });
  await test('double-click actual inline rendered formula opens one anchored local formula editor in continuous paragraph, zero model calls',async()=>{
   const initial=requestCount;
   const clicked=await evaluate("const f=Array.from(d.querySelectorAll('#blocks .reading-inline-target[data-inline-target]')).find(e=>visible(e)&&Array.from(e.querySelectorAll('.math')).some(m=>(m.dataset.copyText||m.title||'').includes('M_1(q)=2qhds')));if(!f)return false;const svg=f.querySelector('svg');(svg||f).dispatchEvent(new d.defaultView.MouseEvent('dblclick',{bubbles:true,cancelable:true,detail:2}));return true;");
   assert.ok(clicked,'editable inline formula not found');
   const panel=await until(async()=>{const r=await evaluate("const b=Array.from(d.querySelectorAll('#blocks textarea')).filter(visible);return b.some(e=>e.value==='M_1(q)=2qhds')&&{formulaEditors:b.filter(e=>e.value==='M_1(q)=2qhds'&&e.classList.contains('inline-atom-input')).length,ordinaryEditors:b.filter(e=>e.classList.contains('zh-edit')||e.closest('.segment-editor')).length,richEditors:Array.from(d.querySelectorAll('#blocks .rich-editor[contenteditable=true]')).filter(visible).length};");return r;},'dedicated inline formula editor');
   assert.equal(panel.formulaEditors,1);assert.equal(panel.ordinaryEditors,0);assert.equal(panel.richEditors,1);
   assert.equal(requestCount,initial,'opening formula editor called model');
   assert.equal(doc.isDirty,false,'opening formula editor wrote source');
   assert.ok(doc.getText().includes(String.raw`\(M_1(q)=2qhds\)`));
  });
  report.environment.mockRequests=requestCount;
 }catch(e){report.failures++;report.tests.push({name:'reading infrastructure',status:'FAIL',error:String(e.stack||e)});}
 finally{cdp?.close();controller?.dispose();fs.writeFileSync(reportFile,JSON.stringify(report,null,2));}
 if(report.failures)throw Error(report.failures+' reading integration test(s) failed');
}
module.exports={run};
