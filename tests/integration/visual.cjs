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
 const report={passed:0,failures:0,skipped:0,tests:[],environment:{vscode:vscode.version,node:process.version,mode:'installed VSIX, actual isolated Electron VS Code Webview via loopback CDP',provider:'deterministic mock; no external service'}};
 const project=process.env.BLS_TEST_PROJECT,workspace=process.env.BLS_TEST_WORKSPACE,reportFile=process.env.BLS_TEST_REPORT;
 const sessions=new Map();let cdp,controller,doc,editor,ext,root,original;
 const requests=[];
 async function test(name,fn){try{await fn();report.passed++;report.tests.push({name,status:'PASS'});console.log('[PASS] '+name);}catch(e){report.failures++;report.tests.push({name,status:'FAIL',error:String(e.stack||e)});console.error('[FAIL] '+name+' '+String(e.stack||e));}}
 async function evaluate(code){const f=await mirrorFrame(cdp,sessions);return cdp.eval(f.session,wrap(code),f.contextId);}
 async function shot(name){
  const targets=(await cdp.send('Target.getTargets')).targetInfos;
  const page=targets.find(t=>t.type==='page'&&t.title.includes('Extension Development Host'))||targets.find(t=>t.type==='page'&&t.url?.includes('workbench.html'));
  if(!page)return;
  let session=sessions.get(page.targetId);if(!session){session=(await cdp.send('Target.attachToTarget',{targetId:page.targetId,flatten:true})).sessionId;sessions.set(page.targetId,session);}
  const png=await cdp.send('Page.captureScreenshot',{format:'png'},session);const f=path.join(path.dirname(reportFile),name+'.png');
  fs.writeFileSync(f,Buffer.from(png.data,'base64'));return f;
 }
 async function snapshot(){return await controller.snapshot();}
 async function open(file){doc=await vscode.workspace.openTextDocument(vscode.Uri.file(file));editor=await vscode.window.showTextDocument(doc,{preview:false,preserveFocus:false});await vscode.commands.executeCommand('bilingualStudio.open',doc.uri);await until(async()=>{const s=await snapshot();return s.documentUri===doc.uri.toString()&&s.blocks.length>0&&s;},'actual mirror document snapshot');}
 const file=path.join(workspace,'visual.tex');
 try{
  report.environment.vsixSha256=crypto.createHash('sha256').update(fs.readFileSync(process.env.BLS_TEST_VSIX)).digest('hex');
  const source=path.join(project,'tests','fixtures','visual');
  assert.ok(fs.existsSync(path.join(source,'visual.tex')));
  fs.cpSync(path.join(source,'assets'),path.join(workspace,'assets'),{recursive:true});
  fs.copyFileSync(path.join(source,'visual.tex'),file);
  fs.copyFileSync(path.join(source,'assets','plot.png'),path.join(path.dirname(workspace),'outside.png'));
  original=fs.readFileSync(file,'utf8').replace(/\r\n/g,'\n');fs.writeFileSync(file,original,'utf8');
  await test('installed visual-only LaTeX mirror opens with zero model calls',async()=>{
   const pkg=JSON.parse(fs.readFileSync((process.env.BLS_TEST_MANIFEST||path.join(project,'package.json')),'utf8'));ext=vscode.extensions.getExtension(pkg.publisher+'.'+pkg.name);assert.ok(ext);assert.notEqual(path.resolve(ext.extensionPath).toLowerCase(),path.resolve(project).toLowerCase());assert.equal(ext.packageJSON.version,pkg.version);report.environment.extensionVersion=ext.packageJSON.version;
   const api=await ext.activate();controller=api.controller;assert.ok(controller);
   controller.setTestProvider({async translate(input){requests.push({kind:'translate',text:input.text});return 'Synthetic prose '+input.text;},async revise(input){requests.push({kind:'revise'});throw Error('Visual local edits must not call model');},async createProse(input){requests.push({kind:'createProse'});throw Error('Visual local edits must not call model');}});
   await open(file);
   await until(()=>vscode.window.tabGroups.all.flatMap(g=>g.tabs).find(t=>t.input instanceof vscode.TabInputWebview&&String(t.input.viewType).includes('bilingualStudio')),'actual visual Webview panel');
   const port=+process.env.BLS_TEST_CDP_PORT;
   const version=await until(async()=>{const r=await fetch('http://127.0.0.1:'+port+'/json/version',{signal:AbortSignal.timeout(1000)});return r.json();},'isolated local DevTools');
   cdp=new CDP(version.webSocketDebuggerUrl);await cdp.open();await cdp.send('Target.setDiscoverTargets',{discover:true});await mirrorFrame(cdp,sessions);
   await delay(1100);assert.equal(requests.length,0,'figure/table-only document requested model');
   const s=await snapshot();report.environment.blocks=s.blocks.map(b=>({kind:b.kind,status:b.status,editable:b.editable,figure:!!b.figure,table:!!b.table,visual:!!b.visual}));
  });
  if(!cdp||!controller)throw Error('Visual Webview infrastructure unavailable');
  await test('actual local PNG JPEG SVG and second-page PDF raster are loaded; subfigures and raw captions preserved',async()=>{
   const loaded=await until(async()=>{const a=await evaluate("return Array.from(d.querySelectorAll('#blocks .paper-image')).filter(visible).map(i=>({w:i.naturalWidth,h:i.naturalHeight,src:i.getAttribute('src')||'',alt:i.alt,title:i.title,style:i.getAttribute('style')||'',parentStyle:i.closest('.paper-figure')?.getAttribute('style')||'',actualWidth:i.getBoundingClientRect().width,complete:i.complete}));");return a?.filter(i=>i.complete&&i.w>0&&i.h>0).length>=4&&a;},'four genuine visible image resources',25000);
   const good=loaded.filter(i=>i.complete&&i.w>0&&i.h>0);assert.equal(good.length,4);assert.ok(good.some(i=>i.style.includes('rotate(15deg)')),'image angle option lost');assert.ok(good.some(i=>i.parentStyle.includes('40%')&&i.actualWidth>0),'image width option lost');
   for(const i of good){assert.ok(!/example\.invalid|outside\.png/.test(i.src),'unsafe image rendered');assert.ok(i.w>=10&&i.h>=10,'image placeholder instead of actual pixels');}
   const text=await evaluate("return d.querySelector('#blocks').innerText;");
   for(const cap of ['Raw figure caption, never translate automatically.','Raw multi-panel caption.','Left source caption.','Right source caption.','Raw table caption, never translate automatically.'])assert.ok(text.includes(cap),'raw caption absent: '+cap);
   report.environment.images=good.map(i=>({naturalWidth:i.w,naturalHeight:i.h,alt:i.alt,title:i.title,style:i.style,parentStyle:i.parentStyle,actualWidth:i.actualWidth,sourceScheme:i.src.split(':')[0]}));
   const s=await snapshot();
   report.environment.figureDescriptors=s.blocks.flatMap(b=>b.figures||[]).map(f=>({alt:f.alt,caption:f.caption,width:f.width,height:f.height,angle:f.angle,page:f.page,reason:f.reason,srcScheme:String(f.src||'').split(':')[0]}));
   const pdfPixels=await evaluate("const a=Array.from(d.querySelectorAll('#blocks .paper-image')).filter(i=>i.complete&&i.naturalWidth>0);const i=a[3];if(!i)return null;try{const c=d.createElement('canvas');c.width=i.naturalWidth;c.height=i.naturalHeight;const x=c.getContext('2d');x.drawImage(i,0,0);const p=x.getImageData(0,0,c.width,c.height).data;let red=0,blue=0;for(let j=0;j<p.length;j+=4){if(p[j]>200&&p[j+1]<80&&p[j+2]<80)red++;if(p[j]<80&&p[j+1]<80&&p[j+2]>200)blue++;}return {red,blue};}catch{return {canvasBlocked:true}};");
   report.environment.pdfPagePixels=pdfPixels;
   await evaluate("const e=d.querySelector('#blocks .paper-image');e?.scrollIntoView({block:'start'});return !!e;");await delay(150);report.environment.figureScreenshot=await shot('visual-figures');
   if(pdfPixels&&!pdfPixels.canvasBlocked)assert.ok(pdfPixels.red>0&&pdfPixels.red>pdfPixels.blue,'PDF page=2 red artwork not actually rendered');
   assert.equal(requests.length,0);
  });
  await test('actual table DOM preserves row/column spans, rule classes, math and table variants',async()=>{
   const tbl=await until(async()=>{const a=await evaluate("return Array.from(d.querySelectorAll('#blocks .paper-table')).filter(visible).map(t=>({rows:t.rows.length,text:t.innerText,cols:Array.from(t.querySelectorAll('td,th')).map(c=>({colspan:c.colSpan,rowspan:c.rowSpan,text:c.innerText,classes:c.className})),rules:Array.from(t.querySelectorAll('[class]')).map(e=>e.className).filter(c=>typeof c==='string'&&/rule|line|border/.test(c)),math:Array.from(t.querySelectorAll('mjx-container svg')).length}));");return a?.length>=3&&a;},'visible tabular, tabularx and longtable',20000);
   assert.ok(tbl.some(t=>t.text.includes('Score')&&t.text.includes('12.5')&&t.text.includes('22.5')),'booktabs data lost');
   assert.ok(tbl.some(t=>t.text.includes('Plain cell')&&t.text.includes('45.6')),'tabularx data lost');
   assert.ok(tbl.some(t=>t.text.includes('Long item')&&t.text.includes('18.4')),'longtable data lost');
   assert.ok(tbl.some(t=>t.cols.some(c=>c.colspan===2)),'multicolumn lost');
   assert.ok(tbl.some(t=>t.cols.some(c=>c.rowspan===2)),'multirow lost');
   assert.ok(tbl.some(t=>t.rules.length>0),'horizontal rule styling lost');
   await until(async()=>await evaluate("return !!d.querySelector('#blocks table mjx-container svg');"),'table mathematical cell SVG',15000);
   report.environment.tables=tbl.map(t=>({rows:t.rows,colspans:t.cols.map(c=>c.colspan),rowspans:t.cols.map(c=>c.rowspan),rules:t.rules,math:t.math}));
   await evaluate("const e=d.querySelector('#blocks .paper-table');e?.scrollIntoView({block:'start'});return !!e;");await delay(150);report.environment.tableScreenshot=await shot('visual-tables');
   assert.equal(requests.length,0);
  });
  await test('unsupported drawing and missing/unsafe figures visibly fall back, no external resource loads',async()=>{
   const text=await evaluate("return d.querySelector('#blocks').innerText;");
   for(const cap of ['Unsupported complex drawing.','Missing asset.','Unsafe asset paths.'])assert.ok(text.includes(cap),'fallback lost source caption '+cap);
   const bad=await evaluate("return Array.from(d.querySelectorAll('#blocks .paper-image')).some(i=>/example\.invalid|outside\.png|not-found\.png/.test(i.getAttribute('src')||''));");
   assert.equal(bad,false,'unsafe/missing path became browser resource request');
   const fallback=await evaluate("return Array.from(d.querySelectorAll('#blocks .visual-placeholder')).filter(visible).map(x=>x.innerText);");assert.ok(fallback.length>=3,'missing safe visual fallback blocks');report.environment.fallbacks=fallback;
   assert.equal(requests.length,0);
  });
  await test('double click real table cell opens dedicated cell editor, no model request or source mutation',async()=>{
   const initial=requests.length;
   const clicked=await evaluate("const cell=Array.from(d.querySelectorAll('#blocks .paper-cell.editable-cell')).find(e=>e.textContent.trim()==='45.6');if(!cell||!visible(cell))return false;cell.dispatchEvent(new d.defaultView.MouseEvent('dblclick',{bubbles:true,cancelable:true,detail:2}));return true;");
   assert.ok(clicked,'numeric table cell absent');
   const controls=await until(async()=>await evaluate("const a=Array.from(d.querySelectorAll('#blocks input,#blocks textarea')).filter(visible);return a.some(e=>e.value==='45.6')&&{matches:a.filter(e=>e.value==='45.6').length,ordinary:a.filter(e=>e.classList.contains('zh-edit')||e.closest('.segment-editor')).length};"),'independent cell editor',12000);
   assert.equal(controls.matches,1);assert.equal(controls.ordinary,0);assert.equal(requests.length,initial);assert.equal(doc.getText(),original);assert.equal(doc.isDirty,false);
   const before=doc.getText();
   assert.ok(await evaluate("const e=Array.from(d.querySelectorAll('#blocks .table-panel .table-editor')).find(visible);if(!e)return false;e.value='46.7';e.dispatchEvent(new d.defaultView.Event('input',{bubbles:true}));return true;"));
   const submitted=await evaluate("const b=Array.from(d.querySelectorAll('#blocks .table-panel button')).find(e=>visible(e)&&e.textContent.includes('\u751f\u6210')&&!e.disabled);if(!b)return false;b.click();return true;");
   assert.ok(submitted,'table proposal button unavailable');
   const proposal=await until(async()=>{const b=(await snapshot()).blocks.find(b=>b.draftKind==='table'&&b.proposal);return b?.proposal;},'local table proposal');
   assert.ok(proposal.englishBefore.includes('45.6')&&proposal.englishAfter.includes('46.7'),'table proposal missing exact values');
   assert.equal(doc.getText(),before,'table edit changed source before confirmation');
   const confirmed=await evaluate("const b=Array.from(d.querySelectorAll('#blocks button')).find(e=>visible(e)&&e.textContent.includes('\u786e\u8ba4\u4fee\u6539\u8868\u683c\u6570\u636e')&&!e.disabled);if(!b)return false;b.click();return true;");
   assert.ok(confirmed,'table confirm button unavailable');
   const expected=before.replace('45.6','46.7');
   await until(()=>doc.getText()===expected,'one exact local table cell edit');
   await vscode.window.showTextDocument(doc,{preview:false,preserveFocus:false});
   await vscode.commands.executeCommand('undo');await until(()=>doc.getText()===before,'one exact local table Undo');
   await delay(1100);assert.equal(requests.length,initial,'table edit or Undo dispatched model call');
   assert.equal(doc.isDirty,false,'Undo did not restore clean source');
   report.environment.localCellEdit={before:'45.6',after:'46.7',exactPatch:true,undo:true,modelRequests:0};
  });
  await test('mixed document translates only newly added normal prose; captions and table content still never request provider',async()=>{
   const mixed=path.join(workspace,'visual-mixed.tex');const s=original.replace('\\begin{document}','\\begin{document}\n\nOne new ordinary synthetic scientific paragraph.\n');fs.writeFileSync(mixed,s,'utf8');
   await open(mixed);
   await until(async()=>{const s=await snapshot();return s.blocks.some(b=>b.source.includes('One new ordinary synthetic scientific paragraph.')&&b.status==='synced');},'actual mixed prose translation');
   await delay(1100);assert.equal(requests.length,1,'only mixed document prose should request model');
   assert.equal(requests[0].kind,'translate');assert.ok(requests[0].text.includes('One new ordinary synthetic scientific paragraph.'));
   assert.ok(!/raw figure|table caption|Plain cell|12\.5|45\.6/i.test(requests[0].text),'visual content leaked to model');
   report.environment.requests=requests;
  });
  try{
   const targets=(await cdp.send('Target.getTargets')).targetInfos;
   const page=targets.find(t=>t.type==='page'&&t.title.includes('Extension Development Host'));
   if(page){let session=sessions.get(page.targetId);if(!session)session=(await cdp.send('Target.attachToTarget',{targetId:page.targetId,flatten:true})).sessionId;const shot=await cdp.send('Page.captureScreenshot',{format:'png'},session);const f=path.join(path.dirname(reportFile),'visual-mirror.png');fs.writeFileSync(f,Buffer.from(shot.data,'base64'));report.environment.screenshot=f;}
  }catch{}
 }catch(e){report.failures++;report.tests.push({name:'visual infrastructure',status:'FAIL',error:String(e.stack||e)});}
 finally{cdp?.close();controller?.dispose();fs.writeFileSync(reportFile,JSON.stringify(report,null,2));}
 if(report.failures)throw Error(report.failures+' visual integration test(s) failed');
}
module.exports={run};