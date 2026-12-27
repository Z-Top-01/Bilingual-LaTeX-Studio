const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const {createHash,randomUUID}=require('node:crypto');
const vscode=require('vscode');
const delay=ms=>new Promise(r=>setTimeout(r,ms));
const hash=text=>createHash('sha256').update(text,'utf8').digest('hex');
async function until(fn,description,ms=12000){
  const end=Date.now()+ms;let last;
  while(Date.now()<end){try{last=await fn();if(last)return last;}catch(e){last=e;}await delay(75);}
  throw Error('Timed out: '+description+'; '+String(last));
}
async function run(){
  const workspace=process.env.BLS_TEST_WORKSPACE,project=process.env.BLS_TEST_PROJECT,reportPath=process.env.BLS_TEST_REPORT;
  if(!workspace||!project||!reportPath||!path.basename(path.dirname(workspace)).startsWith('bls-vscode-test-'))throw Error('Table integration requires a generated isolated fixture');
  const report={passed:0,failures:0,skipped:0,tests:[],environment:{vscode:vscode.version,mode:'isolated visual-only fixture, zero provider calls, actual VS Code editor and journal'}};
  async function test(name,fn){
    const started=Date.now();try{await fn();report.passed++;report.tests.push({name,status:'PASS',ms:Date.now()-started});console.log('[PASS] '+name);}
    catch(e){report.failures++;report.tests.push({name,status:'FAIL',ms:Date.now()-started,error:e.stack||String(e)});console.error('[FAIL] '+name+' '+String(e));}
  }
  const file=path.join(workspace,'table-transaction.tex');
  const original=[
    '\\documentclass{article}',
    '\\usepackage{booktabs}',
    '\\usepackage{graphicx}',
    '\\begin{document}',
    '\\begin{figure}[t]',
    '\\centering',
    '\\includegraphics[width=.4\\linewidth]{synthetic-placeholder.png}',
    '\\caption{A protected figure caption.}',
    '\\label{fig:synthetic}',
    '\\end{figure}',
    '\\begin{table}[t]',
    '\\centering',
    '\\caption{A protected table caption.}',
    '\\label{tab:synthetic}',
    '\\begin{tabular}{lc}',
    '\\toprule',
    'Method & Score \\\\',
    '\\midrule',
    'Baseline & 12.34 \\\\ % preserve this comment',
    'Other & 99.00 \\\\',
    '\\bottomrule',
    '\\end{tabular}',
    '\\end{table}',
    '\\end{document}',''
  ].join('\r\n');
  let controller,doc,editor;
  const calls={translate:0,revise:0,createProse:0};
  const mock={
    async translate(){calls.translate++;throw Error('Visual-only translation must not invoke model');},
    async revise(){calls.revise++;throw Error('Table transaction must not invoke model');},
    async createProse(){calls.createProse++;throw Error('Table transaction must not invoke model');},
  };
  const noCalls=()=>assert.deepEqual(calls,{translate:0,revise:0,createProse:0});
  const snapshot=()=>controller.snapshot();
  const tableBlock=()=>snapshot().blocks.find(b=>b.kind==='table'&&b.source.includes('\\label{tab:synthetic}'));
  const send=(type,fields={})=>controller.handleMessage({type,...fields});
  function locate(text='12.34',b=tableBlock()){
    if(!b)return undefined;
    for(const table of b.tables??[]){
      for(const row of table.rows??[]){
        const cell=row.cells.find(c=>c.tex.trim()===text);
        if(cell)return {b,table,cell};
      }
    }
  }
  const fields=(b,table,cell,text)=>({documentUri:snapshot().documentUri,blockId:b.id,baseHash:b.currentHash,tableId:table.id,cellId:cell.id,text});
  async function begin(hit,text){
    await send('tableCellEdit',fields(hit.b,hit.table,hit.cell,text));
    return snapshot().blocks.find(x=>x.id===hit.b.id);
  }
  async function reset(){
    editor=await vscode.window.showTextDocument(doc,{preview:false});
    for(const b of snapshot().blocks.filter(b=>b.draft!==undefined))await send('discard',{documentUri:snapshot().documentUri,blockId:b.id});
    if(doc.getText()!==original){
      assert.ok(await editor.edit(eb=>eb.replace(new vscode.Range(doc.positionAt(0),doc.positionAt(doc.getText().length)),original)));
      await doc.save();
    }
    await controller.openDocument(doc,false);
    await until(()=>locate()?.cell.editable,'table target editable');
  }
  try{
    fs.writeFileSync(file,original,'utf8');
    await test('figure/table never translate, visual-only refresh/selection also makes zero provider calls',async()=>{
      const pkg=JSON.parse(fs.readFileSync((process.env.BLS_TEST_MANIFEST||path.join(project,'package.json')),'utf8'));
      const ext=vscode.extensions.getExtension(pkg.publisher+'.'+pkg.name);assert.ok(ext);
      const api=await ext.activate();
      controller=api?.controller||require(path.join(ext.extensionPath,pkg.main)).controllerForTests?.();assert.ok(controller);
      controller.setTestProvider(mock);
      doc=await vscode.workspace.openTextDocument(vscode.Uri.file(file));
      editor=await vscode.window.showTextDocument(doc,{preview:false});
      await controller.openDocument(doc,false);
      assert.equal(doc.eol,vscode.EndOfLine.CRLF);
      const hit=await until(()=>{const v=locate();return v?.cell.editable&&v;},'editable table cells');
      assert.ok(hit.cell.editable);
      assert.equal(hit.b.editable,false);
      assert.equal(hit.b.chinese,hit.b.source);
      const figure=snapshot().blocks.find(b=>b.kind==='figure');assert.ok(figure);assert.equal(figure.editable,false);
      assert.equal(figure.chinese,figure.source);
      assert.equal(snapshot().blocks.filter(b=>b.editable).length,0);
      assert.equal(snapshot().blocks.some(b=>b.kind==='caption'&&b.editable),false);
      await send('refresh');
      await send('retranslate',{documentUri:snapshot().documentUri,blockId:hit.b.id,baseHash:hit.b.currentHash});
      await send('retranslate',{documentUri:snapshot().documentUri,blockId:figure.id,baseHash:figure.currentHash});
      await delay(1200);noCalls();
    });
    if(!controller||!doc)throw Error('Missing isolated controller');
    await test('cell review explicit in confirmation mode; draft restores, idempotent confirm and exact one Undo',async()=>{
      await reset();const hit=locate();
      assert.equal((await Promise.resolve(controller.snapshot())).mode,'confirm','startup must require explicit confirmation');
      const pending=await begin(hit,'56.78');
      assert.equal(doc.getText(),original);
      assert.equal(pending.status,'review');assert.equal(pending.draftKind,'table');
      assert.equal(pending.draftTableId,hit.table.id);assert.equal(pending.draftCellId,hit.cell.id);
      assert.equal(pending.draft,'56.78');assert.equal(pending.proposal.operationType,'table');
      const stored=controller.store.draft(snapshot().documentUri,hit.b.id);
      assert.equal(stored.tableId,hit.table.id);assert.equal(stored.cellId,hit.cell.id);
      await controller.flushPersistence();await controller.reopenForTests();
      const restored=tableBlock();assert.equal(restored.draft,'56.78');assert.equal(restored.proposal.operationType,'table');
      const op=restored.proposal.operationId;
      const target=locate('12.34',restored);
      await begin(target,'56.78');
      assert.equal(tableBlock().proposal.operationId,op);
      // Different cell cannot replace the protected outstanding draft.
      const other=locate('99.00',restored);assert.equal(other.cell.editable,false);
      await begin(other,'66.00');assert.equal(tableBlock().draft,'56.78');
      await send('confirm',{documentUri:snapshot().documentUri,blockId:restored.id,operationId:op});
      const expected=original.replace('12.34','56.78');
      assert.equal(doc.getText(),expected,'only exact cell bytes change');
      assert.equal(tableBlock().status,'readonly');assert.equal(tableBlock().chinese,tableBlock().source);
      assert.equal(tableBlock().draft,undefined);assert.equal(controller.store.operation(op).status,'applied');
      await controller.reopenForTests();
      await send('confirm',{documentUri:snapshot().documentUri,blockId:restored.id,operationId:op});
      assert.equal(doc.getText(),expected,'lost ACK replay is harmless');
      await vscode.window.showTextDocument(doc,{preview:false});
      await vscode.commands.executeCommand('undo');
      await until(()=>doc.getText()===original,'exact one Undo');await doc.save();
      await delay(1200);noCalls();
    });
    await test('unsafe structural text rejected, draft preserved, correction/discard local only',async()=>{
      await reset();const hit=locate();
      const bad=await begin(hit,'\\input{outside}');
      assert.equal(bad.status,'failed');assert.equal(bad.draft,'\\input{outside}');assert.equal(bad.proposal,undefined);
      assert.equal(doc.getText(),original);
      const unsafe=await begin(locate('12.34',bad),'1 & 2');
      assert.equal(unsafe.status,'failed');assert.equal(unsafe.proposal,undefined);
      const corrected=await begin(locate('12.34',unsafe),'88.88');assert.equal(corrected.status,'review');
      await send('discard',{documentUri:snapshot().documentUri,blockId:corrected.id});
      assert.equal(tableBlock().draft,undefined);assert.equal(tableBlock().status,'readonly');
      assert.equal(tableBlock().chinese,tableBlock().source);assert.equal(doc.getText(),original);noCalls();
    });
    await test('unrelated source change rejects stale complete-document review without losing cell draft',async()=>{
      await reset();const hit=locate();const pending=await begin(hit,'77.77');
      const start=doc.getText().indexOf('fig:synthetic');assert.ok(start>=0);
      editor=await vscode.window.showTextDocument(doc,{preview:false});
      assert.ok(await editor.edit(eb=>eb.replace(new vscode.Range(doc.positionAt(start),doc.positionAt(start+'fig:synthetic'.length)),'fig:changed')));
      const changed=doc.getText();
      await send('confirm',{documentUri:snapshot().documentUri,blockId:pending.id,operationId:pending.proposal.operationId});
      assert.equal(doc.getText(),changed);assert.equal(tableBlock().status,'conflict');assert.equal(tableBlock().draft,'77.77');
      await delay(1200);noCalls();
    });
    await test('pre-upgrade caption draft survives as protected conflict, not silently translated or discarded',async()=>{
      await reset();const caption='\\caption{A protected table caption.}';
      const start=original.indexOf(caption),id=randomUUID();
      controller.store.putDraft({operationType:'revise',uri:snapshot().documentUri,id,kind:'caption',source:caption,
        sourceStart:start,sourceEnd:start+caption.length,baseHash:hash(caption),baseDocumentHash:hash(original),
        baseChinese:'old caption translation',text:'author unsaved caption draft',revision:1,savedAt:Date.now()});
      await controller.flushPersistence();await controller.reopenForTests();
      const orphan=snapshot().blocks.find(b=>b.draft==='author unsaved caption draft'&&b.status==='conflict');assert.ok(orphan);
      // Legacy identity may not be used as a live row ID: unverified orphan
      // rows receive a fresh UI identity, while the persisted draft keeps its ID.
      assert.equal(orphan.draft,'author unsaved caption draft');assert.equal(orphan.editable,false);
      assert.equal(controller.store.draft(snapshot().documentUri,id)?.text,'author unsaved caption draft');
      await send('retry',{documentUri:snapshot().documentUri,blockId:orphan.id});
      assert.equal(snapshot().blocks.find(b=>b.id===orphan.id).draft,'author unsaved caption draft');
      assert.equal(controller.store.draft(snapshot().documentUri,id)?.text,'author unsaved caption draft');
      assert.equal(doc.getText(),original);noCalls();
    });
  }finally{
    if(controller)await controller.flushPersistence();
    fs.writeFileSync(reportPath,JSON.stringify(report,null,2),'utf8');
  }
  if(report.failures)throw Error('Table integration failures: '+report.failures);
}
module.exports={run};
