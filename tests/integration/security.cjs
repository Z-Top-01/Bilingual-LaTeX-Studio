const assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),vscode=require('vscode');
async function run(){
  const report={passed:0,failures:0,skipped:0,tests:[],environment:{vscode:vscode.version,mode:'isolated normal installed activation without test markers'}};
  const file=process.env.BLS_SECURITY_REPORT;
  try{
    assert.ok(!Object.keys(process.env).some(k=>k.startsWith('BLS_TEST_')),'normal activation must not have test marker variables');
    const pkg=JSON.parse(fs.readFileSync(path.join(process.env.BLS_SECURITY_PROJECT,'package.json'),'utf8'));
    const ext=vscode.extensions.getExtension(pkg.publisher+'.'+pkg.name);
    assert.ok(ext,'installed plugin missing');const id=pkg.publisher+'.'+pkg.name;assert.equal(id.toLowerCase(),'z-top-01.bilingual-latex-studio','unexpected production Marketplace identity');assert.notEqual(id,'local-research.bilingual-latex-studio','Marketplace publisher must be independent of prior local build');assert.equal(vscode.extensions.getExtension('local-research.bilingual-latex-studio'),undefined);assert.equal(vscode.extensions.getExtension('papermirror.papermirror-vscode'),undefined);assert.ok(!fs.existsSync(path.join(ext.extensionPath,'legacy')),'Legacy assets present in Marketplace release');assert.ok(!JSON.stringify(pkg.contributes).includes('bilingualStudio.legacy.'),'Legacy manifest contribution present');report.environment.extensionId=id;report.environment.independentPublisher=true;
    assert.notEqual(path.resolve(ext.extensionPath).toLowerCase(),path.resolve(process.env.BLS_SECURITY_PROJECT).toLowerCase());
    const api=await ext.activate();
    assert.ok(!api?.controller,'normal activation must not expose controller');
    const entry=require(path.join(ext.extensionPath,pkg.main));
    assert.equal(entry.controllerForTests?.(),undefined,'normal module must not expose controllerForTests');
    const commands=await vscode.commands.getCommands();
    assert.ok(commands.includes('bilingualStudio.open'),'normal mode commands unavailable');assert.ok(!commands.some(c=>c.startsWith('bilingualStudio.legacy.')||c.startsWith('paperMirror.')),'Legacy commands registered unexpectedly');
    assert.equal(vscode.workspace.getConfiguration('bilingualStudio').get('providerMode'),'mock','normal isolated activation must default to local mock');
    const root=vscode.workspace.workspaceFolders?.[0]?.uri;assert.ok(root);const doc=await vscode.workspace.openTextDocument(vscode.Uri.joinPath(root,'main.tex'));await vscode.window.showTextDocument(doc,{preview:false});await vscode.commands.executeCommand('bilingualStudio.open',doc.uri);
    const until=Date.now()+15000;let tab;while(Date.now()<until&&!tab){tab=vscode.window.tabGroups.all.flatMap(g=>g.tabs).find(t=>t.input instanceof vscode.TabInputWebview&&String(t.input.viewType).includes('bilingualStudio'));if(!tab)await new Promise(r=>setTimeout(r,100));}assert.ok(tab,'normal production native mirror did not open');
    const storage=path.join(process.env.BLS_SECURITY_TEMP,'user-data','User','globalStorage');const expected=path.join(storage,id.toLowerCase());const old=path.join(storage,'local-research.bilingual-latex-studio');const untilStorage=Date.now()+5000;while(Date.now()<untilStorage&&!fs.existsSync(expected))await new Promise(r=>setTimeout(r,100));assert.ok(fs.existsSync(expected),'production extension global storage not found under independent namespace');assert.ok(!fs.existsSync(old),'old local extension storage appeared');assert.ok(!fs.existsSync(path.join(storage,'papermirror.papermirror-vscode')),'old PaperMirror storage appeared');report.environment.actualMirrorOpened=true;report.environment.independentStorage=true;
    report.passed=1;report.tests.push({name:'normal installed activation hides test-only write controller while retaining public commands',status:'PASS'});
    console.log('[PASS] normal installed activation hides test controller, retains public commands');
  }catch(error){report.failures=1;report.tests.push({name:'normal installed controller isolation',status:'FAIL',error:error.stack||String(error)});console.error(error);}
  finally{fs.writeFileSync(file,JSON.stringify(report,null,2));}
  if(report.failures)throw Error('Normal-mode security smoke failed');
}
module.exports={run};
