const test=require('node:test');const assert=require('node:assert/strict');const fs=require('node:fs');const path=require('node:path');
const root=path.resolve(__dirname,'..');const read=p=>fs.readFileSync(path.join(root,p),'utf8').replace(/^\uFEFF/,'');
test('Marketplace manifest has only Studio-native commands and no compatibility build paths',()=>{
 const manifest=JSON.parse(read('package.json')),base=JSON.parse(read('scripts/base-manifest.json'));
 const lock=JSON.parse(read('package-lock.json'));
 assert.deepEqual(manifest,base);assert.match(manifest.version,/^0\.(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)$/u);assert.equal(lock.version,manifest.version);assert.equal(lock.packages[''].version,manifest.version);assert.equal(manifest.main,'./dist/extension.js');
 assert.ok(manifest.contributes.commands.every(x=>x.command.startsWith('bilingualStudio.')&&!x.command.startsWith('bilingualStudio.legacy.')));
 assert.doesNotMatch(JSON.stringify(manifest),/bilingualStudio\.legacy\.|legacy:import|build:legacy|recover-legacy/u);
 assert.match(read('.vscodeignore'),/^legacy\/\*\*$/m);assert.doesNotMatch(read('scripts/build.cjs'),/execFileSync\([^\n]*recover-legacy|legacy\/recovered/u);
});
test('Studio host has no compatibility runtime entry or local resource root',()=>{
 assert.doesNotMatch(read('src/extension.ts'),/legacy|PaperMirror/u);
 assert.doesNotMatch(read('src/host/controller.ts'),/extensionUri,\s*['"]legacy['"]/u);
 assert.doesNotMatch(read('src/webview.ts'),/resource\(['"]legacy['"]|extensionUri,\s*['"]legacy['"]/u);
 assert.doesNotMatch(read('dist/extension.js'),/require\s*\(["'][^"']*legacy\/dist\/extension|bilingualStudio\.legacy\./u);
 for(const obsolete of ['scripts/import-legacy.cjs','scripts/recover-legacy-build.cjs','scripts/recover-legacy.py','tests/legacy-baseline.test.cjs'])assert.equal(fs.existsSync(path.join(root,obsolete)),false);
});
test('Production build cannot enable instrumentation via environment flags',()=>{
 const build=read('scripts/build.cjs');assert.match(build,/define:\{__BLS_TEST_BUILD__:testBuild\?'true':'false'\}/u);assert.doesNotMatch(build,/process\.env\.BLS_TEST_BUILD/u);assert.match(build,/testManifest\.publisher='bls-test-only'/u);assert.match(build,/testManifest\.name='bilingual-latex-studio-test-only'/u);
 assert.doesNotMatch(read('dist/extension.js'),/BLS_TEST_(?:WORKSPACE|REPORT|PROJECT)/u);const manifest=JSON.parse(read('package.json'));assert.equal(manifest.scripts['vscode:prepublish'],'npm run build');
});

// Synthetic package roots only. No operation here writes the user's real
// node_modules or build output. The junction fixture proves both lexical and
// canonical metafile paths map to the identical lock key.
const os=require('node:os');
const esbuild=require('esbuild');
const {verifyBundledDependencies,validIntegrity}=require('../scripts/build.cjs');
const fakeIntegrity='sha512-'+Buffer.alloc(64,7).toString('base64');
function withDependencyFixture(fn){
 const base=fs.realpathSync(os.tmpdir()),dir=fs.mkdtempSync(path.join(base,'bls-build-deps-'));
 try{fn(dir);}finally{const resolved=fs.realpathSync(dir);if(path.dirname(resolved)===base&&path.basename(resolved).startsWith('bls-build-deps-'))fs.rmSync(resolved,{recursive:true,force:true});}
}
function syntheticProject(dir){
 fs.mkdirSync(path.join(dir,'src'),{recursive:true});fs.writeFileSync(path.join(dir,'src','entry.js'),'import value from "@sample/pkg"; console.log(value);');
 const pkgDir=path.join(dir,'node_modules','@sample','pkg');fs.mkdirSync(pkgDir,{recursive:true});
 fs.writeFileSync(path.join(pkgDir,'package.json'),JSON.stringify({name:'@sample/pkg',version:'1.2.3',license:'MIT',main:'index.js'}));
 fs.writeFileSync(path.join(pkgDir,'index.js'),'module.exports = 17;');
 return {pkgDir,lock:{packages:{'node_modules/@sample/pkg':{version:'1.2.3',license:'MIT',integrity:fakeIntegrity}}}};
}
function syntheticBuild(project){return esbuild.buildSync({absWorkingDir:project,preserveSymlinks:true,entryPoints:['src/entry.js'],bundle:true,platform:'node',format:'cjs',write:false,metafile:true,logLevel:'silent'});}
test('bundle dependency lock verification supports physical and rooted node_modules junction paths',()=>withDependencyFixture(dir=>{
 const physical=path.join(dir,'physical'),linked=path.join(dir,'linked'),{pkgDir,lock}=syntheticProject(physical);
 fs.mkdirSync(path.join(linked,'src'),{recursive:true});fs.copyFileSync(path.join(physical,'src','entry.js'),path.join(linked,'src','entry.js'));
 fs.symlinkSync(path.join(physical,'node_modules'),path.join(linked,'node_modules'),process.platform==='win32'?'junction':'dir');
 const one=syntheticBuild(physical),two=syntheticBuild(linked);
 assert.deepEqual(verifyBundledDependencies(physical,Object.keys(one.metafile.inputs),lock).included,['node_modules/@sample/pkg']);
 assert.deepEqual(verifyBundledDependencies(linked,Object.keys(two.metafile.inputs),lock).included,['node_modules/@sample/pkg']);
 assert.deepEqual(verifyBundledDependencies(linked,['src/entry.js',path.join(pkgDir,'index.js')],lock).included,['node_modules/@sample/pkg']);
 assert.equal(Buffer.compare(one.outputFiles[0].contents,two.outputFiles[0].contents),0,'root junction must not expose an absolute module label');
 assert.ok(!two.outputFiles[0].text.includes(physical.replaceAll('\\','/')));
 assert.equal(validIntegrity(fakeIntegrity),true);assert.equal(validIntegrity('sha512-AAAA'),false);
}));
test('bundle dependency verification rejects incorrect lock, external files and nested dependency redirects',()=>withDependencyFixture(dir=>{
 const project=path.join(dir,'project'),{pkgDir,lock}=syntheticProject(project),input=['src/entry.js','node_modules/@sample/pkg/index.js'];
 const bad=structuredClone(lock);bad.packages['node_modules/@sample/pkg'].version='9.9.9';assert.throws(()=>verifyBundledDependencies(project,input,bad),/differs from lockfile/);
 const unsigned=structuredClone(lock);delete unsigned.packages['node_modules/@sample/pkg'].integrity;assert.throws(()=>verifyBundledDependencies(project,input,unsigned),/differs from lockfile/);
 const outside=path.join(dir,'outside.js');fs.writeFileSync(outside,'module.exports = 0;');assert.throws(()=>verifyBundledDependencies(project,[outside],lock),/outside this checkout/);
 const alias=path.join(project,'node_modules','redirect');fs.symlinkSync(pkgDir,alias,process.platform==='win32'?'junction':'dir');
 assert.throws(()=>verifyBundledDependencies(project,['node_modules/redirect/index.js'],lock),/Nested node_modules link or alias/);
 const escape=path.join(project,'node_modules','escape');fs.symlinkSync(dir,escape,process.platform==='win32'?'junction':'dir');
 assert.throws(()=>verifyBundledDependencies(project,['node_modules/escape/outside.js'],lock),/outside this checkout/);
}));
