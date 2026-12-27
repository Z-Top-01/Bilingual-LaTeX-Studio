const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawn, spawnSync } = require('node:child_process');
const project = path.resolve(__dirname, '..');
if(process.env.BLS_GENERIC_STRESS_TRANSLATION_ONLY==='1'&&!fs.existsSync(path.join(project,'tests','integration','generic-stress-translation.cjs')))throw Error('The optional private generic stress test is not included in the public repository. Run BLS_SMART_MACRO_ONLY=1 or BLS_COMPATIBILITY_MATRIX_ONLY=1 for public synthetic coverage.');
if(process.env.BLS_R22_ONLY==='1'&&!fs.existsSync(path.join(project,'tests','integration','r22.cjs')))throw Error('The private manuscript integration test is not part of the public checkout. Use a synthetic integration suite instead.');
const roots = [
  process.env.BLS_CODE_EXE,
  'C:/Program Files/Microsoft VS Code/Code.exe',
  path.join(process.env.LOCALAPPDATA || '', 'Programs/Microsoft VS Code/Code.exe')
].filter(Boolean);
const exe = roots.find(p => fs.existsSync(p));
if (!exe) throw new Error('Set BLS_CODE_EXE to the installed VS Code desktop executable');
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bls-vscode-test-'));
const workspace = path.join(dir, 'workspace');
fs.cpSync(path.join(project, 'fixtures', 'paper'), workspace, { recursive: true });
const ud = path.join(dir, 'user-data');
const ed = path.join(dir, 'extensions');
fs.mkdirSync(path.join(ud, 'User'), {recursive: true});
fs.mkdirSync(ed, {recursive: true});
fs.writeFileSync(path.join(ud, 'User', 'settings.json'), JSON.stringify({
  'security.workspace.trust.enabled': false,
  'telemetry.telemetryLevel': 'off',
  'update.mode': 'none',
  'extensions.autoUpdate': false,
  'extensions.autoCheckUpdates': false,
  'window.restoreWindows': 'none',
  'workbench.startupEditor': 'none',
  'chat.disableAIFeatures': true,
  'files.autoSave': 'off',
  'workbench.editor.enablePreview': false
}, null, 2));
const report = path.join(dir,'result.json');
const log = path.join(dir,'code.log');
let developmentPath = project;
const vsix=process.env.BLS_TEST_VSIX;
const testManifest=process.env.BLS_TEST_MANIFEST||(vsix&&/-TEST-ONLY\.vsix$/i.test(vsix)?path.join(project,'.test-runtime','marketplace-test-extension','package.json'):undefined);
if(testManifest&&!fs.existsSync(testManifest))throw Error('Missing test-only manifest; set BLS_TEST_MANIFEST');
const securityOnly=process.env.BLS_SECURITY_ONLY==='1';
const toolbarOnly=process.env.BLS_TOOLBAR_ONLY==='1';
const settingsOnly=process.env.BLS_SETTINGS_ONLY==='1';
const formulaOnly=process.env.BLS_FORMULA_ONLY==='1';
const readingOnly=process.env.BLS_READING_ONLY==='1';
const memoryOnly=process.env.BLS_MEMORY_ONLY==='1';
const tableOnly=process.env.BLS_TABLE_ONLY==='1';
const visualOnly=process.env.BLS_VISUAL_ONLY==='1';
const commentsOnly=process.env.BLS_COMMENTS_ONLY==='1';
const journalOnly=process.env.BLS_JOURNAL_ONLY==='1';
const concurrencyOnly=process.env.BLS_CONCURRENCY_ONLY==='1';
const r22Only=process.env.BLS_R22_ONLY==='1';
const mixedOnly=process.env.BLS_MIXED_ONLY==='1';
const researchOnly=process.env.BLS_RESEARCH_ONLY==='1';
const consentOnly=process.env.BLS_CONSENT_ONLY==='1';
const segmentRecoveryOnly=process.env.BLS_SEGMENT_RECOVERY_ONLY==='1';
const wileyOnly=process.env.BLS_WILEY_ONLY==='1';
const regionsOnly=process.env.BLS_REGIONS_ONLY==='1';
const mathMacrosOnly=process.env.BLS_MATH_MACROS_ONLY==='1';
const mathConditionalOnly=process.env.BLS_MATH_CONDITIONAL_ONLY==='1';
const macroWorkbenchOnly=process.env.BLS_MACRO_WORKBENCH_ONLY==='1';
const macroTranslationOnly=process.env.BLS_MACRO_TRANSLATION_ONLY==='1';
const directionOnly=process.env.BLS_DIRECTION_ONLY==='1';
const macroDisplayOnly=process.env.BLS_MACRO_DISPLAY_ONLY==='1';
const preambleVisibilityOnly=process.env.BLS_PREAMBLE_VISIBILITY_ONLY==='1';
const smartMacroOnly=process.env.BLS_SMART_MACRO_ONLY==='1';
  const compatibilityMatrixOnly=process.env.BLS_COMPATIBILITY_MATRIX_ONLY==='1';
  const genericStressTranslationOnly=process.env.BLS_GENERIC_STRESS_TRANSLATION_ONLY==='1';
  const pairedJournalReaderOnly=process.env.BLS_PAIRED_JOURNAL_READER_ONLY==='1';
  if(pairedJournalReaderOnly&&!testManifest)throw Error('Use isolated TEST-ONLY VSIX for paired reader');
  if(genericStressTranslationOnly&&!testManifest)throw Error('Use isolated TEST-ONLY VSIX for generic stress translation');
  if(compatibilityMatrixOnly&&!testManifest)throw Error('Use isolated TEST-ONLY VSIX for compatibility matrix');
const smartClassificationOnly=process.env.BLS_SMART_CLASSIFICATION_ONLY==='1';
if(smartClassificationOnly&&!testManifest)throw Error('Use isolated TEST-ONLY VSIX for smart classification regression');
if(smartMacroOnly&&!testManifest)throw Error('Use isolated TEST-ONLY VSIX for smart macro regression');
if(preambleVisibilityOnly&&!testManifest)throw Error('Use isolated TEST-ONLY VSIX for preamble visibility regression');
if(macroDisplayOnly&&!testManifest)throw Error('Use isolated TEST-ONLY VSIX for macro display regression');
if(directionOnly&&!testManifest)throw Error('Use isolated TEST-ONLY VSIX for direction regression');
if(macroTranslationOnly&&!testManifest)throw Error('Use isolated TEST-ONLY VSIX for macro translation regression');
if(macroWorkbenchOnly&&!testManifest)throw Error('Use isolated TEST-ONLY VSIX for macro workbench regression');
if(mathConditionalOnly&&!testManifest)throw Error('Use isolated TEST-ONLY VSIX for conditional math regression');
if(mathMacrosOnly&&!testManifest)throw Error('Use isolated TEST-ONLY VSIX for math macros regression');
if(regionsOnly&&!testManifest)throw Error('Use isolated TEST-ONLY VSIX for typed-region regression');
if(wileyOnly&&!testManifest)throw Error('Use the isolated TEST-ONLY VSIX for Wiley-like synthetic regression');
if(segmentRecoveryOnly&&!testManifest)throw Error('Use the isolated TEST-ONLY VSIX for segment recovery regression');
if(consentOnly&&!testManifest)throw Error('Use the isolated TEST-ONLY VSIX for consent regression');
if(researchOnly&&!vsix)throw Error('Set BLS_TEST_VSIX for research workflow test');
if(mixedOnly&&!vsix)throw Error('Set BLS_TEST_VSIX for mixed edit test');
if(settingsOnly&&!vsix)throw Error('Set BLS_TEST_VSIX for settings integration test');
if(toolbarOnly&&!vsix)throw Error('Set BLS_TEST_VSIX for toolbar integration test');
if(securityOnly&&!vsix)throw Error('Set BLS_TEST_VSIX for normal installed security smoke');
if(formulaOnly&&!vsix)throw Error('Set BLS_TEST_VSIX for formula integration test');
if(readingOnly&&!vsix)throw Error('Set BLS_TEST_VSIX for reading integration test');
if(memoryOnly&&!vsix)throw Error('Set BLS_TEST_VSIX for translation memory integration test');
if(tableOnly&&!vsix)throw Error('Set BLS_TEST_VSIX for table integration test');
if(visualOnly&&!vsix)throw Error('Set BLS_TEST_VSIX for visual integration test');
if(commentsOnly&&!vsix)throw Error('Set BLS_TEST_VSIX for comments integration test');
if(journalOnly&&!vsix)throw Error('Set BLS_TEST_VSIX for journal integration test');
if(concurrencyOnly&&!vsix)throw Error('Set BLS_TEST_VSIX for concurrency integration test');
if(r22Only&&!vsix)throw Error('Set BLS_TEST_VSIX for R22 integration test');
if(vsix){
  if(!fs.existsSync(vsix))throw Error('Cannot find VSIX '+vsix);
  // Call VS Code's own CLI through Code.exe + bundled cli.js (not the user's personal profile).
  const versionDir=fs.readdirSync(path.dirname(exe)).map(n=>path.join(path.dirname(exe),n)).find(n=>fs.existsSync(path.join(n,'resources','app','out','cli.js')));
  const cli=versionDir?path.join(versionDir,'resources','app','out','cli.js'):path.join(path.dirname(exe),'resources','app','out','cli.js');
  if(!fs.existsSync(cli))throw Error('Unable to find installed VS Code CLI');
  const installed=spawnSync(exe,[cli,'--user-data-dir='+ud,'--extensions-dir='+ed,'--install-extension',path.resolve(vsix),'--force'],{
    env:{...process.env,ELECTRON_RUN_AS_NODE:'1'},encoding:'utf8',timeout:90000,windowsHide:true
  });
  console.log('Isolated VSIX install:',installed.stdout||'',installed.stderr||'');
  if(installed.error||installed.status!==0)throw installed.error||Error('VSIX install exited '+installed.status);
  developmentPath=path.join(dir,'integration-test-driver');
  fs.mkdirSync(developmentPath);
  fs.writeFileSync(path.join(developmentPath,'package.json'),JSON.stringify({
    name:'bls-integration-test-driver',publisher:'local-test-driver',displayName:'BLS Integration Test Driver',version:'0.0.1',
    engines:{vscode:'^1.90.0'},main:'extension.cjs',activationEvents:[]
  }));
  fs.writeFileSync(path.join(developmentPath,'extension.cjs'),'exports.activate=function(){};');
}
const args = [
  workspace,
  '--new-window', ...(vsix?[]:['--disable-extensions']), '--disable-extension=github.copilot-chat', '--skip-welcome',
  '--skip-release-notes', '--disable-workspace-trust',
  '--user-data-dir=' + ud, '--extensions-dir=' + ed,
  '--extensionDevelopmentPath=' + developmentPath,
  '--extensionTestsPath=' + path.join(project,'tests','integration',securityOnly?'security.cjs':toolbarOnly?'toolbar.cjs':settingsOnly?'settings.cjs':formulaOnly?'formula.cjs':readingOnly?'reading.cjs':memoryOnly?'memory.cjs':tableOnly?'table.cjs':visualOnly?'visual.cjs':commentsOnly?'comments.cjs':journalOnly?'journal.cjs':concurrencyOnly?'concurrency.cjs':r22Only?'r22.cjs':mixedOnly?'mixed.cjs':researchOnly?'research.cjs':consentOnly?'consent.cjs':segmentRecoveryOnly?'segment-recovery.cjs':wileyOnly?'wiley.cjs':regionsOnly?'regions.cjs':mathMacrosOnly?'math-macros.cjs':mathConditionalOnly?'math-conditional.cjs':macroWorkbenchOnly?'macro-workbench.cjs':macroTranslationOnly?'macro-translation.cjs':directionOnly?'direction.cjs':macroDisplayOnly?'macro-display.cjs':preambleVisibilityOnly?'preamble-visibility.cjs':pairedJournalReaderOnly?'paired-journal-reader.cjs':genericStressTranslationOnly?'generic-stress-translation.cjs':compatibilityMatrixOnly?'compatibility-matrix.cjs':smartMacroOnly?'smart-macro.cjs':smartClassificationOnly?'smart-classification.cjs':'run.cjs')
];
let cdpPort;
if(toolbarOnly||settingsOnly||readingOnly||visualOnly||commentsOnly||journalOnly||r22Only||mixedOnly||researchOnly||wileyOnly||mathMacrosOnly||mathConditionalOnly||macroWorkbenchOnly||macroTranslationOnly||directionOnly||macroDisplayOnly||preambleVisibilityOnly||smartMacroOnly||smartClassificationOnly||compatibilityMatrixOnly||genericStressTranslationOnly||pairedJournalReaderOnly){
  const p=spawnSync(process.execPath,['-e',"const s=require('node:net').createServer();s.listen(0,'127.0.0.1',()=>{console.log(s.address().port);s.close()})"],{encoding:'utf8',windowsHide:true,timeout:5000});
  cdpPort=Number(String(p.stdout).trim());
  if(!Number.isInteger(cdpPort)||cdpPort<1024)throw Error('Failed to obtain isolated DevTools test port');
  args.push('--remote-debugging-address=127.0.0.1','--remote-debugging-port='+cdpPort);
}
console.log('Isolated VS Code test root: ' + dir);
const logStream = fs.createWriteStream(log);
const childEnvironment={...process.env,BLS_TEST_WORKSPACE:workspace,BLS_TEST_REPORT:report,
  BLS_TEST_PROJECT:project,BLS_TEST_INSTALLED:vsix?'1':'0',BLS_TEST_FLOATING:process.env.BLS_TEST_FLOATING||'0'};
if(toolbarOnly||settingsOnly||readingOnly||visualOnly||commentsOnly||journalOnly||r22Only||mixedOnly||researchOnly||wileyOnly||mathMacrosOnly||mathConditionalOnly||macroWorkbenchOnly||macroTranslationOnly||directionOnly||macroDisplayOnly||preambleVisibilityOnly||smartMacroOnly||smartClassificationOnly||compatibilityMatrixOnly||genericStressTranslationOnly||pairedJournalReaderOnly)childEnvironment.BLS_TEST_CDP_PORT=String(cdpPort);
if(testManifest)childEnvironment.BLS_TEST_MANIFEST=testManifest;
if(securityOnly){
  if(testManifest)throw Error('Security smoke must use production VSIX, not test-only artifact');
  for(const name of Object.keys(childEnvironment))if(name.startsWith('BLS_TEST_'))delete childEnvironment[name];
  childEnvironment.BLS_SECURITY_REPORT=report;
  childEnvironment.BLS_SECURITY_PROJECT=project;
  childEnvironment.BLS_SECURITY_TEMP=dir;
}
const child = spawn(exe,args,{
  env:childEnvironment,
  cwd:project, windowsHide:true, stdio:['ignore','pipe','pipe']
});
child.stdout.on('data', c=> {logStream.write(c);process.stdout.write(c)});
child.stderr.on('data', c=> {logStream.write(c);process.stderr.write(c)});
const timer = setTimeout(()=>{
  console.error('VS Code integration timed out (isolated test process PID ' + child.pid + '). Logs: '+log);
  // Kill only the launched isolated VS Code process, never unrelated editors.
  child.kill();
  process.exitCode=1;
},r22Only||researchOnly?300000:150000);
child.on('error', err=>{clearTimeout(timer);console.error(err);process.exitCode=1});
child.on('exit', (code, signal)=>{
  clearTimeout(timer);
  logStream.end();
  console.log('VS Code process exited',code,signal);
  if (fs.existsSync(report)) {
    const result = JSON.parse(fs.readFileSync(report,'utf8'));
    console.log(JSON.stringify(result,null,2));
    if (result.failures || code !== 0) process.exitCode=1;
  } else { console.error('Integration report not generated: '+report);process.exitCode=1; }
  console.log('Evidence retained: ' + dir);
});
