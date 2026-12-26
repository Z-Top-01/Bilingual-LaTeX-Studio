const atLeastPatch=(version,patch)=>{const [major,minor,micro]=(version||'0.0.0').split('.').map(Number);return major>0||minor>1||minor===1&&micro>=patch};
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const cp = require('node:child_process');
const crypto = require('node:crypto');
const vscode = require('vscode');
const delay = (n)=>new Promise(r=>setTimeout(r,n));
const report = {passed:0, failures:0, skipped:0, tests:[], environment:{vscode:vscode.version,node:process.version,mode:process.env.BLS_TEST_INSTALLED==='1'?'installed VSIX':'development extension',provider:'deterministic MockProvider',compiler:'TeX Live 2025 / pdfTeX (no shell escape)',floatingWebview:process.env.BLS_TEST_FLOATING==='1',physicalSecondMonitor:'not verified',realWindowsIME:'not verified'}};
if(process.env.BLS_TEST_VSIX)report.environment.vsixSha256=crypto.createHash('sha256').update(fs.readFileSync(process.env.BLS_TEST_VSIX)).digest('hex');
async function test(name, fn){
  const t=Date.now();
  try{
    await fn(); report.passed++; report.tests.push({name,status:'PASS',ms:Date.now()-t});
    console.log('[PASS] '+name);
  }catch(error){
    report.failures++; report.tests.push({name,status:'FAIL',ms:Date.now()-t,error:error.stack || String(error)});
    console.error('[FAIL] '+name+' '+(error.stack||error));
  }
}
function skip(name, reason){report.skipped++; report.tests.push({name,status:'SKIP',reason});console.log('[SKIP] '+name+': '+reason);}
async function until(fn, description, timeoutMs=10000){
  const end=Date.now()+timeoutMs; let last;
  while(Date.now()<end){try{last=await fn();if(last)return last;}catch(error){last=error;}await delay(60);}
  throw Error('Timed out: '+description+'; last='+String(last));
}
function lockedFacts(text){
  return ['74.9\\%','99.0\\%','$x=1$','\\cite{test2026}','\\label{sec:intro}','\\label{fig:synthetic}','% preserve this comment',
    '\\input{sections/extra}'].every(x=>text.includes(x));
}
function mock(hold){
  return {
    async translate(input,signal){ if(signal?.aborted) throw Error('aborted'); return '中文镜像：'+input.text; },
    async revise(input,signal){
      const slot=input.slots.find(s=>s.text.includes('significantly')) ||
                 input.slots.find(s=>s.text.includes('delayed')) || input.slots.find(s=>s.text.includes('Repeated'));
      if(!slot) return {changes:[],summary:'No safe matching test slot',uncertain:true};
      const phrase=slot.text.includes('significantly')?'significantly ':slot.text.includes('delayed')?'delayed':'Repeated';
      const adjacent=phrase==='significantly '? '':phrase==='delayed'?'controlled':'Identical';
      if(hold){hold.called(input); await hold.wait;} // intentionally ignores cancellation to exercise stale-response protection
      return {changes:[{slotId:slot.id,expectedOldText:phrase,replacement:adjacent}],summary:'确定性测试局部修改',uncertain:false};
    }
  };
}
function fixtureCompile(file, name){
  const out=fs.mkdtempSync(path.join(os.tmpdir(),'bls-latex-'));
  const r=cp.spawnSync('pdflatex',['-interaction=nonstopmode','-halt-on-error','-no-shell-escape','-output-directory='+out,path.basename(file)],
    {cwd:path.dirname(file),encoding:'utf8',timeout:30000,windowsHide:true});
  if(r.error)throw r.error;
  assert.equal(r.status,0,'pdflatex failed: '+(r.stdout||'').slice(-1800)+' '+(r.stderr||''));
  assert.ok(fs.statSync(path.join(out,'main.pdf')).size>500);
  report.tests.push({name,status:'ARTIFACT',file:path.join(out,'main.pdf')});
}
async function run(){
  const workspace=process.env.BLS_TEST_WORKSPACE || vscode.workspace.workspaceFolders?.[0]?.uri.fsPath;
  const reportPath=process.env.BLS_TEST_REPORT || path.join(workspace,'integration-result.json');
  const originalFile=path.join(workspace,'main.tex');
  const original=fs.readFileSync(originalFile,'utf8');
  const project=process.env.BLS_TEST_PROJECT || path.resolve(__dirname,'..','..');
  let controller,doc,editor;
  let floatingReadyCount=0;
  async function snapshot(){return await controller.snapshot();}
  async function block(needle){const s=await snapshot();return s.blocks.find(b=>b.source?.includes(needle)||b.chinese?.includes(needle));}
  async function locate(needle){return await until(async()=>{const b=await block(needle);return b&&!['idle','translating'].includes(b.status)&&b;},'mapping + translation settled '+needle);}
  async function msg(obj){return await controller.handleMessage(obj);}
  async function reset(){
    editor=await vscode.window.showTextDocument(doc,{preview:false,preserveFocus:false});
    const current=doc.getText();
    if(current!==original){const repair=new vscode.WorkspaceEdit();repair.replace(doc.uri,new vscode.Range(doc.positionAt(0),doc.positionAt(current.length)),original);assert.ok(await vscode.workspace.applyEdit(repair),'fixture reset WorkspaceEdit failed');await until(()=>doc.getText()===original,'fixture reset');await doc.save();}
    await controller.openDocument(doc,false);controller.setTestProvider(mock());
    await msg({command:'setMode',type:'setMode',mode:'confirm'});
    await delay(200);
  }
  const send=(type,o={})=>msg({type,command:type,...o});
  async function editBlock(b,text,revision){await send('draft',{blockId:b.id,baseHash:b.baseHash,text,revision});return send('edit',{blockId:b.id,baseHash:b.baseHash,text,revision});}
  try {
    await test('fixture uses true CRLF, duplicates, immutable facts and include', async()=>{
      assert.ok(original.includes('\r\n'));assert.equal(original.replace(/\r\n/g,'').includes('\n'),false);
      assert.equal(original.split('Repeated sentence for ambiguity testing.').length,3);
      assert.ok(lockedFacts(original));assert.ok(fs.existsSync(path.join(workspace,'sections','extra.tex')));
    });
    await test('real TeX Live baseline compile (no shell escape)', async()=>fixtureCompile(originalFile,'Baseline PDF'));
    await test('installed VS Code activates actual development extension in isolated workspace', async()=>{
      const pkg=JSON.parse(fs.readFileSync((process.env.BLS_TEST_MANIFEST||path.join(project,'package.json')),'utf8'));
      const ext=vscode.extensions.getExtension(pkg.publisher+'.'+pkg.name);
      report.environment.extensionId=pkg.publisher+'.'+pkg.name;report.environment.extensionVersion=pkg.version;
      assert.ok(ext,'development extension missing: '+pkg.publisher+'.'+pkg.name);
      const api=await ext.activate();
      const entry=require(path.join(ext.extensionPath,pkg.main));
      controller=api?.controller || entry.controllerForTests?.();
      if(process.env.BLS_TEST_INSTALLED==='1')assert.notEqual(path.resolve(ext.extensionPath).toLowerCase(),path.resolve(project).toLowerCase(),'must activate the installed VSIX, not development source');
      assert.ok(controller,'host test API unavailable');
      const extensionId=(pkg.publisher+'.'+pkg.name).toLowerCase();assert.notEqual(extensionId,'local-research.bilingual-latex-studio');assert.equal(path.basename(controller.context.globalStorageUri.fsPath).toLowerCase(),extensionId,'new publisher global state must stay in its own extension namespace');if(controller.context.storageUri)assert.equal(path.basename(controller.context.storageUri.fsPath).toLowerCase(),extensionId,'workspace state namespace mismatch');report.environment.isolatedPublisherStorage=true;
      for(const f of ['snapshot','openDocument','handleMessage','setTestProvider']) assert.equal(typeof controller[f],'function',f);
      controller.setTestProvider(mock());
      doc=await vscode.workspace.openTextDocument(vscode.Uri.file(originalFile));
      editor=await vscode.window.showTextDocument(doc);
      assert.equal(doc.eol,vscode.EndOfLine.CRLF);
      await controller.openDocument(doc,false);
      await send('setMode',{mode:'confirm'});
      await locate('Our method significantly improves throughput.');
    });
    if(!controller || !doc)throw Error('Cannot continue without an initialized controller/document');
    await test('actual controller mapping identifies two distinct duplicate paragraphs',async()=>{
      const s=await snapshot();
      const b=s.blocks.filter(x=>x.source?.includes('Repeated sentence for ambiguity testing.'));
      assert.equal(b.length,2);assert.notEqual(b[0].id,b[1].id);
    });
    await test('real VS Code write, lost acknowledgement/replay, exactly one undo',async()=>{
      const b=await locate('Our method significantly improves throughput.');
      await editBlock(b,b.chinese.replace('Our method significantly improves throughput.','我们的方法提高吞吐量。'),1);
      const proposalBlock=await until(async()=>{
        const x=await block('Our method significantly improves throughput.');return x?.proposal&&x;
      },'review proposal');
      assert.equal(doc.getText(),original,'confirmation required: source changed prematurely');
      const op=proposalBlock.proposal.operationId;
      assert.ok(op,'proposal operationId required');
      await send('confirm',{blockId:proposalBlock.id,operationId:op});
      const expected=original.replace('Our method significantly improves throughput.','Our method improves throughput.');
      await until(()=>doc.getText()===expected,'single exact write');
      assert.ok(lockedFacts(doc.getText()));
      const v=doc.version;
      // The original confirmation ACK is intentionally not consumed. Replay the same operation ID after ready/reload.
      if(controller.flushPersistence)await controller.flushPersistence();
      const journal=JSON.parse(fs.readFileSync(controller.store.filename,'utf8'));
      assert.equal(journal.operations.find(x=>x.id===op)?.status,'applied','durable operation record missing');
      if(controller.reopenForTests)await controller.reopenForTests();
      await send('ready');
      await send('confirm',{blockId:proposalBlock.id,operationId:op});
      assert.equal(doc.version,v,'replayed operation must not perform a second editor write');
      assert.equal(doc.getText(),expected);
      await vscode.commands.executeCommand('undo');
      await until(()=>doc.getText()===original,'one undo returns exact original text');
      assert.equal(doc.eol,vscode.EndOfLine.CRLF);
      await vscode.commands.executeCommand('redo');
      await until(()=>doc.getText()===expected,'one redo restores exact patch');
      assert.ok(await doc.save());
      const disk=fs.readFileSync(originalFile,'utf8');
      assert.equal(disk,expected,'disk content outside edit changed');
      fixtureCompile(originalFile,'Revised PDF');
    });
    await test('external Codex-style disk edit invalidates stale delayed response, preserves draft',async()=>{
      await reset();
      let providerCalled,release;
      const called=new Promise(r=>providerCalled=r), wait=new Promise(r=>release=r);
      controller.setTestProvider(mock({called:providerCalled,wait}));
      if(process.env.BLS_TEST_FLOATING==='1'){
        const originalMessageHandler=controller.handleMessage.bind(controller);
        controller.handleMessage=function(m){
          if(m && (m.type==='ready'||m.command==='ready'))floatingReadyCount++;
          return originalMessageHandler(m);
        };
        await controller.openDocument(doc,true);
        await until(()=>floatingReadyCount>=1,'real Webview initial ready');
      }
      const b=await locate('A separate paragraph for delayed translation testing.');
      const draft=b.chinese.replace('A separate paragraph for delayed translation testing.','用于控制翻译测试的独立段落。');
      const pending=editBlock(b,draft,2);
      try{
        await Promise.race([called,delay(8000).then(()=>{throw Error('revision provider not called')})]);
        if(process.env.BLS_TEST_FLOATING==='1'){
          const initialReady=floatingReadyCount;
          const existingGroups=vscode.window.tabGroups.all.length;
          const tabs=vscode.window.tabGroups.all.flatMap(g=>g.tabs);
          assert.ok(tabs.some(t=>t.input instanceof vscode.TabInputWebview && t.isActive),'must move the real studio Webview tab');
          await vscode.commands.executeCommand('workbench.action.moveEditorToNewWindow');
          await until(()=>floatingReadyCount>initialReady,'native floating Webview ready after reload',12000);
          // Moving an existing Beside group may remove its former empty group; group count is not invariant.
          const afterTabs=vscode.window.tabGroups.all.flatMap(g=>g.tabs);
          assert.ok(afterTabs.some(t=>t.input instanceof vscode.TabInputWebview),'native move lost the studio Webview');
          console.log('Native Webview move emitted another real ready; tab groups before/after '+existingGroups+'/'+vscode.window.tabGroups.all.length);
          const moved=await snapshot();
          assert.ok(JSON.stringify(moved).includes(draft),'draft disappeared on native Webview reload');
        }
        const changed=original.replace('A separate paragraph for delayed translation testing.','A separate paragraph for external translation testing.');
        // Real disk modification by another process, as Codex would alter a clean document.
        assert.equal(doc.isDirty,false,'external edit fixture must be clean');
        fs.writeFileSync(originalFile,changed,'utf8');
        await until(()=>doc.getText()===changed,'VS Code reloads external source',15000);
        await until(async()=>{const s=await snapshot();return s.blocks.some(x=>x.source?.includes('external translation testing.'))},'host remaps external source',15000);
        release();await pending;
        await delay(300);
        assert.equal(doc.getText(),changed,'stale result silently changed Codex-modified document');
        const s=await snapshot();
        assert.ok(s.blocks.some(x=>x.draft===draft||x.chinese===draft)||JSON.stringify(s).includes(draft),'committed Chinese draft was lost');
        await send('ready'); 
        const rehydrated=await snapshot();
        assert.ok(JSON.stringify(rehydrated).includes(draft),'draft missing after simulated webview ready/reload');
        if(controller.flushPersistence)await controller.flushPersistence();
        const durable=JSON.parse(fs.readFileSync(controller.store.filename,'utf8'));
        assert.ok(durable.drafts.some(d=>d.text===draft),'committed Chinese draft absent from durable store');
        // A genuinely new host controller loads a new LocalStore instance from disk. No Webview state is reused.
        const Constructor=controller.constructor,context=controller.context;
        const oldController=controller;
        oldController.dispose();
        controller=new Constructor(context);
        controller.setTestProvider(mock());
        await controller.init();
        await controller.openDocument(doc,false);
        const fresh=await snapshot();
        assert.ok(fresh.blocks.some(x=>x.draft===draft),'fresh controller failed to restore draft from disk');
      }finally{release();await pending.catch(()=>{});controller.setTestProvider(mock());}
    });
    await test('protected numerical mutation and raw LaTeX injection are rejected by actual host',async()=>{
      await reset();
      const originalText=doc.getText();
      // The provider lies about the allowed slot, and proposes an unsafe TeX command plus numerical change.
      let calls=0;
      controller.setTestProvider({
        translate:mock().translate,
        async revise(input){
          calls++;const s=input.slots[0];return {changes:[{slotId:s.id,expectedOldText:s.text,replacement:'\\label{evil} 99.9'}],summary:'bad candidate',uncertain:false};
        }
      });
      const b=await locate('The baseline is 74.9');
      await editBlock(b,b.chinese+'不允许的数值更改。',3);
      await delay(200);
      const state=await snapshot();
      assert.equal(calls,1,'unsafe provider must actually have been called');
      assert.equal(doc.getText(),originalText,'unsafe proposal modified source');
      assert.ok(!state.blocks.find(x=>x.id===b.id)?.proposal,'unsafe model output produced eligible proposal');
      controller.setTestProvider(mock());
    });
    await test('multi-file index discovers relative nested include and opens it without mutating main.tex',async()=>{
      const beforeMain=fs.readFileSync(originalFile,'utf8');
      const childUri=vscode.Uri.file(path.join(workspace,'sections','extra.tex'));
      if(typeof controller.openProject==='function'){
        await controller.openProject(doc);
        const rootState=await snapshot();
        assert.ok(rootState.projectFiles.some(x=>vscode.Uri.parse(x.uri).fsPath===childUri.fsPath),'project index missing included file');
        await send('selectFile',{uri:rootState.projectFiles.find(x=>vscode.Uri.parse(x.uri).fsPath===childUri.fsPath).uri});
      }else throw Error('project index API unavailable');
      const s=await until(async()=>{const v=await snapshot(); return v.blocks.some(x=>x.source?.includes('This paragraph belongs to the included file.'))&&v},'included file snapshot');
      assert.ok(s.blocks.some(x=>x.source?.includes('included file')));
      assert.equal(fs.readFileSync(originalFile,'utf8'),beforeMain);
      await controller.openDocument(doc,false);
    });
    await test('explicit insertion and deletion each require confirmation and are individually undoable',async()=>{
      await reset();
      controller.setTestProvider({...mock(),async createProse(){return {english:'We further discuss this method.',summary:'insert test',uncertain:false};}});
      async function repeatedSecond(){const b=(await snapshot()).blocks.filter(x=>x.source.includes('Repeated sentence for ambiguity testing.')).sort((a,b)=>a.sourceStart-b.sourceStart);assert.equal(b.length,2);assert.notEqual(b[0].id,b[1].id);return b[1];}
      let anchor=await repeatedSecond();
      const before=doc.getText(),eol='\r\n';
      const insertion='We further discuss this method.';
      // The host must stage structural edits; no implicit insertion from ordinary text editing.
      await send('insertParagraph',{blockId:anchor.id,baseHash:anchor.baseHash,text:'我们进一步讨论此方法。',revision:200,position:'after'});
      const insertedProposal=await until(async()=>{
        const s=await snapshot();return s.blocks.find(x=>x.proposal&&x.proposal.englishAfter?.includes(insertion));
      },'explicit insert proposal');
      assert.equal(doc.getText(),before,'insert applied before explicit confirmation');
      const expectedInsert=before.slice(0,anchor.sourceEnd)+eol+eol+insertion+before.slice(anchor.sourceEnd);
      await send('confirm',{blockId:insertedProposal.id,operationId:insertedProposal.proposal.operationId});
      await until(()=>doc.getText()===expectedInsert,'exact structural insertion');
      assert.ok(lockedFacts(doc.getText()));
      editor=await vscode.window.showTextDocument(doc,{preview:false,preserveFocus:false});
      await vscode.commands.executeCommand('undo');
      await until(()=>doc.getText()===before,'single undo restores insertion');
      anchor=await repeatedSecond();
      await send('deleteParagraph',{blockId:anchor.id,baseHash:anchor.baseHash,revision:201});
      const deletedProposal=await until(async()=>{
        const s=await snapshot();return s.blocks.find(x=>x.proposal&&x.id===anchor.id);
      },'explicit delete proposal');
      assert.equal(doc.getText(),before,'delete applied before explicit confirmation');
      const gap=before.slice(anchor.sourceEnd,anchor.sourceEnd+eol.length*2);
      assert.equal(gap,eol+eol,'fixture requires following blank line');
      const expectedDelete=before.slice(0,anchor.sourceStart)+before.slice(anchor.sourceEnd+gap.length);
      await send('confirm',{blockId:deletedProposal.id,operationId:deletedProposal.proposal.operationId});
      await until(()=>doc.getText()===expectedDelete,'exact structural deletion');
      assert.ok(lockedFacts(doc.getText()));
      editor=await vscode.window.showTextDocument(doc,{preview:false,preserveFocus:false});
      await vscode.commands.executeCommand('undo');
      await until(()=>doc.getText()===before,'single undo restores deletion');
    });
    await test('deletion of a paragraph with locked citation, formula, and numerical evidence is rejected',async()=>{
      await reset();
      const originalText=doc.getText();
      let protectedBlock=await locate('The baseline is 74.9');
      if(protectedBlock.draft!==undefined){await send('discard',{blockId:protectedBlock.id});protectedBlock=await locate('The baseline is 74.9');}
      assert.ok(protectedBlock.atoms.some(a=>a.kind==='math'));
      assert.ok(protectedBlock.atoms.some(a=>a.kind==='number'));
      await send('deleteParagraph',{blockId:protectedBlock.id,baseHash:protectedBlock.baseHash,revision:202});
      const state=await snapshot();
      assert.equal(doc.getText(),originalText);
      const protectedAfter=state.blocks.find(x=>x.id===protectedBlock.id);
      assert.ok(!protectedAfter?.proposal,'protected paragraph may not stage deletion');
      assert.equal(protectedAfter?.status,'failed','actual structural validator must reject the attempted deletion');
      let labelBlock=await locate('Our method significantly improves throughput.');
      if(labelBlock.draft!==undefined){await send('discard',{blockId:labelBlock.id});labelBlock=await locate('Our method significantly improves throughput.');}
      assert.ok(labelBlock.atoms.some(a=>a.text.includes('\\label{sec:intro}')));
      await send('deleteParagraph',{blockId:labelBlock.id,baseHash:labelBlock.baseHash,revision:203});
      assert.equal(doc.getText(),originalText);
      const labelAfter=(await snapshot()).blocks.find(x=>x.id===labelBlock.id);
      assert.ok(!labelAfter?.proposal,'label-bearing paragraph may not stage deletion');
      assert.equal(labelAfter?.status,'failed','actual validator must reject label-bearing paragraph');
    });
    if(atLeastPatch(report.environment.extensionVersion,5)){
      await test('real HTTP 401 pauses remaining translation queue, preserves earlier translations/drafts, explicit refresh recovers',async()=>{
        const http=require('node:http');
        const reqs=[];let fail=false;
        const server=http.createServer((req,res)=>{const chunks=[];req.on('data',c=>chunks.push(c));req.on('end',()=>{
          try{
            const body=JSON.parse(Buffer.concat(chunks).toString('utf8'));
            const input=JSON.parse(body.messages.find(m=>m.role==='user').content);
            reqs.push({status:fail?401:200,phase:fail?'failed':'healthy'});
            res.writeHead(fail?401:200,{'content-type':'application/json'});
            res.end(JSON.stringify(fail?{error:{code:'invalid_api_key',message:'Synthetic auth failure'}}:{choices:[{message:{content:JSON.stringify({translation:'synthetic-mirror '+input.text})},finish_reason:'stop'}]}));
          }catch{res.writeHead(400);res.end('{}');}
        });});
        await new Promise((r,j)=>{server.once('error',j);server.listen(0,'127.0.0.1',r)});
        const C=controller.constructor,context=controller.context;
        const cfg=vscode.workspace.getConfiguration('bilingualStudio');
        const previous={mode:cfg.get('providerMode'),baseUrl:cfg.get('baseUrl'),model:cfg.get('model'),concurrency:cfg.get('translationConcurrency')};
        try{
          await controller.flushPersistence();controller.dispose();
          if(atLeastPatch(report.environment.extensionVersion,11))await cfg.update('translationConcurrency',1,vscode.ConfigurationTarget.Global);
          await cfg.update('providerMode','mock',vscode.ConfigurationTarget.Global);
          await cfg.update('baseUrl','http://127.0.0.1:'+server.address().port+'/v1',vscode.ConfigurationTarget.Global);
          await cfg.update('model','isolated-auth-pause-model',vscode.ConfigurationTarget.Global);
          await cfg.update('providerMode','openai',vscode.ConfigurationTarget.Global);
          controller=new C(context);await controller.init();await controller.authorizeEndpointForTests('http://127.0.0.1:'+server.address().port+'/v1');await delay(400);
          const pf=path.join(workspace,'auth-pause.tex');
          const ptext=['\\documentclass{article}','\\begin{document}','Alpha synthetic paragraph.','','Bravo synthetic paragraph.','','Charlie synthetic paragraph.','','Delta synthetic paragraph.','\\end{document}',''].join('\r\n').replaceAll('\\\\','\\');
          fs.writeFileSync(pf,ptext,'utf8');
          const pd=await vscode.workspace.openTextDocument(vscode.Uri.file(pf));
          await vscode.window.showTextDocument(pd,{preview:false,preserveFocus:false});
          await controller.openDocument(pd,false);
          const ready=await until(async()=>{const s=await snapshot();const b=s.blocks.filter(x=>x.editable);return b.length===4&&b.every(x=>x.status==='synced')&&b;},'all four synthetic paragraphs translated',15000);
          assert.equal(reqs.length,4);
          const first=ready[0],oldText=new Map(ready.map(b=>[b.id,b.chinese]));
          const keptDraft=first.chinese+' preserved local draft.';
          await send('draft',{blockId:first.id,baseHash:first.baseHash,text:keptDraft,revision:10001});
          assert.equal((await snapshot()).blocks.find(b=>b.id===first.id).draft,keptDraft);
          const forceAuthBatch=async()=>{
            if(atLeastPatch(report.environment.extensionVersion,7)){
              const s=await snapshot();
              return send('retranslateBlocks',{documentUri:s.documentUri,blocks:s.blocks.filter(b=>b.editable&&!b.draft).map(b=>({blockId:b.id,baseHash:b.currentHash??b.baseHash}))});
            }
            return send('refresh');
          };
          fail=true;
          await forceAuthBatch();
          const paused=await until(async()=>{const s=await snapshot();const b=s.blocks.filter(x=>x.editable&&!x.draft);return b.length===3&&b.every(x=>x.status==='failed')&&s;},'401 pauses remaining paragraphs',10000);
          assert.equal(reqs.length,5,'only the first queued refresh request should get a 401');
          assert.equal(reqs.filter(r=>r.status===401).length,1);
          assert.ok(/401/.test(paused.notice),'pause notice lacks explicit HTTP 401');
          const skipped=paused.blocks.filter(b=>b.editable&&!b.draft&&/401/.test(b.reason||''));
          assert.equal(skipped.length,3);
          // One dispatched failure and two tasks marked not sent.
          assert.equal(skipped.filter(b=>/\u672a\u53d1\u9001/.test(b.reason)).length,2);
          for(const b of paused.blocks.filter(b=>b.editable))assert.equal(b.chinese,oldText.get(b.id),'previous translation lost');
          assert.equal(paused.blocks.find(b=>b.id===first.id).draft,keptDraft);
          await delay(350);assert.equal(reqs.length,5,'automatic duplicate failed request escaped pause');
          fail=false;await forceAuthBatch();
          const resumed=await until(async()=>{const s=await snapshot();const b=s.blocks.filter(x=>x.editable&&!x.draft);return b.length===3&&b.every(x=>x.status==='synced')&&s;},'explicit refresh restores queue',12000);
          assert.equal(reqs.length,8,'resume should translate all three undrafted paragraphs');
          assert.equal(resumed.blocks.find(b=>b.id===first.id).draft,keptDraft);
          assert.equal(pd.getText(),ptext,'translation/auth pause must not edit source');
          report.environment.authPause={initialRequests:4,failedRequests:1,skippedUnsent:2,recoveryRequests:3,preservedDraft:true,previousTranslationsRetained:true};
        }finally{
          controller?.dispose();
          await cfg.update('providerMode','mock',vscode.ConfigurationTarget.Global);
          await cfg.update('baseUrl',previous.baseUrl,vscode.ConfigurationTarget.Global);
          await cfg.update('model',previous.model,vscode.ConfigurationTarget.Global);
          await cfg.update('providerMode',previous.mode,vscode.ConfigurationTarget.Global);
          if(atLeastPatch(report.environment.extensionVersion,11))await cfg.update('translationConcurrency',previous.concurrency,vscode.ConfigurationTarget.Global);
          await new Promise(r=>server.close(r));
        }
      });
    }
    if(atLeastPatch(report.environment.extensionVersion,6)){
      await test('actual editor Save immediately dispatches only changed paragraph; rapid saves reject stale, clean disk changes sync, dirty conflict protects drafts',async()=>{
        const C=controller.constructor,context=controller.context;
        controller.dispose();controller=new C(context);
        const cfg=vscode.workspace.getConfiguration('bilingualStudio');
        const beforeDebounce=cfg.get('debounceMs');
        let pending,releasePending,holdNeedle='';
        const calls=[];
        const testProvider={async translate(input,signal){
          const t=Date.now();calls.push({text:input.text,t,signal});
          if(holdNeedle&&input.text.includes(holdNeedle))await new Promise(r=>{releasePending=r;});
          return 'mirror '+input.text;
        },revise:mock().revise};
        const file=path.join(workspace,'save-sync.tex');
        const orig=['\\documentclass{article}','\\begin{document}','Alpha initial statement.','','Bravo stable statement.','','Charlie stable statement.','\\end{document}',''].join('\r\n');
        fs.writeFileSync(file,orig,'utf8');
        const d=await vscode.workspace.openTextDocument(vscode.Uri.file(file));
        await vscode.window.showTextDocument(d,{preview:false,preserveFocus:false});
        const edit=async(oldText,newText)=>{
          const start=d.getText().indexOf(oldText);assert.ok(start>=0,oldText);
          const e=new vscode.WorkspaceEdit();e.replace(d.uri,new vscode.Range(d.positionAt(start),d.positionAt(start+oldText.length)),newText);
          assert.ok(await vscode.workspace.applyEdit(e),'fixture edit failure');
        };
        const sync=async(name)=>until(async()=>{const b=(await snapshot()).blocks.find(x=>x.source.includes(name));return b?.status==='synced'&&b.chinese.includes(name)&&b;},'synced '+name,12000);
        try{
          await cfg.update('debounceMs',900,vscode.ConfigurationTarget.Global);
          controller.setTestProvider(testProvider);await controller.init();await controller.openDocument(d,false);
          const origBlocks=await until(async()=>{const b=(await snapshot()).blocks.filter(x=>x.editable);return b.length===3&&b.every(x=>x.status==='synced')&&b;},'initial three translated paragraphs');
          assert.equal(calls.length,3);
          const bravo=origBlocks.find(b=>b.source.includes('Bravo')),charlie=origBlocks.find(b=>b.source.includes('Charlie'));
          calls.length=0;
          await edit('Alpha initial','Alpha saved');
          const t0=Date.now();assert.ok(await d.save());
          const first=await until(()=>calls.find(x=>x.text.includes('Alpha saved')),'immediate actual Save provider dispatch',1500);
          const saveLatency=first.t-t0;assert.ok(saveLatency>=0&&saveLatency<650,'Save delayed by old debounce: '+saveLatency);
          await sync('Alpha saved');
          assert.equal(calls.length,1,'unchanged paragraph retranslated');
          assert.equal((await snapshot()).blocks.find(b=>b.id===bravo.id).chinese,bravo.chinese);
          assert.equal((await snapshot()).blocks.find(b=>b.id===charlie.id).chinese,charlie.chinese);
          await delay(1100);assert.equal(calls.length,1,'stale debounce caused repeated Save translation');
          calls.length=0;holdNeedle='Alpha intermediate';
          await edit('Alpha saved','Alpha intermediate');assert.ok(await d.save());
          const stale=await until(()=>calls.find(x=>x.text.includes(holdNeedle))&&releasePending&&calls[0],'first rapid Save request in-flight',1500);
          await edit('Alpha intermediate','Alpha latest');assert.ok(await d.save());
          assert.ok(stale.signal.aborted,'superseded request not canceled');
          const releasing=releasePending;releasePending=undefined;holdNeedle='';releasing();
          const newest=await sync('Alpha latest');assert.ok(!newest.chinese.includes('intermediate'),'stale translation committed');
          assert.equal(calls.length,2,'rapid Saves must only dispatch each changed version once');
          calls.length=0;
          const ext=d.getText().replace('Alpha latest','Alpha external');
          fs.writeFileSync(file,ext,'utf8');await until(()=>d.getText()===ext,'clean VS Code auto disk reload',15000);
          await sync('Alpha external');assert.equal(calls.length,1,'clean external edit should translate only changed block');
          calls.length=0;
          const cb=(await snapshot()).blocks.find(x=>x.source.includes('Charlie stable'));
          const keptDraft=cb.chinese+' local draft';
          await send('draft',{documentUri:d.uri.toString(),blockId:cb.id,baseHash:cb.baseHash,text:keptDraft,revision:8101});
          await edit('Alpha external','Alpha dirty');assert.ok(d.isDirty);
          const conflictDisk=ext.replace('Alpha external','Alpha on disk');
          fs.writeFileSync(file,conflictDisk,'utf8');
          await until(async()=>{const s=await snapshot();return s.blocks.some(b=>b.id===cb.id&&b.draft===keptDraft&&b.status==='conflict')&&s;},'disk conflict retains unrelated draft',15000);
          await delay(1300);
          assert.equal(calls.length,0,'dirty disk conflict dispatched additional provider request');
          assert.ok(d.getText().includes('Alpha dirty'),'dirty buffer overwritten by external disk change');
          assert.equal(fs.readFileSync(file,'utf8'),conflictDisk,'external disk file overwritten');
          assert.equal((await snapshot()).blocks.find(b=>b.id===cb.id).draft,keptDraft);
          report.environment.saveSync={dispatchAfterSaveMs:saveLatency,firstChangedOnly:1,rapidSaveRequests:2,cleanExternalRequests:1,dirtyConflictRequests:0,preservedDraft:true};
        }finally{
          releasePending?.();controller?.dispose();
          await cfg.update('debounceMs',beforeDebounce,vscode.ConfigurationTarget.Global);
          // Do not save conflicted buffers. This is a disposable isolated fixture only.
        }
      });
    }
    if(process.env.BLS_TEST_FLOATING!=='1') skip('actual floating Webview migration','set BLS_TEST_FLOATING=1 to move native Webview during delayed response test');
    skip('physical second-screen and real Windows IME input','requires real user-driven monitor/IME; controller ready/edit messages are not equivalent');
  } catch(error){report.failures++;report.tests.push({name:'integration infrastructure',status:'FAIL',error:error.stack||String(error)});}
  finally{ try{controller?.dispose?.();}catch{} fs.writeFileSync(reportPath,JSON.stringify(report,null,2)); }
  if(report.failures)throw Error(report.failures+' integration test(s) failed; report '+reportPath);
}
module.exports={run};
