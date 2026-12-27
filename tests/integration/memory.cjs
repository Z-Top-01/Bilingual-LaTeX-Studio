const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const crypto=require('node:crypto');
const http=require('node:http');
const vscode=require('vscode');
const delay=ms=>new Promise(r=>setTimeout(r,ms));
async function until(fn,desc,timeout=15000){let last;const end=Date.now()+timeout;while(Date.now()<end){try{last=await fn();if(last)return last;}catch(e){last=e;}await delay(60);}throw Error('Timeout: '+desc+'; last '+String(last));}
async function run(){
 const project=process.env.BLS_TEST_PROJECT,workspace=process.env.BLS_TEST_WORKSPACE,reportFile=process.env.BLS_TEST_REPORT;
 const report={passed:0,failures:0,skipped:0,tests:[],environment:{vscode:vscode.version,node:process.version,mode:'installed VSIX on isolated real VS Code',provider:'loopback actual OpenAI-compatible mock; no external service'}};
 const requests=[];let server,controller,originalController,doc,editor,context,C;
 const cfg=vscode.workspace.getConfiguration('bilingualStudio');
 let endpointA,endpointB;
 const m1='memory-loopback-a',m2='memory-loopback-b';
 async function test(name,fn){try{await fn();report.passed++;report.tests.push({name,status:'PASS'});console.log('[PASS] '+name);}catch(e){report.failures++;report.tests.push({name,status:'FAIL',error:String(e.stack||e)});console.error('[FAIL] '+name+' '+String(e.stack||e));}}
 const fullText=(middle)=>String.raw`\documentclass{article}
\begin{document}

`+middle+String.raw`

\end{document}
`;
 async function open(name,middle,host=controller){
  const file=path.join(workspace,name);fs.mkdirSync(path.dirname(file),{recursive:true});fs.writeFileSync(file,fullText(middle),'utf8');
  const d=await vscode.workspace.openTextDocument(vscode.Uri.file(file));editor=await vscode.window.showTextDocument(d,{preview:false,preserveFocus:false});
  await host.openDocument(d,false);return d;
 }
 const snapshot=()=>Promise.resolve(controller.snapshot());
 const blocks=async()=> (await snapshot()).blocks.filter(x=>x.editable);
 const settled=async(n)=>until(async()=>{const a=await blocks();return a.length===n&&a.every(b=>b.status==='synced'||b.draft||b.proposal)&&a;},'settled '+n+' editable paragraphs');
 const hit=async(needle)=> (await blocks()).find(b=>b.source.includes(needle));
 const twin=async()=> (await blocks()).filter(b=>b.source.includes('Twin repeated statement.'));
 const selection=(b)=>new vscode.Selection(doc.positionAt(b.sourceStart+1),doc.positionAt(Math.max(b.sourceStart+2,b.sourceEnd-1)));
 const ref=b=>({blockId:b.id,baseHash:b.currentHash??b.baseHash});
 async function hostSend(type,fields={}){return controller.handleMessage({type,...fields});}
 async function freshCount(before,extra,desc){await until(()=>requests.length>=before+extra,desc);await delay(350);assert.equal(requests.length,before+extra,desc+' request count mismatch');}
 async function quietCount(before,desc){await delay(750);assert.equal(requests.length,before,desc);}
 const middle=['Twin repeated statement.','Twin repeated statement.','Distinct alpha statement.','Protected formula \\(x=1\\) statement.','Distinct draft statement.'].join('\n\n');
 try{
  report.environment.vsixSha256=crypto.createHash('sha256').update(fs.readFileSync(process.env.BLS_TEST_VSIX)).digest('hex');
  server=http.createServer((req,res)=>{const chunks=[];req.on('data',x=>chunks.push(x));req.on('end',()=>{try{
   const body=JSON.parse(Buffer.concat(chunks).toString('utf8'));
   const user=JSON.parse(body.messages.find(m=>m.role==='user').content);
   assert.equal(typeof user.text,'string','tests should translate only; no revision/insert');
   assert.equal(req.headers.authorization,undefined,'loopback should not send authorization');
   requests.push({route:req.url,model:body.model,text:user.text});
   // Keep responses distinguishable without fabricating numeric evidence in locked text.
   res.writeHead(200,{'content-type':'application/json'});
   res.end(JSON.stringify({choices:[{message:{content:JSON.stringify({translation:'译文'+String.fromCodePoint(0x4e00+requests.length)+' '+user.text})},finish_reason:'stop'}]}));
  }catch{res.writeHead(400);res.end('{}');}});});
  await new Promise((r,j)=>{server.once('error',j);server.listen(0,'127.0.0.1',r)});
  endpointA='http://127.0.0.1:'+server.address().port+'/a/v1';endpointB='http://127.0.0.1:'+server.address().port+'/b/v1';
  await test('real installation opens duplicate-content paragraphs with one semantic request',async()=>{
   await cfg.update('providerMode','mock',vscode.ConfigurationTarget.Global);
   await cfg.update('baseUrl',endpointA,vscode.ConfigurationTarget.Global);
   await cfg.update('model',m1,vscode.ConfigurationTarget.Global);
   await cfg.update('providerMode','openai',vscode.ConfigurationTarget.Global);
   const pkg=JSON.parse(fs.readFileSync((process.env.BLS_TEST_MANIFEST||path.join(project,'package.json')),'utf8'));const ext=vscode.extensions.getExtension(pkg.publisher+'.'+pkg.name);assert.ok(ext);assert.notEqual(path.resolve(ext.extensionPath).toLowerCase(),path.resolve(project).toLowerCase());assert.equal(ext.packageJSON.version,pkg.version);report.environment.extensionVersion=ext.packageJSON.version;
   assert.ok((ext.packageJSON.contributes.menus?.['editor/context']||[]).some(x=>x.command==='bilingualStudio.retranslateSelection'),'native right-click menu contribution missing');
   const api=await ext.activate();controller=originalController=api.controller;assert.ok(controller);context=controller.context;C=controller.constructor;await controller.authorizeEndpointForTests(endpointA);
   doc=await open('memory-a.tex',middle);
   const a=await settled(5);const twins=a.filter(x=>x.source.includes('Twin repeated statement.'));
   assert.equal(twins.length,2);assert.notEqual(twins[0].id,twins[1].id);
   assert.equal(requests.filter(x=>x.text.includes('Twin repeated statement.')).length,1,'duplicate paragraphs must share one semantic request');
   assert.equal(requests.length,4,'five editable blocks (four different content values)');
   report.environment.initial={editable:a.length,requests:requests.length,duplicateRequests:1};
  });
  if(!controller||!doc)throw Error('Memory infrastructure unavailable');
  await test('ordinary whole-document refresh is non-forced and issues no requests for translated text',async()=>{
   const before=requests.length;await hostSend('refresh');await settled(5);await quietCount(before,'global synchronization should reuse memory');
  });
  await test('actual native English selected-block command forces only selected content; multiple duplicate selections share one request',async()=>{
   const t=await twin();assert.equal(t.length,2);
   editor=await vscode.window.showTextDocument(doc,{preview:false,preserveFocus:false});editor.selection=selection(t[0]);
   const before=requests.length;const oldUnselected=t[1].chinese;
   await vscode.commands.executeCommand('bilingualStudio.retranslateSelection');
   await freshCount(before,1,'native single selection');await settled(5);
   assert.ok(requests.at(-1).text.includes('Twin repeated statement.'));
   const after=await twin();
   assert.notEqual(after[0].chinese,t[0].chinese,'selected block did not receive new result');
   assert.equal(after[1].chinese,oldUnselected,'unselected duplicate unexpectedly changed visible translation');
   editor=await vscode.window.showTextDocument(doc,{preview:false,preserveFocus:false});
   editor.selections=after.map(selection);
   const beforeMulti=requests.length;
   await vscode.commands.executeCommand('bilingualStudio.retranslateSelection');
   await freshCount(beforeMulti,1,'native multi-selection duplicate semantic batch');await settled(5);
   assert.ok(requests.at(-1).text.includes('Twin repeated statement.'));
   const result=await twin();assert.equal(result[0].chinese,result[1].chinese,'selected duplicate blocks did not receive shared new result');
  });
  await test('Chinese host retranslateBlocks forces only selected distinct blocks; same batch duplicate requests deduplicated',async()=>{
   const a=await hit('Distinct alpha statement.'),t=await twin();assert.ok(a&&t.length===2);
   const before=requests.length;
   await hostSend('retranslateBlocks',{documentUri:doc.uri.toString(),blocks:[ref(a),...t.map(ref)]});
   await freshCount(before,2,'Chinese selected semantic batch');await settled(5);
   const sent=requests.slice(before);assert.equal(sent.filter(x=>x.text.includes('Distinct alpha statement.')).length,1);assert.equal(sent.filter(x=>x.text.includes('Twin repeated statement.')).length,1);
  });
  await test('Chinese draft, formula draft and stale selection are excluded from forced retranslation',async()=>{
   const prose=await hit('Distinct draft statement.'),formula=await hit('Protected formula'),alpha=await hit('Distinct alpha statement.');
   assert.ok(prose&&formula&&alpha);const fd=formula.formulas.find(x=>x.editable);assert.ok(fd);
   const saved=prose.chinese+' local unsent draft';
   await hostSend('draft',{documentUri:doc.uri.toString(),blockId:prose.id,baseHash:prose.baseHash,text:saved,revision:501});
   await hostSend('formulaEdit',{documentUri:doc.uri.toString(),blockId:formula.id,baseHash:formula.baseHash,formulaId:fd.id,text:'x=2'});
   const staged=await until(async()=>{const b=await hit('Protected formula');return b?.draftKind==='formula'&&b.proposal&&b;},'local formula proposal');
   const before=requests.length;
   await hostSend('retranslateBlocks',{documentUri:doc.uri.toString(),blocks:[ref(prose),ref(staged)]});
   await hostSend('retranslateBlocks',{documentUri:doc.uri.toString(),blocks:[{blockId:alpha.id,baseHash:'stale-hash-not-current'}]});
   await hostSend('retranslateBlocks',{documentUri:'file:///invalid/synthetic.tex',blocks:[ref(alpha)]});
   await quietCount(before,'draft/formula/stale/unrelated selection should issue zero calls');
   assert.equal((await hit('Distinct draft statement.')).draft,saved);
   assert.equal((await hit('Protected formula')).proposal.operationId,staged.proposal.operationId);
   await hostSend('retranslateBlocks',{documentUri:doc.uri.toString(),blocks:[ref(prose),ref(staged),{blockId:alpha.id,baseHash:'stale-hash-not-current'},ref(alpha)]});
   await freshCount(before,1,'valid item survives mixed invalid selection batch');
   assert.ok(requests.at(-1).text.includes('Distinct alpha statement.'));
   assert.equal((await hit('Distinct draft statement.')).draft,saved);
   assert.equal((await hit('Protected formula')).proposal.operationId,staged.proposal.operationId);
   assert.ok(doc.getText().includes('x=1'),'formula draft prematurely wrote source');
   await hostSend('discard',{documentUri:doc.uri.toString(),blockId:prose.id});
   await hostSend('discard',{documentUri:doc.uri.toString(),blockId:formula.id});
   await settled(5);
  });
  await test('real endpoint, model, styles and glossary changes do not invalidate permanent translation memory',async()=>{
   const before=requests.length;
   await controller.authorizeEndpointForTests(endpointB);await cfg.update('baseUrl',endpointB,vscode.ConfigurationTarget.Global);
   await cfg.update('model',m2,vscode.ConfigurationTarget.Global);
   await cfg.update('glossary',{'Synthetic':'Synthetic term'},vscode.ConfigurationTarget.Global);
   await cfg.update('styleRules',['Synthetic new style instruction'],vscode.ConfigurationTarget.Global);
   await settled(5);await quietCount(before,'provider changes must not overwrite memory or call models');
   await hostSend('refresh');await settled(5);await quietCount(before,'refresh after config change');
  });
  await test('native English right-click on unopened mirror sends only selected new content',async()=>{
   const before=requests.length;
   const file=path.join(workspace,'selection-only.tex');
   const content=fullText('Fresh selected statement.\n\nFresh unselected statement.');
   fs.writeFileSync(file,content,'utf8');
   const newDoc=await vscode.workspace.openTextDocument(vscode.Uri.file(file));
   const ed=await vscode.window.showTextDocument(newDoc,{preview:false,preserveFocus:false});
   const start=content.indexOf('Fresh selected statement.');
   ed.selection=new vscode.Selection(newDoc.positionAt(start),newDoc.positionAt(start+5));
   const debug=async(stage)=>{const state=controller.files.get(newDoc.uri.toString()),ss=await controller.snapshot();console.log('[selected-only '+stage+'] '+JSON.stringify({activeEditor:vscode.window.activeTextEditor?.document===newDoc,currentDocument:ss.documentUri===newDoc.uri.toString(),state:state?{partial:state.partialMode,viewport:state.viewportMode,initializing:state.initializing,diskPending:state.diskPending,blocks:state.blocks?.map(b=>({status:b.status,editable:b.source?.editable,tracked:b.autoTracked}))}:null,requests:requests.length-before}));};
   await debug('before command');const command=vscode.commands.executeCommand('bilingualStudio.retranslateSelection');let timeout;try{await Promise.race([command,new Promise((_,reject)=>{timeout=setTimeout(async()=>{await debug('command timeout');reject(Error('native selected-only command did not return'));},8000);})]);}finally{clearTimeout(timeout);}await debug('after command');
   await freshCount(before,1,'unopened native selection only');
   assert.ok(requests.at(-1).text.includes('Fresh selected statement.'));
   await delay(1100);assert.equal(requests.length,before+1,'unselected paragraph unexpectedly sent after debounce');
   assert.ok(!requests.some(x=>x.text.includes('Fresh unselected statement.')));
   await controller.openDocument(doc,false);await settled(5);
  });
  await test('persisted global memory survives new host and different synthetic workspace, only added content dispatches',async()=>{
   const before=requests.length;
   await controller.flushPersistence();
   controller.dispose();
   const workspaceStorage=vscode.Uri.file(path.join(path.dirname(workspace),'separate-workspace-storage'));
   fs.mkdirSync(workspaceStorage.fsPath,{recursive:true});
   const other=Object.create(context);Object.defineProperty(other,'storageUri',{value:workspaceStorage,enumerable:true});
   controller=new C(other);await controller.init();
   doc=await open('another-project/memory-b.tex',middle,controller);
   await settled(5);await quietCount(before,'persisted memory after controller/workspace reload');
   doc=await open('another-project/memory-c.tex',middle+'\n\nNovel added semantic paragraph.',controller);
   await settled(6);await freshCount(before,1,'only novel paragraph must issue request');
   const req=requests.at(-1);assert.equal(req.route,'/b/v1/chat/completions');assert.equal(req.model,m2);assert.ok(req.text.includes('Novel added semantic paragraph.'));
   report.environment.globalReuse={newController:true,differentWorkspaceStorage:true,cacheHitRequests:0,novelRequests:1};
  });
  report.environment.requests=requests.map(x=>({route:x.route,model:x.model,text:x.text.replace(/\[\[LOCK_[^\]]+\]\]/g,'<LOCK>')}));
 }catch(e){report.failures++;report.tests.push({name:'memory infrastructure',status:'FAIL',error:String(e.stack||e)});}
 finally{try{await controller?.flushPersistence?.();controller?.dispose();}catch{};if(server)await new Promise(r=>server.close(r));fs.writeFileSync(reportFile,JSON.stringify(report,null,2));}
 if(report.failures)throw Error(report.failures+' memory integration test(s) failed');
}
module.exports={run};
