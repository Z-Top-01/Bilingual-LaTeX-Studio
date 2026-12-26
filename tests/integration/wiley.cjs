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
const cp=require('node:child_process');
// A wholly synthetic Wiley-like structural fixture; no personal data or external models.
async function run(){
 const project=process.env.BLS_TEST_PROJECT,workspace=process.env.BLS_TEST_WORKSPACE,reportFile=process.env.BLS_TEST_REPORT;
 const report={passed:0,failures:0,skipped:0,tests:[],environment:{vscode:vscode.version,mode:'installed test-only VSIX, actual isolated Webview and TeX Live, deterministic local mock'}};
 const sessions=new Map(),calls={translate:0,revise:0},requests=[];let cdp,controller,doc,original,originalHash;let revision=0;
 const hash=p=>crypto.createHash('sha256').update(fs.readFileSync(p)).digest('hex');
 const fixtureDir=path.join(workspace,'wiley-structure'),file=path.join(fixtureDir,'synthetic-wiley.tex');
 const needles=['A synthetic indent paragraph','First grouped contribution','Second grouped contribution','A synthetic proof paragraph'];
 const mock={async translate(input){calls.translate++;requests.push({phase:'translate',text:input.text});return '\u8bd1\u6587 '+input.text;},async revise(input){calls.revise++;requests.push({phase:'revise',input});const slot=input.slots.find(s=>s.text.includes('significantly '));assert.ok(slot,'expected exact prose slot missing');return {changes:[{slotId:slot.id,expectedOldText:'significantly ',replacement:''}],summary:'Synthetic exact deletion',uncertain:false};}};
 async function test(name,fn){try{await fn();report.passed++;report.tests.push({name,status:'PASS'});console.log('[PASS] '+name);}catch(e){report.failures++;report.tests.push({name,status:'FAIL',error:String(e.stack||e)});console.error('[FAIL] '+String(e.stack||e));}}
 async function snap(){return await controller.snapshot();}
 async function evalW(code){const f=await mirrorFrame(cdp,sessions);return cdp.eval(f.session,wrap(code),f.contextId);}
 const send=(type,fields={})=>controller.handleMessage({type,...fields});
 async function waitSynced(){return until(async()=>{const s=await snap(),editable=s.blocks.filter(b=>b.editable);return editable.length>=6&&needles.every(n=>editable.some(b=>b.source.includes(n)))&&editable.every(b=>b.status==='synced')&&s;},'every expected synthetic body paragraph synced',25000);}
 async function exactSource(){assert.equal(hash(file),originalHash);assert.equal(doc.getText(),original);assert.equal(doc.isDirty,false);}
 async function undo(){await vscode.window.showTextDocument(doc,{preview:false,preserveFocus:false});await vscode.commands.executeCommand('undo');await until(()=>doc.getText()===original,'one native Undo to byte-equivalent buffer');await doc.save();await controller.openDocument(doc,true);await waitSynced();await exactSource();}
 async function confirm(b){return send('confirm',{documentUri:(await snap()).documentUri,blockId:b.id,operationId:b.proposal.operationId});}
 try{
  report.environment.vsixSha256=hash(process.env.BLS_TEST_VSIX);
  fs.cpSync(path.join(project,'tests','fixtures','wiley'),fixtureDir,{recursive:true});
  originalHash=hash(file);const initialPng=hash(path.join(fixtureDir,'demo-plot.png'));
  await test('synthetic Wiley-like structure compiles twice with installed TeX Live (not the proprietary journal class)',async()=>{
   for(let i=0;i<2;i++){const r=cp.spawnSync('pdflatex',['-interaction=nonstopmode','-halt-on-error','-no-shell-escape','synthetic-wiley.tex'],{cwd:fixtureDir,encoding:'utf8',timeout:30000,windowsHide:true});if(r.error)throw r.error;assert.equal(r.status,0,'synthetic compile failed (pass '+(i+1)+'): '+String(r.stdout).slice(-900));}
   assert.ok(fs.statSync(path.join(fixtureDir,'synthetic-wiley.pdf')).size>1000);assert.equal(hash(file),originalHash);report.environment.compile={passes:2,sourceUnchanged:true};
  });
  const pkg=JSON.parse(fs.readFileSync(process.env.BLS_TEST_MANIFEST||path.join(project,'package.json'),'utf8')),ext=vscode.extensions.getExtension(pkg.publisher+'.'+pkg.name);assert.ok(ext);assert.notEqual(path.resolve(ext.extensionPath),path.resolve(project));assert.equal(ext.packageJSON.version,pkg.version);report.environment.extensionVersion=ext.packageJSON.version;controller=(await ext.activate()).controller;assert.ok(controller);controller.setTestProvider(mock);
  doc=await vscode.workspace.openTextDocument(vscode.Uri.file(file));original=doc.getText();await vscode.window.showTextDocument(doc,{preview:false,preserveFocus:false});await vscode.commands.executeCommand('bilingualStudio.open',doc.uri);
  const port=+process.env.BLS_TEST_CDP_PORT;const ver=await until(async()=>{const r=await fetch('http://127.0.0.1:'+port+'/json/version',{signal:AbortSignal.timeout(1000)});return r.json();},'local-only DevTools');cdp=new CDP(ver.webSocketDebuggerUrl);await cdp.open();await cdp.send('Target.setDiscoverTargets',{discover:true});
  await test('grouped structure, indent and proof become editable independent prose at exact source offsets; visual and metadata remain readonly',async()=>{
   const s=await waitSynced();await delay(400);
   for(const n of needles){const hits=s.blocks.filter(b=>b.source.includes(n)&&b.editable);assert.equal(hits.length,1,'expected exact editable block '+n);const b=hits[0];assert.ok(Number.isInteger(b.sourceStart)&&Number.isInteger(b.sourceEnd)&&b.sourceStart<b.sourceEnd);const source=original.slice(b.sourceStart,b.sourceEnd);assert.ok(source.includes(n),'source offset did not point to expected prose');assert.equal(requests.filter(x=>x.phase==='translate'&&x.text.includes(n)).length,1);}
   const indent=s.blocks.find(b=>b.editable&&b.source.includes(needles[0]));assert.match(original.slice(indent.sourceStart,indent.sourceEnd),/\\indent\b/);assert.ok(indent.atoms.some(a=>a.kind==='structure'&&a.text.includes('\\indent')),'indent protection missing');
   assert.equal(s.blocks.filter(b=>b.kind==='figure').length,2);assert.equal(s.blocks.filter(b=>b.kind==='table').length,1);assert.ok(s.blocks.filter(b=>['figure','table'].includes(b.kind)).every(b=>!b.editable));
   for(const b of s.blocks.filter(b=>b.kind==='figure'))assert.match(original.slice(b.sourceStart,b.sourceEnd),/^\\begin\{figure\*?\}[\s\S]*\\end\{figure\*?\}$/u,'figure span includes grouping or loses exact original float');
   const forbidden=/SYNTHETIC RUNNING AUTHOR|SYNTHETIC RUNNING TITLE|SYNTHETIC CONTACT MARKER|SYNTHETIC GROUPED(?: WIDE)? FIGURE CAPTION|SYNTHETIC TABLE CAPTION|Fixture row|Fixture Author|\\(?:authormark|titlemark|corres|hangindent|hangafter|indent|renewcommand|qedsymbol|includegraphics|caption)\b/u;
   assert.ok(requests.filter(x=>x.phase==='translate').every(x=>!forbidden.test(x.text)),'layout, metadata or visual content sent to model');
   assert.ok(s.blocks.some(b=>b.presentation?.hidden&&b.source.includes('\\authormark')));assert.ok(s.blocks.some(b=>b.presentation?.hidden&&b.source.includes('\\titlemark')));assert.ok(s.blocks.some(b=>b.source.includes('\\corres')&&!b.editable));await exactSource();
   report.environment.parser={editable:s.blocks.filter(b=>b.editable).length,offsetsVerified:needles.length,figures:2,tables:1,metadataVisualRequests:0,initialTranslationRequests:calls.translate};
  });
  await test('actual mirror renders grouped images, table, aliases inline/display, proof prose and refs; layout and math errors not exposed',async()=>{
   const v=await until(async()=>{const x=await evalW("const b=d.querySelector('#blocks');const ms=Array.from(b.querySelectorAll('.math[data-math-rendered]')).filter(visible);const imgs=Array.from(b.querySelectorAll('.paper-image')).filter(visible);return {text:b.innerText,math:ms.map(e=>({render:e.dataset.mathRendered,svg:!!e.querySelector('mjx-container svg'),error:!!e.querySelector('[data-mml-node=merror],mjx-merror,[data-mjx-error],g[data-mml-node=mtext][fill=red]')})),loaded:imgs.filter(i=>i.complete&&i.naturalWidth>0).length,tables:b.querySelectorAll('.paper-table').length,refs:b.querySelectorAll('.reference-marker').length};");return x&&x.loaded===2&&x.tables===1&&x.math.length>=4&&x.math.every(m=>m.render!=='pending')&&x;},'visual assets, aliases and table are actual DOM content',25000);
   for(const n of needles)assert.ok(v.text.includes(n),'visible prose lost: '+n);
   assert.ok(v.text.includes('SYNTHETIC GROUPED FIGURE CAPTION')&&v.text.includes('SYNTHETIC GROUPED WIDE FIGURE CAPTION')&&v.text.includes('SYNTHETIC TABLE CAPTION')&&v.text.includes('Fixture row'));
   assert.doesNotMatch(v.text,/SYNTHETIC RUNNING AUTHOR|SYNTHETIC RUNNING TITLE|\\(?:authormark|titlemark|corres|hangindent|hangafter|indent|renewcommand|qedsymbol|samplealias|samplevec|samplefield|begin\{proof\}|end\{proof\})\b|Undefined control sequence|Unknown command/u);
   assert.ok(v.refs>=3);assert.ok(v.math.every(m=>m.render==='true'&&m.svg&&!m.error),'valid static aliases/formulas must render SVG without red/undefined controls');
   const s=await snap(),formulaTargets=s.blocks.flatMap(b=>b.formulas||[]),dependent=formulaTargets.find(f=>f.tex.includes('\\samplealias'));assert.ok(dependent,'raw dependent alias formula target missing');assert.doesNotMatch(dependent.displayTex||'',/\\samplealias|\\samplevec/u);assert.match(dependent.displayTex||'',/\\mathbf\s*\{x\}/u);
   report.environment.dom={images:v.loaded,tables:v.tables,refs:v.refs,mathSvg:v.math.length,mathErrors:0,rawLayoutCommands:false};await exactSource();
  });
  await test('deterministic standalone formula edit is exact, requires explicit confirmation and one native Undo, zero model calls',async()=>{
   const s=await snap(),b=s.blocks.find(x=>x.formulas?.some(f=>f.tex==='z=1')),target=b?.formulas?.find(f=>f.tex==='z=1');assert.ok(target?.editable);const prior={...calls};assert.equal(s.mode,'confirm');await send('formulaEdit',{documentUri:s.documentUri,blockId:b.id,baseHash:b.currentHash,formulaId:target.id,text:'z=2'});const review=await until(async()=>{const x=(await snap()).blocks.find(a=>a.id===b.id);return x?.status==='review'&&x;},'formula review');await exactSource();await confirm(review);assert.equal(doc.getText(),original.replace('\\[z=1\\]','\\[z=2\\]'));assert.equal(hash(file),originalHash);assert.deepEqual(calls,prior);await undo();assert.deepEqual(calls,prior);report.environment.formulaEdit={confirmed:true,exact:true,undo:true,modelRequests:0};
  });
  await test('Chinese edit on indent paragraph preserves prefix, aliases, other grouped blocks and source bytes; one revision and one Undo',async()=>{
   const s=await waitSynced(),b=s.blocks.find(x=>x.editable&&x.source.includes(needles[0]));assert.ok(b.chinese.includes('significantly '));const prior={...calls};await send('edit',{documentUri:s.documentUri,blockId:b.id,baseHash:b.currentHash,baseDocumentHash:s.documentHash,text:b.chinese.replace('significantly ',''),revision:++revision,atomEdits:[]});const review=await until(async()=>{const x=(await snap()).blocks.find(a=>a.id===b.id);return x?.status==='review'&&x;},'indent paragraph review');await exactSource();assert.equal(calls.revise-prior.revise,1);await confirm(review);assert.equal(doc.getText(),original.replace('significantly ',''));assert.ok(doc.getText().includes('\\indent A synthetic indent paragraph records'));assert.equal(hash(file),originalHash);await undo();assert.equal(calls.revise-prior.revise,1);report.environment.paragraphEdit={revisionRequests:1,indentPreserved:true,aliasesPreserved:true,exact:true,undo:true};
  });
  assert.equal(hash(path.join(fixtureDir,'demo-plot.png')),initialPng);await exactSource();report.environment.sourceAndAssetHashesPreserved=true;report.environment.calls=calls;
 }catch(e){report.failures++;report.tests.push({name:'Wiley-like synthetic infrastructure',status:'FAIL',error:String(e.stack||e)});console.error('[FAIL] '+String(e.stack||e));}finally{cdp?.close();controller?.dispose();fs.writeFileSync(reportFile,JSON.stringify(report,null,2));}if(report.failures)throw Error(report.failures+' Wiley-like integration test(s) failed');
}
module.exports={run};
