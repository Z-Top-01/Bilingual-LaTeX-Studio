const fs=require('node:fs');
const path=require('node:path');
const esbuild=require('esbuild');
const root=path.resolve(__dirname,'..');
const readJson=f=>JSON.parse(fs.readFileSync(f,'utf8').replace(/^\uFEFF/,''));
const manifest=readJson(path.join(__dirname,'base-manifest.json'));
const publishedManifest=readJson(path.join(root,'package.json'));
const args=process.argv.slice(2),testBuild=args.length===1&&args[0]==='--test-build';
if(args.length&&!testBuild)throw Error('Only --test-build is accepted; default is the production build');
// Both are intentionally checked in; no dynamic merger or silent publisher/dependency reset.
if(JSON.stringify(manifest)!==JSON.stringify(publishedManifest))throw Error('package.json and scripts/base-manifest.json must match exactly');
if(/bilingualStudio\.legacy\.|legacy:import|build:legacy|recover-legacy/u.test(JSON.stringify(manifest)))throw Error('Historical compatibility contributions are not allowed in the Marketplace manifest');
// Formula rendering uses independently sourced and locally bundled MathJax only.
// An incomplete build must fail, not silently reimport a third-party extension.
const vendorRoot=path.join(root,'media','vendor');
for(const file of ['mathjax/tex-svg-nofont.js','mathjax/package.json','mathjax/LICENSE','mathjax-tex-font/package.json','mathjax-tex-font/svg.js']){
 if(!fs.existsSync(path.join(vendorRoot,file)))throw Error('Missing independently sourced MathJax asset: '+file);
}
require('node:child_process').execFileSync(process.execPath,[path.join(__dirname,'vendor-mathjax.cjs'),'--verify'],{cwd:root,stdio:'inherit'});
// Production never consumes an environment flag to enable test hooks. Even explicitly
// requesting --test-build writes to a separate ignored directory with a distinct ID.
let target=root;
if(testBuild){
 const parent=path.join(root,'.test-runtime');fs.mkdirSync(parent,{recursive:true});
 const actualParent=fs.realpathSync(parent);if(path.relative(fs.realpathSync(root),actualParent)!=='.test-runtime')throw Error('Unexpected test-runtime directory');
 target=path.join(actualParent,'marketplace-test-extension');
 if(fs.existsSync(target)){
  const stat=fs.lstatSync(target);if(!stat.isDirectory()||stat.isSymbolicLink()||path.relative(actualParent,fs.realpathSync(target))!=='marketplace-test-extension')throw Error('Unexpected test extension path');
  fs.rmSync(target,{recursive:true,force:true});
 }
 fs.mkdirSync(target);
 const testManifest=structuredClone(manifest);testManifest.publisher='bls-test-only';testManifest.name='bilingual-latex-studio-test-only';testManifest.displayName='[TEST ONLY] Bilingual LaTeX Studio';testManifest.description='Local integration test artifact. Not a Marketplace release.';delete testManifest.scripts;delete testManifest.devDependencies;delete testManifest.dependencies;
 fs.writeFileSync(path.join(target,'package.json'),JSON.stringify(testManifest,null,2)+'\n');
 for(const asset of ['media','public-assets','LICENSE','THIRD_PARTY_NOTICES.md'])fs.cpSync(path.join(root,asset),path.join(target,asset),{recursive:true,errorOnExist:true,force:false});
 fs.writeFileSync(path.join(target,'README.md'),'# TEST ONLY — Bilingual LaTeX Studio\n\nLocal synthetic integration test artifact. Not for distribution or Marketplace publication.\n');
}
fs.mkdirSync(path.join(target,'dist'),{recursive:true});
esbuild.buildSync({entryPoints:[path.join(root,'src','extension.ts')],outfile:path.join(target,'dist','extension.js'),
 bundle:true,platform:'node',format:'cjs',target:'node18',external:['vscode'],sourcemap:!testBuild,minifySyntax:true,
 define:{__BLS_TEST_BUILD__:testBuild?'true':'false'},logLevel:'info'});
const bundle=fs.readFileSync(path.join(target,'dist','extension.js'),'utf8');
if(/(?:require\s*\(["'][^"']*legacy\/dist\/extension|bilingualStudio\.legacy\.)/u.test(bundle))throw Error('Unexpected historical compatibility runtime in Studio bundle');
if(!testBuild&&/BLS_TEST_(?:WORKSPACE|REPORT|PROJECT)/u.test(bundle))throw Error('Production bundle must not contain test environment activation gates');
console.log(testBuild?'Generated isolated TEST ONLY extension: '+target:'Generated production Studio extension (test hooks disabled)');
fs.mkdirSync(path.join(root,'releases'),{recursive:true});
