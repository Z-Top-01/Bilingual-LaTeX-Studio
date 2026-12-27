const fs=require('node:fs');
const path=require('node:path');
const esbuild=require('esbuild');
const root=path.resolve(__dirname,'..');
const readJson=f=>JSON.parse(fs.readFileSync(f,'utf8').replace(/^\uFEFF/,''));
// esbuild normally reports paths relative to absWorkingDir. On Windows a root
// node_modules junction may instead resolve inputs to a different drive. Map
// those canonical files back into the explicitly selected module tree, never
// infer a lock key from an arbitrary external path or silently skip an input.
function relativeWithin(parent,child){const rel=path.relative(parent,child);return rel&&!path.isAbsolute(rel)&&rel!=='..'&&!rel.startsWith('..'+path.sep)?rel:undefined;}
function samePath(a,b){return path.relative(a,b)==='';}
function validIntegrity(value){
 if(typeof value!=='string')return false;const m=/^sha(1|256|384|512)-([A-Za-z0-9+/]+={0,2})$/u.exec(value);
 if(!m)return false;const lengths={1:20,256:32,384:48,512:64};return Buffer.from(m[2],'base64').length===lengths[m[1]];
}
function verifyBundledDependencies(projectRoot,inputFiles,lock){
 const rootPath=path.resolve(projectRoot),rootReal=fs.realpathSync(rootPath),modulesPath=path.join(rootPath,'node_modules');
 let modulesReal;try{modulesReal=fs.realpathSync(modulesPath);if(!fs.statSync(modulesReal).isDirectory())throw Error('not a directory');}catch{throw Error('Project node_modules is missing; run npm ci in this checkout');}
 const included=new Map();
 for(const input of inputFiles){
  const lexical=path.resolve(rootPath,input);let actual;
  try{actual=fs.realpathSync(lexical);if(!fs.statSync(actual).isFile())throw Error('not a regular file');}catch{throw Error('Unable to verify a bundled input; run npm ci in this checkout');}
  const lexicalModule=relativeWithin(modulesPath,lexical),actualModule=relativeWithin(modulesReal,actual);
  if(!actualModule){
   // Do not allow a node_modules symlink to escape the chosen module tree,
   // nor a source import that resolves outside the project.
   if(lexicalModule||!relativeWithin(rootPath,lexical)||!relativeWithin(rootReal,actual))throw Error('Bundled input resolves outside this checkout or its chosen node_modules; use npm ci in a local checkout');
   continue;
  }
  if(lexicalModule&&!samePath(path.join(modulesReal,lexicalModule),actual))throw Error('Nested node_modules link or alias changed the bundled dependency path; run npm ci in this checkout');
  if(!lexicalModule&&!relativeWithin(modulesReal,lexical))throw Error('Bundled module is not under the chosen node_modules tree; run npm ci in this checkout');
  const parts=['node_modules',...actualModule.split(path.sep)],last=parts.lastIndexOf('node_modules');
  const first=parts[last+1]||'',end=last+(first.startsWith('@')?3:2);
  if(!first||parts.length<=end||(first.startsWith('@')&&!parts[last+2]))throw Error('Cannot map bundled input to a locked npm package');
  const key=parts.slice(0,end).join('/'),packageName=parts.slice(last+1,end).join('/'),expectedDir=path.join(modulesReal,...parts.slice(1,end));
  // A root node_modules junction is supported. A nested symlink redirect to
  // another package is not; it would change which lock entry owns these bytes.
  const lexicalDir=path.join(rootPath,...parts.slice(0,end));
  let realDir;try{realDir=fs.realpathSync(lexicalDir);}catch{throw Error('Cannot map bundled package to its lockfile entry; run npm ci');}
  if(!samePath(realDir,expectedDir))throw Error('Nested dependency path differs from its lockfile location; run npm ci');
  included.set(key,{directory:expectedDir,name:packageName});
 }
 for(const [key,info] of included){
  const entry=lock.packages?.[key];let actual;
  try{const manifest=path.join(info.directory,'package.json');if(!samePath(fs.realpathSync(manifest),manifest))throw Error('linked package manifest');actual=readJson(manifest);}catch{throw Error('Unable to verify installed dependency '+key+'; run npm ci');}
  if(!entry||!validIntegrity(entry.integrity)||actual.version!==entry.version||actual.name!==(entry.name??info.name)||entry.license&&actual.license!==entry.license)throw Error('Dependency differs from lockfile: '+key+'; run npm ci');
 }
 // Integrity is the locked registry archive digest; npm ci verifies that
 // archive. Here we check the actual bundled package identity/version against
 // the pinned lock, not make an unsupported claim about re-hashing tarballs.
 return {included:[...included.keys()].sort(),modulesReal};
}
function build(){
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
const built=esbuild.buildSync({metafile:true,write:false,absWorkingDir:root,preserveSymlinks:true,entryPoints:[path.join(root,'src','extension.ts')],outfile:path.join(target,'dist','extension.js'),
 bundle:true,platform:'node',format:'cjs',target:'node18',external:['vscode'],sourcemap:!testBuild,minifySyntax:true,
 define:{__BLS_TEST_BUILD__:testBuild?'true':'false'},logLevel:'info'});
// Verify the packages actually included in this bundle, including transitive
// parsers. A stale node_modules must never silently produce a release.
const lock=readJson(path.join(root,'package-lock.json'));
if(lock.version!==manifest.version||lock.packages[''].version!==manifest.version)throw Error('Manifest and lockfile versions differ');
const verified=verifyBundledDependencies(root,Object.keys(built.metafile.inputs),lock);
console.log('Verified '+verified.included.length+' bundled package identities against the lockfile');
const outputDir=path.join(target,'dist'),expectedOutputs=testBuild?['extension.js']:['extension.js.map','extension.js'];
const outputFiles=new Map();
for(const output of built.outputFiles??[]){
 const filename=path.relative(outputDir,output.path);
 if(!expectedOutputs.includes(filename)||outputFiles.has(filename))throw Error('Unexpected generated build output');
 outputFiles.set(filename,output);
}
if(outputFiles.size!==expectedOutputs.length)throw Error('Missing generated build output');
const bundle=outputFiles.get('extension.js').text;
// The supported junction build should use relative esbuild module labels.
// Never publish a bundle containing the canonical external module location.
const normalizedBundle=bundle.replace(/\\+/g,'/').toLowerCase();
const canonicalModules=verified.modulesReal.replace(/\\+/g,'/').toLowerCase();
if(normalizedBundle.includes(canonicalModules+'/'))throw Error('Bundle contains an absolute dependency path; use npm ci in a physical checkout');
if(/(?:require\s*\(["'][^"']*legacy\/dist\/extension|bilingualStudio\.legacy\.)/u.test(bundle))throw Error('Unexpected historical compatibility runtime in Studio bundle');
if(!testBuild&&/BLS_TEST_(?:WORKSPACE|REPORT|PROJECT)/u.test(bundle))throw Error('Production bundle must not contain test environment activation gates');
// Dependency and privacy checks have passed. Only now publish the generated
// files, through exclusive temporary files inside the verified dist directory.
// A failed check leaves the previous production bundle untouched.
if(!fs.lstatSync(outputDir).isDirectory()||fs.lstatSync(outputDir).isSymbolicLink()||!samePath(fs.realpathSync(outputDir),path.join(fs.realpathSync(target),'dist')))throw Error('Build output directory must not be linked');
const prepared=[];
try{
 for(const filename of expectedOutputs){
  const final=path.join(outputDir,filename);let st;
  try{st=fs.lstatSync(final);}catch(e){if(e.code!=='ENOENT')throw e;}
  if(st&&(!st.isFile()||st.isSymbolicLink()))throw Error('Unexpected existing generated output');
  const temp=path.join(outputDir,'.build-'+require('node:crypto').randomUUID()+'.tmp');
  const fd=fs.openSync(temp,'wx');prepared.push({temp,final});
  try{fs.writeFileSync(fd,outputFiles.get(filename).contents);fs.fsyncSync(fd);}finally{fs.closeSync(fd);}
 }
 // Source map first; extension.js is the final publication step.
 for(const item of prepared)fs.renameSync(item.temp,item.final);
}finally{for(const item of prepared){try{fs.unlinkSync(item.temp);}catch(e){if(e.code!=='ENOENT')throw e;}}}
console.log(testBuild?'Generated isolated TEST ONLY extension: '+target:'Generated production Studio extension (test hooks disabled)');
fs.mkdirSync(path.join(root,'releases'),{recursive:true});

}
if(require.main===module)build();
module.exports={verifyBundledDependencies,validIntegrity};
