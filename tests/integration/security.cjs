const assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),vscode=require('vscode');
async function run(){
  const report={passed:0,failures:0,skipped:0,tests:[],environment:{vscode:vscode.version,mode:'isolated normal installed activation without test markers'}};
  const file=process.env.BLS_SECURITY_REPORT;
  try{
    assert.ok(!Object.keys(process.env).some(k=>k.startsWith('BLS_TEST_')),'normal activation must not have test marker variables');
    const pkg=JSON.parse(fs.readFileSync(path.join(process.env.BLS_SECURITY_PROJECT,'package.json'),'utf8'));
    const ext=vscode.extensions.getExtension(pkg.publisher+'.'+pkg.name);
    assert.ok(ext,'installed plugin missing');
    assert.notEqual(path.resolve(ext.extensionPath).toLowerCase(),path.resolve(process.env.BLS_SECURITY_PROJECT).toLowerCase());
    const api=await ext.activate();
    assert.ok(!api?.controller,'normal activation must not expose controller');
    const entry=require(path.join(ext.extensionPath,pkg.main));
    assert.equal(entry.controllerForTests?.(),undefined,'normal module must not expose controllerForTests');
    const commands=await vscode.commands.getCommands();
    assert.ok(commands.includes('bilingualStudio.open'),'normal mode commands unavailable');
    report.passed=1;report.tests.push({name:'normal installed activation hides test-only write controller while retaining public commands',status:'PASS'});
    console.log('[PASS] normal installed activation hides test controller, retains public commands');
  }catch(error){report.failures=1;report.tests.push({name:'normal installed controller isolation',status:'FAIL',error:error.stack||String(error)});console.error(error);}
  finally{fs.writeFileSync(file,JSON.stringify(report,null,2));}
  if(report.failures)throw Error('Normal-mode security smoke failed');
}
module.exports={run};
