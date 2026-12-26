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
 const report={passed:0,failures:0,skipped:0,tests:[],environment:{vscode:vscode.version,node:process.version,mode:'installed VSIX actual isolated Webview',provider:'deterministic mock; no external service'}};
 const project=process.env.BLS_TEST_PROJECT,workspace=process.env.BLS_TEST_WORKSPACE,reportFile=process.env.BLS_TEST_REPORT;
 const sessions=new Map();let cdp,controller,doc,original,releaseHold,hold=true;
 const calls=[];
 async function test(name,fn){try{await fn();report.passed++;report.tests.push({name,status:'PASS'});console.log('[PASS] '+name);}catch(e){report.failures++;report.tests.push({name,status:'FAIL',error:String(e.stack||e)});console.error('[FAIL] '+name+' '+String(e.stack||e));}}
 async function evalW(code){const f=await mirrorFrame(cdp,sessions);return cdp.eval(f.session,wrap(code),f.contextId);}
 async function snap(){return await controller.snapshot();}
 async function hidden(stage){
  const leaked=await evalW("const root=d.querySelector('#blocks');const a=[root.innerText];for(const e of root.querySelectorAll('*'))if(visible(e)){for(const k of ['title','aria-label','aria-description','alt'])a.push(e.getAttribute(k)||'');if('value' in e)a.push(String(e.value||''));}return Array.from(new Set(a.flatMap(s=>String(s).match(/COMMENT_SENTINEL_[A-Z_]+/g)||[])));");
  assert.deepEqual(leaked,[],stage+' exposed true TeX comments');report.environment.commentViews??=[];report.environment.commentViews.push(stage);
 }
 async function modelSafe(){assert.ok(calls.every(c=>!JSON.stringify(c.input).includes('COMMENT_SENTINEL_')),'true comments were sent to model');}
 function tokens(t){return Array.from(t.matchAll(/COMMENT_SENTINEL_[A-Z_]+/g),m=>m[0]);}
 async function exactComments(){assert.deepEqual(tokens(doc.getText()),tokens(original),'true comment bytes/markers changed');}
 const provider={
  async translate(input){calls.push({phase:'translate',input});if(hold)await new Promise(r=>{releaseHold=r;});return 'Rendered '+input.text;},
  async revise(input){calls.push({phase:'revise',input});const slot=input.slots.find(s=>s.text.includes('significantly '));assert.ok(slot,'safe prose revision slot absent');return{changes:[{slotId:slot.id,expectedOldText:'significantly ',replacement:''}],summary:'Remove modifier only',uncertain:false};},
  async createProse(input){calls.push({phase:'createProse',input});throw Error('unexpected createProse');}
 };
 const clickText=async(text,selector='#blocks button')=>evalW("const b=Array.from(d.querySelectorAll("+JSON.stringify(selector)+")).find(e=>visible(e)&&e.textContent.includes("+JSON.stringify(text)+")&&!e.disabled);if(!b)return false;b.click();return true;");
 async function waitProposal(kind){return until(async()=>{const s=await snap();return s.blocks.find(b=>b.proposal?.operationType===kind)?.proposal;},'local proposal '+kind);}
 async function editValue(selector,oldValue,newValue){return evalW("const e=Array.from(d.querySelectorAll("+JSON.stringify(selector)+")).find(e=>visible(e)&&e.value.includes("+JSON.stringify(oldValue)+"));if(!e)return false;e.value=e.value.replace("+JSON.stringify(oldValue)+","+JSON.stringify(newValue)+");e.dispatchEvent(new d.defaultView.Event('input',{bubbles:true}));return true;");}
 async function openFormula(tex){return evalW("const e=Array.from(d.querySelectorAll('#blocks .editable-formula')).find(e=>visible(e)&&(e.getAttribute('aria-label')||'').includes("+JSON.stringify(tex)+"));if(!e)return false;(e.querySelector('svg')||e).dispatchEvent(new d.defaultView.MouseEvent('dblclick',{bubbles:true,cancelable:true,detail:2}));return true;");}
 try{
  report.environment.vsixSha256=crypto.createHash('sha256').update(fs.readFileSync(process.env.BLS_TEST_VSIX)).digest('hex');
  const file=path.join(workspace,'comments.tex');
  original=fs.readFileSync(path.join(project,'tests','fixtures','comments','comments.tex'),'utf8').replace(/\r\n/g,'\n');
  fs.writeFileSync(file,original,'utf8');fs.cpSync(path.join(project,'tests','fixtures','visual','assets'),path.join(workspace,'assets'),{recursive:true});
  assert.ok(tokens(original).length>=10);
  await test('actual pending-translation fallback hides all true comments while retaining visible source prose',async()=>{
   const pkg=JSON.parse(fs.readFileSync((process.env.BLS_TEST_MANIFEST||path.join(project,'package.json')),'utf8'));const ext=vscode.extensions.getExtension(pkg.publisher+'.'+pkg.name);assert.ok(ext);assert.notEqual(path.resolve(ext.extensionPath).toLowerCase(),path.resolve(project).toLowerCase());assert.equal(ext.packageJSON.version,pkg.version);report.environment.extensionVersion=ext.packageJSON.version;
   const api=await ext.activate();controller=api.controller;assert.ok(controller);controller.setTestProvider(provider);
   doc=await vscode.workspace.openTextDocument(vscode.Uri.file(file));await vscode.window.showTextDocument(doc,{preview:false,preserveFocus:false});
   await vscode.commands.executeCommand('bilingualStudio.open',doc.uri);
   await until(()=>vscode.window.tabGroups.all.flatMap(g=>g.tabs).find(t=>t.input instanceof vscode.TabInputWebview&&String(t.input.viewType).includes('bilingualStudio')),'actual mirror tab');
   const port=+process.env.BLS_TEST_CDP_PORT;const version=await until(async()=>{const r=await fetch('http://127.0.0.1:'+port+'/json/version',{signal:AbortSignal.timeout(1000)});return r.json();},'isolated local DevTools');
   cdp=new CDP(version.webSocketDebuggerUrl);await cdp.open();await cdp.send('Target.setDiscoverTargets',{discover:true});await mirrorFrame(cdp,sessions);
   await until(async()=>calls.length>=1&&releaseHold&&await evalW("return Array.from(d.querySelectorAll('#blocks .fallback-source,#blocks .pending-source')).some(e=>visible(e)&&e.innerText.includes('The method significantly improves throughput.'));"),'pending source fallback');
   await hidden('pending-fallback');await modelSafe();assert.equal(doc.getText(),original);
  });
  if(!cdp||!controller)throw Error('comment Webview infrastructure unavailable');
  hold=false;releaseHold?.();
  await test('translated reading, visible source/diagnostics and math/captions omit true comments; percent literals persist',async()=>{
   await until(async()=>{const s=await snap(),b=s.blocks.filter(b=>b.editable);return b.length>0&&b.every(b=>b.status==='synced');},'all editable paragraphs translated',15000);
   await hidden('normal-reading');
   const blank=await evalW("return Array.from(d.querySelectorAll('#blocks .mirror-block')).filter(visible).filter(b=>!b.querySelector('.math,.paper-image,.paper-table,.visual-placeholder')&&!String(b.querySelector('.zh-text')?.innerText||'').trim()).length;");assert.equal(blank,0,'comment-only blank cards remain visible');
   const before=calls.length;assert.ok(before>=1);
   assert.ok(await evalW("const x=d.querySelector('#show-source'),y=d.querySelector('#show-diagnostics');if(!x.checked)x.click();if(!y.checked)y.click();return x.checked&&y.checked;"));
   await hidden('source-and-diagnostics');
   const visibleText=await evalW("return d.querySelector('#blocks').innerText;");
   assert.ok(/75\\?%/.test(visibleText),'escaped percent disappeared');
   assert.ok(visibleText.includes('literal%marker'),'inline verbatim percent disappeared');
   assert.ok(visibleText.includes('literal%verbatim marker'),'verbatim block literal percent disappeared');
   assert.ok(visibleText.includes('Original figure caption')&&visibleText.includes('Original table caption'),'raw captions omitted');
   assert.ok(await until(async()=>await evalW("return d.querySelectorAll('#blocks mjx-container svg').length>=2;"),'commented and ordinary formula graphics'));
   await hidden('formula-caption-cell');
   const protectedUI=await evalW("const b=Array.from(d.querySelectorAll('#blocks .editable-formula')).some(e=>(e.getAttribute('aria-label')||'').includes('a=1'));const c=Array.from(d.querySelectorAll('#blocks .paper-cell')).find(e=>e.innerText.includes('Commented cell'));return {commentFormulaEditable:b,commentCellPresent:!!c,commentCellEditable:c?.classList.contains('editable-cell')||false};");
   assert.equal(protectedUI.commentFormulaEditable,false,'formula containing true comment should remain readonly');
   assert.ok(protectedUI.commentCellPresent,'commented cell content lost');
   assert.equal(protectedUI.commentCellEditable,false,'cell containing true comment should remain readonly');
   assert.ok(await evalW("const x=d.querySelector('#show-source'),y=d.querySelector('#show-diagnostics');x.click();y.click();return !x.checked&&!y.checked;"));
   await modelSafe();assert.equal(calls.length,before);
   report.environment.initialModelCalls=before;
  });
  await test('continuous and raw Chinese editing modes hide comments; normal prose local revision preserves source comments',async()=>{
   const before=doc.getText();const n=calls.length;
   const opened=await evalW("const e=Array.from(d.querySelectorAll('#blocks .zh-text')).find(e=>visible(e)&&e.innerText.includes('The method significantly improves throughput.'));if(!e)return false;e.dispatchEvent(new d.defaultView.MouseEvent('dblclick',{bubbles:true,cancelable:true,detail:2}));return true;");
   assert.ok(opened);await until(async()=>await evalW("return Array.from(d.querySelectorAll('#blocks .rich-editor[contenteditable=true]')).some(e=>visible(e)&&e.textContent.includes('significantly'));"),'editable prose segment');
   await hidden('segmented-edit');
   const rawToggleVisible=await evalW("const b=Array.from(d.querySelectorAll('#blocks button')).find(e=>e.textContent.includes('\u67e5\u770b\u9501\u5b9a\u6807\u8bb0')&&visible(e));return !!b;");
   assert.equal(rawToggleVisible,false,'raw marker view is intentionally unavailable for comment-bearing block');
   await hidden('raw-locked-marker-protected');
   assert.ok(await evalW("const rich=Array.from(d.querySelectorAll('#blocks .rich-editor[contenteditable=true]')).find(e=>visible(e)&&e.textContent.includes('significantly'));if(!rich)return false;const nodes=Array.from(rich.childNodes).filter(n=>n.nodeType===3);const t=nodes.find(n=>n.data.includes('significantly '));if(!t)return false;t.data=t.data.replace('significantly ','');rich.dispatchEvent(new d.defaultView.InputEvent('input',{bubbles:true}));return true;"));
   assert.ok(await until(async()=>await clickText('\u7ed3\u675f\u7f16\u8f91')||await clickText('\u751f\u6210\u82f1\u6587\u5efa\u8bae'),'ordinary proposal action'));
   const p=await waitProposal('revise');assert.ok(p.englishBefore.includes('significantly')&&!p.englishAfter.includes('significantly'));
   await hidden('ordinary-revision-proposal');await modelSafe();
   assert.equal(calls.length,n+1,'ordinary prose revise should use one mock request');
   assert.equal(doc.getText(),before,'revision applied without confirmation');
   assert.ok(await clickText('\u786e\u8ba4\u5199\u56de\u82f1\u6587'));
   await until(()=>doc.getText()===before.replace('significantly ',''),'exact prose source patch');
   await exactComments();await hidden('prose-after-confirm');
  });
  await test('ordinary formula next to true comments edits locally; all preview/confirm views comment-free',async()=>{
   const n=calls.length,before=doc.getText();
   assert.ok(await openFormula('z=2'),'ordinary formula is not editable');
   await until(async()=>await evalW("return Array.from(d.querySelectorAll('#blocks .formula-panel textarea')).some(e=>visible(e)&&e.value.includes('z=2'));"),'local formula editor');
   await hidden('formula-editor');
   assert.ok(await editValue('#blocks .formula-panel textarea','z=2','z=3'));
   assert.ok(await clickText('\u751f\u6210\u516c\u5f0f\u4fee\u6539\u5efa\u8bae'));
   await waitProposal('formula');await hidden('formula-proposal');assert.equal(doc.getText(),before);
   assert.ok(await clickText('\u786e\u8ba4\u4fee\u6539\u516c\u5f0f'));
   await until(()=>doc.getText()===before.replace('z=2','z=3'),'exact local formula patch');
   await exactComments();await hidden('formula-after-confirm');assert.equal(calls.length,n);
  });
  await test('ordinary table cell next to commented cell edits locally; all cell editor/preview views comment-free',async()=>{
   const n=calls.length,before=doc.getText();
   const opened=await evalW("const e=Array.from(d.querySelectorAll('#blocks .paper-cell.editable-cell')).find(e=>visible(e)&&e.innerText.trim()==='45.6');if(!e)return false;e.dispatchEvent(new d.defaultView.MouseEvent('dblclick',{bubbles:true,cancelable:true,detail:2}));return true;");
   assert.ok(opened);await until(async()=>await evalW("return Array.from(d.querySelectorAll('#blocks .table-editor')).some(e=>visible(e)&&e.value==='45.6');"),'table cell editor');
   await hidden('table-cell-editor');
   assert.ok(await editValue('#blocks .table-editor','45.6','46.7'));
   assert.ok(await clickText('\u751f\u6210\u8868\u683c\u4fee\u6539\u5efa\u8bae'));
   await waitProposal('table');await hidden('table-cell-proposal');assert.equal(doc.getText(),before);
   assert.ok(await clickText('\u786e\u8ba4\u4fee\u6539\u8868\u683c\u6570\u636e'));
   await until(()=>doc.getText()===before.replace('45.6','46.7'),'exact local table patch');
   await exactComments();await hidden('table-cell-after-confirm');assert.equal(calls.length,n);
  });
  await test('persistent cached translation survives new host, and visual-only doc with comments uses no requests',async()=>{
   assert.ok(await doc.save());await controller.flushPersistence();const before=calls.length;
   const C=controller.constructor,context=controller.context;controller.dispose();controller=new C(context);controller.setTestProvider(provider);await controller.init();
   await controller.openDocument(doc,true);
   await until(async()=>{const s=await snap();return s.blocks.filter(b=>b.editable).every(b=>b.status==='synced');},'persistent reopened translation');
   await delay(1100);assert.equal(calls.length,before,'cache failed to reuse reopened source');
   await hidden('reopened-memory');
   const pureFile=path.join(workspace,'visual-comment-only.tex');
   const pure=String.raw`\documentclass{article}
\usepackage{booktabs,graphicx}
\begin{document}
\begin{figure}
\includegraphics{assets/plot.png}
\caption{Raw picture % COMMENT_SENTINEL_PURE_VISUAL
caption.}
\end{figure}
\begin{tabular}{lc}
A & B \\
C & 8.2 \\ % COMMENT_SENTINEL_PURE_TABLE
\end{tabular}
\end{document}
`;
   fs.writeFileSync(pureFile,pure,'utf8');const vd=await vscode.workspace.openTextDocument(vscode.Uri.file(pureFile));await vscode.window.showTextDocument(vd,{preview:false,preserveFocus:false});await controller.openDocument(vd,true);
   await delay(1100);assert.equal(calls.length,before,'pure figure/table comment fixture dispatched model');
   await hidden('pure-visual');
   report.environment.reopenRequests=0;report.environment.pureVisualRequests=0;
  });
  await modelSafe();report.environment.modelCalls=calls.map(c=>({phase:c.phase,commentText:false}));
 }catch(e){report.failures++;report.tests.push({name:'comments infrastructure',status:'FAIL',error:String(e.stack||e)});}
 finally{hold=false;releaseHold?.();cdp?.close();controller?.dispose();fs.writeFileSync(reportFile,JSON.stringify(report,null,2));}
 if(report.failures)throw Error(report.failures+' comment integration test(s) failed');
}
module.exports={run};