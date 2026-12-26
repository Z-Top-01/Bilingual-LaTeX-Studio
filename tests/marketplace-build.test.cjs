const test=require('node:test');const assert=require('node:assert/strict');const fs=require('node:fs');const path=require('node:path');
const root=path.resolve(__dirname,'..');const read=p=>fs.readFileSync(path.join(root,p),'utf8').replace(/^\uFEFF/,'');
test('Marketplace manifest has only Studio-native commands and no compatibility build paths',()=>{
 const manifest=JSON.parse(read('package.json')),base=JSON.parse(read('scripts/base-manifest.json'));
 assert.deepEqual(manifest,base);assert.match(manifest.version,/^0\.2\.\d+$/u);assert.equal(manifest.main,'./dist/extension.js');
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
