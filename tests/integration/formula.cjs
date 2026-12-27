const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const vscode=require('vscode');
const delay=ms=>new Promise(resolve=>setTimeout(resolve,ms));
async function until(get,description,ms=12000){
  const end=Date.now()+ms;let last;
  while(Date.now()<end){try{last=await get();if(last)return last;}catch(e){last=e;}await delay(75);}
  throw new Error('Timed out: '+description+'; '+String(last));
}
async function run(){
  const workspace=process.env.BLS_TEST_WORKSPACE,project=process.env.BLS_TEST_PROJECT,reportPath=process.env.BLS_TEST_REPORT;
  if(!workspace||!project||!reportPath||!path.basename(path.dirname(workspace)).startsWith('bls-vscode-test-'))throw new Error('Formula integration tests require the generated isolated fixture.');
  const report={passed:0,failures:0,skipped:0,tests:[],environment:{vscode:vscode.version,mode:'isolated formula fixture, MockProvider, actual VS Code editor and journal'}};
  async function test(name,fn){
    const t=Date.now();
    try{await fn();report.passed++;report.tests.push({name,status:'PASS',ms:Date.now()-t});console.log('[PASS] '+name);}
    catch(e){report.failures++;report.tests.push({name,status:'FAIL',ms:Date.now()-t,error:e.stack||String(e)});console.error('[FAIL] '+name+' '+String(e));}
  }
  const file=path.join(workspace,'formula-transaction.tex');
  const original=['\\documentclass{article}','\\usepackage{amsmath}','\\begin{document}',
    'Inline formula $x+1$ and stable prose.','',
    '\\[a=b\\]','',
    'A separate unchanged paragraph.','\\end{document}',''].join('\r\n');
  let controller,doc,editor;
  const calls={translate:0,revise:0,createProse:0};
  const mock={
    async translate(input){calls.translate++;return '中文镜像：'+input.text;},
    async revise(){calls.revise++;throw Error('Formula path must not call model.revise');},
    async createProse(){calls.createProse++;throw Error('Formula path must not call model.createProse');},
  };
  const snapshot=()=>controller.snapshot();
  const blockFor=(needle)=>snapshot().blocks.find(b=>!b.orphan&&b.source.includes(needle));
  async function waitSynced(){
    await until(()=>snapshot().blocks.some(b=>b.editable)&&snapshot().blocks.every(b=>!b.editable||b.status==='synced'),'all editable synthetic blocks synchronized');
  }
  const send=(type,fields={})=>controller.handleMessage({type,...fields});
  const msg=(b,formula,text)=>({
    documentUri:snapshot().documentUri,blockId:b.id,baseHash:b.currentHash,formulaId:formula.id,text,
  });
  async function inline(){return until(()=>{const b=blockFor('Inline formula');return b?.formulas?.find(f=>f.tex==='x+1')&&b;},'inline target');}
  async function begin(b,target,text){
    await send('formulaEdit',msg(b,target,text));
    return snapshot().blocks.find(x=>x.id===b.id);
  }
  async function cleanReset(){
    editor=await vscode.window.showTextDocument(doc,{preview:false});
    for(const b of snapshot().blocks.filter(b=>b.draft!==undefined))await send('discard',{documentUri:snapshot().documentUri,blockId:b.id});
    if(doc.getText()!==original){
      const edits=new vscode.WorkspaceEdit();
      edits.replace(doc.uri,new vscode.Range(doc.positionAt(0),doc.positionAt(doc.getText().length)),original);
      assert.ok(await vscode.workspace.applyEdit(edits));
      await doc.save();
    }
    await controller.openDocument(doc,false);
    await waitSynced();
  }
  try{
    fs.writeFileSync(file,original,'utf8');
    await test('activate and expose inline/display editable formula targets in isolated editor',async()=>{
      const pkg=JSON.parse(fs.readFileSync((process.env.BLS_TEST_MANIFEST||path.join(project,'package.json')),'utf8'));
      const ext=vscode.extensions.getExtension(pkg.publisher+'.'+pkg.name);
      assert.ok(ext);
      const api=await ext.activate();
      const entry=require(path.join(ext.extensionPath,pkg.main));
      controller=api?.controller||entry.controllerForTests?.();
      assert.ok(controller);
      controller.setTestProvider(mock);
      doc=await vscode.workspace.openTextDocument(vscode.Uri.file(file));
      editor=await vscode.window.showTextDocument(doc,{preview:false});
      await controller.openDocument(doc,false);
      await waitSynced();
      assert.equal(doc.eol,vscode.EndOfLine.CRLF);
      const b=await inline(),formula=b.formulas.find(f=>f.tex==='x+1');
      assert.equal(formula.display,false);assert.ok(formula.editable);
      const display=blockFor('\\[a=b\\]');
      assert.ok(display?.formulas?.some(f=>f.tex==='a=b'&&f.display&&f.editable));
      assert.equal(display.editable,false,'display prose remains readonly');
    });
    if(!controller||!doc)throw Error('Cannot continue formula tests without initialized isolated controller');
    await test('inline draft requires explicit confirmation in confirmation mode, and survives reopen',async()=>{
      const b=await inline(),target=b.formulas.find(f=>f.tex==='x+1'),beforeChinese=b.chinese;
      const baselineCalls={...calls};
      assert.equal((await Promise.resolve(controller.snapshot())).mode,'confirm','startup must require explicit confirmation');
      const pending=await begin(b,target,'x+2');
      assert.equal(doc.getText(),original,'formula must not submit before confirmation');
      assert.equal(pending.status,'review');
      assert.equal(pending.draftKind,'formula');
      assert.equal(pending.draftFormulaId,target.id);
      assert.equal(pending.draft,'x+2');
      assert.equal(pending.proposal.operationType,'formula');
      assert.equal(controller.store.draft(snapshot().documentUri,b.id).formulaId,target.id);
      await controller.flushPersistence();
      await controller.reopenForTests();
      const restored=snapshot().blocks.find(x=>x.id===b.id);
      assert.equal(restored.draft,'x+2');
      assert.equal(restored.draftFormulaId,target.id);
      assert.equal(restored.proposal.operationType,'formula');
      // Identical re-submission is idempotent and does not regenerate the proposal identity.
      await send('formulaEdit',msg(restored,restored.formulas.find(f=>f.id===target.id),'x+2'));
      assert.equal(snapshot().blocks.find(x=>x.id===b.id).proposal.operationId,restored.proposal.operationId);
      assert.equal(doc.getText(),original);
      const op=restored.proposal.operationId;
      await send('confirm',{documentUri:snapshot().documentUri,blockId:b.id,operationId:op});
      const expected=original.replace('$x+1$','$x+2$');
      assert.equal(doc.getText(),expected);
      const live=blockFor('Inline formula');
      assert.equal(live.chinese,beforeChinese,'masked Chinese prose preserved');
      assert.equal(live.formulas.find(f=>f.id===target.id)?.tex,'x+2');
      assert.equal(live.draft,undefined);
      assert.equal(controller.store.operation(op).status,'applied');
      await controller.reopenForTests();
      await send('confirm',{documentUri:snapshot().documentUri,blockId:b.id,operationId:op});
      assert.equal(doc.getText(),expected,'lost ACK replay must not duplicate edit');
      assert.deepEqual(calls,baselineCalls,'formula transaction must not invoke any model');
      await vscode.window.showTextDocument(doc,{preview:false});
      await vscode.commands.executeCommand('undo');
      await until(()=>doc.getText()===original,'exact one Undo');
      await doc.save();
    });
    await test('display formula edit remains readonly prose and modifies only exact math inner text',async()=>{
      await cleanReset();
      const b=blockFor('\\[a=b\\]'),f=b.formulas.find(f=>f.tex==='a=b'),baselineCalls={...calls};
      const pending=await begin(b,f,'a=c');
      assert.equal(pending.proposal.operationType,'formula');
      assert.equal(doc.getText(),original);
      await send('confirm',{documentUri:snapshot().documentUri,blockId:b.id,operationId:pending.proposal.operationId});
      assert.equal(doc.getText(),original.replace('\\[a=b\\]','\\[a=c\\]'));
      const live=blockFor('\\[a=c\\]');
      assert.equal(live.status,'readonly');assert.equal(live.editable,false);
      assert.equal(live.chinese,live.source);
      assert.deepEqual(calls,baselineCalls);
    });
    await test('unsafe formula TeX preserves invalid draft, never creates a proposal, correction/discard safe',async()=>{
      await cleanReset();const b=await inline(),target=b.formulas.find(f=>f.tex==='x+1');
      const oldChinese=b.chinese,baselineCalls={...calls};
      const rejected=await begin(b,target,'\\input{bad}');
      assert.equal(rejected.status,'failed');
      assert.equal(rejected.draft,'\\input{bad}');
      assert.equal(rejected.proposal,undefined);
      assert.equal(doc.getText(),original);
      const corrected=await begin(rejected,target,'x+3');
      assert.equal(corrected.status,'review');
      await send('discard',{documentUri:snapshot().documentUri,blockId:b.id});
      assert.equal(doc.getText(),original);assert.equal(blockFor('Inline formula').chinese,oldChinese);
      assert.deepEqual(calls,baselineCalls);
    });
    await test('existing ordinary Chinese draft prevents formula mutation and stale whole-document base rejects review',async()=>{
      await cleanReset();
      const b=await inline(),target=b.formulas.find(f=>f.tex==='x+1');
      const prose=b.chinese+' 用户草稿';
      await send('draft',{documentUri:snapshot().documentUri,blockId:b.id,baseHash:b.currentHash,text:prose,revision:1});
      const draft=snapshot().blocks.find(x=>x.id===b.id);
      assert.equal(draft.draftKind,'revise');assert.equal(draft.draft,prose);
      await send('formulaEdit',msg(draft,target,'x+4'));
      assert.equal(snapshot().blocks.find(x=>x.id===b.id).draft,prose);
      await send('discard',{documentUri:snapshot().documentUri,blockId:b.id});
      await waitSynced();
      const again=await inline(),pending=await begin(again,again.formulas.find(f=>f.tex==='x+1'),'x+4');
      const start=doc.getText().indexOf('A separate unchanged paragraph.');
      assert.ok(start>=0);
      editor=await vscode.window.showTextDocument(doc,{preview:false});
      await editor.edit(eb=>eb.replace(new vscode.Range(doc.positionAt(start),doc.positionAt(start+'A separate'.length)),'An unrelated'));
      const changed=doc.getText();
      assert.notEqual(changed,original);
      await send('confirm',{documentUri:snapshot().documentUri,blockId:again.id,operationId:pending.proposal.operationId});
      assert.equal(doc.getText(),changed,'stale proposal must not modify source');
      const stale=snapshot().blocks.find(x=>x.id===again.id);
      assert.equal(stale.draft,'x+4');assert.equal(stale.status,'conflict');
    });
    await test('0.2.4 collisions in unchanged source cannot restore, retry or commit by reused formula or slot number',async()=>{
      const text='Read \\href{url}{same} same $x$$y$ same.';
      const fixture=path.join(workspace,'legacy-targets.tex');
      fs.writeFileSync(fixture,text);
      const fileDoc=await vscode.workspace.openTextDocument(vscode.Uri.file(fixture));
      await controller.openDocument(fileDoc,false);await waitSynced();
      const uri=fileDoc.uri.toString(),base=blockFor('Read'),hash=base.currentHash;
      assert.equal(base.formulas.find(f=>f.id==='a6').tex,'x');
      assert.equal(hash,require('node:crypto').createHash('sha256').update(text).digest('hex'));
      const prior={...calls};
      for(const kind of ['formula','revise']){
        const id='legacy-'+kind,d={id,uri,operationType:kind,kind:'paragraph',source:text,sourceStart:0,sourceEnd:text.length,
          baseHash:hash,baseDocumentHash:hash,baseChinese:'旧译',text:kind==='formula'?'y+1':'旧译',revision:1,savedAt:Date.now()};
        // In 0.2.4 the link was opaque. a6 was y and s2 was outside the link.
        if(kind==='formula')d.formulaId='a6';
        else d.preparedResearch={id:'legacy-polish',summary:'Old polish',documentHash:hash,baseHash:hash,start:0,end:text.length,
          changes:[{slotId:'s2',expectedOldText:'same',replacement:'changed'}]};
        controller.store.putDraft(d);
        await controller.reopenForTests();
        const find=()=>snapshot().blocks.find(b=>b.id===id);
        assert.equal(find().status,'conflict');assert.equal(find().unverifiedDraft,true);
        assert.equal(find().draft,d.text);assert.equal(find().draftFormulaId,undefined);assert.ok(!find().proposal);
        const msg={documentUri:uri,blockId:id};
        await send('retry',msg);await send('edit',{...msg,baseHash:hash,text:'replacement',revision:2});
        await send('confirm',{...msg,operationId:'legacy-polish'});
        assert.ok(!find().proposal);assert.equal(fileDoc.getText(),text);
        assert.deepEqual(controller.store.draft(uri,id),d);assert.deepEqual(calls,prior);
        await send('discard',msg);await waitSynced();
      }
      const block=blockFor('Read'),y=block.formulas.find(f=>f.tex==='y');
      const pending=await begin(block,y,'y+1');
      assert.ok(pending.proposal);
      const current=controller.store.draft(uri,block.id);
      assert.ok(current.mapHash&&current.targetHash);
      current.formulaId='a6';
      await controller.reopenForTests();
      const conflict=blockFor('Read');
      assert.equal(conflict.status,'conflict');assert.ok(!conflict.proposal);
      await send('confirm',{documentUri:uri,blockId:conflict.id,operationId:pending.proposal.operationId});
      assert.equal(fileDoc.getText(),text);
    });
  }finally{
    if(controller)await controller.flushPersistence();
    fs.writeFileSync(reportPath,JSON.stringify(report,null,2),'utf8');
  }
  if(report.failures)throw new Error('Formula integration failures: '+report.failures);
}
module.exports={run};
