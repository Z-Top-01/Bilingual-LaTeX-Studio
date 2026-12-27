'use strict';
// Production packaging and explicitly configured filesystem-only release mirror.
const fs=require('node:fs'),fsp=require('node:fs/promises'),path=require('node:path'),crypto=require('node:crypto');
const {execFileSync}=require('node:child_process');
const yauzl=require('yauzl');
const ROOT=path.resolve(__dirname,'..');
const PRODUCT='bilingual-latex-studio',PUBLISHER='Z-Top-01';
const FILE_LIMIT=64*1024*1024,TOTAL_LIMIT=256*1024*1024;
const REQUIRED=[
  'extension.vsixmanifest','[Content_Types].xml','extension/package.json','extension/readme.md',
  'extension/LICENSE.txt','extension/PRIVACY.md','extension/THIRD_PARTY_NOTICES.md','extension/dist/extension.js',
  'extension/media/studio.js','extension/media/studio.css','extension/media/api-settings.js','extension/media/api-settings.css',
  'extension/media/logo.png','extension/media/icons/mirror-light.svg','extension/media/icons/mirror-dark.svg',
  'extension/public-assets/logo.png','extension/public-assets/banner.png','extension/public-assets/workflow.png',
  'extension/public-assets/editor-demo.png','extension/public-assets/visual-demo.png','extension/public-assets/api-settings.png',
  'extension/public-assets/research-demo.png','extension/public-assets/research-tools.png',
  'extension/media/vendor/mathjax/LICENSE','extension/media/vendor/mathjax/package.json',
  'extension/media/vendor/mathjax/tex-svg-nofont.js','extension/media/vendor/mathjax/input/tex/extensions/color.js','extension/media/vendor/mathjax/input/tex/extensions/boldsymbol.js','extension/media/vendor/mathjax/input/tex/extensions/enclose.js','extension/media/vendor/mathjax/input/tex/extensions/braket.js','extension/media/vendor/mathjax/input/tex/extensions/cancel.js',
  'extension/media/vendor/mathjax-tex-font/FONT-NOTICES.txt','extension/media/vendor/mathjax-tex-font/OFL-1.1.txt',
  'extension/media/vendor/mathjax-tex-font/package.json','extension/media/vendor/mathjax-tex-font/svg.js'
];
const VENDOR_HASHES={
 'mathjax/input/tex/extensions/cancel.js':'30c8ae8d75543fd59ac39c0d9e36fb8ce34f45aeff914744385714cd147cf4ec',
 'mathjax/input/tex/extensions/enclose.js':'2fd7386d5bdb4cac0b411b575bd71548b503c367b6cc834be6ce63a88c53efaf',
 'mathjax/input/tex/extensions/braket.js':'87bdaa137bde414169f11d7cf29cf42f7ecc9326b32445b8316be31a9b4c11ac',
 'mathjax/input/tex/extensions/boldsymbol.js':'c479234609b299d8c901be4a269e30f58537d259a519577326df607e7db58084',
 'mathjax/input/tex/extensions/color.js':'f8ec10312d3509186a5ca4bce2d82b8cc6bcf571ff858d5a6088ccb5d8bbb43e',
 'mathjax/LICENSE':'cfc7749b96f63bd31c3c42b5c471bf756814053e847c10f3eb003417bc523d30',
 'mathjax/package.json':'eb8f026ba12819e44e392b6b5b4e96c1d2ab6e8bfbe257e30576f318fc3f744f',
 'mathjax/tex-svg-nofont.js':'614dea85c160654fa5e9d66ab09e562c824444c364e52f526ee6eb552697b916',
 'mathjax-tex-font/FONT-NOTICES.txt':'7b28ebbd9d685a87a5ea737638f5863e6327f54bce1de4307d2f84be7521f89b',
 'mathjax-tex-font/OFL-1.1.txt':'a134f3317a1eda90777fedd08533d2d44edbc956bc0fb3130d3e13c05beF34bb'.toLowerCase(),
 'mathjax-tex-font/package.json':'161e4abd971b8656b34f631704df6615f5611f26d69fcd37e4c1c873357a920c',
 'mathjax-tex-font/svg.js':'d2580e386b5968fe4f460ba5b4112eb57124132e5b1538dbaf6470b96ad93d40'
};
function sha(bytes){return crypto.createHash('sha256').update(bytes).digest('hex');}
async function regular(file){const st=await fsp.lstat(file);if(!st.isFile()||st.isSymbolicLink())throw Error('Expected a regular, non-linked artifact.');return st;}
async function hashFile(file){const before=await regular(file);if(before.size>FILE_LIMIT)throw Error('Release artifact exceeds size limit.');const h=crypto.createHash('sha256');for await(const chunk of fs.createReadStream(file))h.update(chunk);const after=await regular(file);if(before.size!==after.size||before.mtimeMs!==after.mtimeMs||before.ino!==after.ino)throw Error('Artifact changed while hashing.');return h.digest('hex');}
function expectedSha(value){if(typeof value!=='string'||!/^[0-9a-f]{64}$/i.test(value))throw Error('Expected a 64-digit SHA256.');return value.toLowerCase();}
function readJson(file){return JSON.parse(fs.readFileSync(file,'utf8').replace(/^\uFEFF/,''));}
function identity(pkg){
 if(pkg?.name!==PRODUCT||pkg.publisher!==PUBLISHER||typeof pkg.version!=='string'||!/^(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)$/.test(pkg.version))throw Error('Expected stable production extension identity and version.');
 return {name:pkg.name,publisher:pkg.publisher,version:pkg.version,filename:PRODUCT+'-'+pkg.version+'.vsix'};
}
function parseArgs(args){
 if(!args.length)return {syncOnly:false};
 if(args[0]!=='--sync-only'||(args.length!==1&&!(args.length===3&&args[1]==='--sha256')))throw Error('Usage: package-release.cjs [--sync-only [--sha256 SHA256]]');
 return {syncOnly:true,expected:args.length===3?expectedSha(args[2]):undefined};
}
function explicitDestination(root){
 const config=path.join(root,'release-sync.local.json');
 let st;try{st=fs.lstatSync(config);}catch(e){if(e.code==='ENOENT')return;throw e;}
 if(!st.isFile()||st.isSymbolicLink()||st.size>4096)throw Error('Invalid machine-local sync configuration.');
 const j=readJson(config);
 if(!j||Array.isArray(j)||Object.keys(j).length!==1||typeof j.destination!=='string'||!path.isAbsolute(j.destination)||/^[\\/]{2}/.test(j.destination)||/[\r\n\0]/.test(j.destination))throw Error('Sync destination must be an absolute local directory.');
 const destination=path.resolve(j.destination);
 if(destination===path.resolve(root))throw Error('Sync destination cannot be repository root.');
 const destStat=fs.lstatSync(destination);
 if(!destStat.isDirectory()||destStat.isSymbolicLink()||path.resolve(fs.realpathSync(destination))!==destination)throw Error('Sync destination must be an existing, unlinked local directory.');
 return destination;
}
function trackedPaths(root){
 const names=execFileSync('git',['ls-files','--cached','-z'],{cwd:root,encoding:'utf8',maxBuffer:8*1024*1024}).split('\0').filter(Boolean);
 return new Set(names);
}
function permittedEntry(name,tracked){
 if(name==='extension.vsixmanifest'||name==='[Content_Types].xml'||name==='extension/dist/extension.js')return true;
 if(!name.startsWith('extension/'))return false;
 const rel=name.slice(10);
 if(/(?:^|\/)(?:\.env(?:\.|$)|\.git(?:\/|$)|private(?:-|\/|$)|manuscripts(?:\/|$)|papers(?:\/|$)|workspaceStorage(?:\/|$)|globalStorage(?:\/|$)|translation-memory-v2(?:\/|$)|translation-usage-v1(?:\/|$)|release-sync\.local\.json$)|\.(?:key|pem|p12|pfx|map|log)$/i.test(rel))return false;
 const canonical={'readme.md':'README.md','changelog.md':'CHANGELOG.md','LICENSE.txt':'LICENSE'}[rel]??rel;
  // These exact official assets may be newly vendored before a Git commit.
 // The production ZIP must still satisfy their pinned SHA-256 checks below.
 const pinnedNew=canonical==='media/vendor/mathjax/input/tex/extensions/enclose.js'||canonical==='media/vendor/mathjax/input/tex/extensions/braket.js'||canonical==='media/vendor/mathjax/input/tex/extensions/cancel.js';
 if(!tracked.has(canonical)&&!pinnedNew)return false;
 // Never ship source, development tools, ignored packages or arbitrary root files.
 return /^(?:media\/|public-assets\/|examples\/)/.test(canonical)||/^[A-Z0-9_.-]+\.md$/i.test(canonical)||canonical==='LICENSE'||canonical==='package.json';
}
function zipFiles(file){
 return new Promise((resolve,reject)=>{
  yauzl.open(file,{lazyEntries:true,decodeStrings:true,strictFileNames:true,validateEntrySizes:true},(err,zip)=>{
   if(err){reject(Error('Invalid VSIX ZIP.'));return;}
   const files=new Map(),seen=new Set();let total=0,finished=false;
   const fail=()=>{if(finished)return;finished=true;zip.close();reject(Error('Unsafe or unreadable VSIX ZIP.'));};
   zip.on('error',fail);
   zip.on('end',()=>{if(!finished){finished=true;resolve(files);}});
   zip.on('entry',entry=>{
    const n=entry.fileName,mode=(entry.externalFileAttributes>>>16)&0xf000;
    if(!n||n.endsWith('/')||n.includes('\\')||n.includes('\0')||n.split('/').some(p=>p===''||p==='.'||p==='..'||p.includes(':'))||
       seen.has(n.toLowerCase())||mode===0xa000||entry.generalPurposeBitFlag&1||entry.uncompressedSize>FILE_LIMIT||(total+=entry.uncompressedSize)>TOTAL_LIMIT||seen.size>=4096){fail();return;}
    seen.add(n.toLowerCase());
    zip.openReadStream(entry,(error,stream)=>{
     if(error){fail();return;}
     const chunks=[];let size=0;
     stream.on('error',fail);stream.on('data',chunk=>{size+=chunk.length;if(size>entry.uncompressedSize){stream.destroy();fail();return;}chunks.push(chunk);});
     stream.on('end',()=>{if(finished)return;if(size!==entry.uncompressedSize){fail();return;}files.set(n,Buffer.concat(chunks));zip.readEntry();});
    });
   });zip.readEntry();
  });
 });
}
function validateEntries(files,id,tracked,{verifyVendor=true,required=REQUIRED,privatePaths=[]}={}){
 for(const name of files.keys())if(!permittedEntry(name,tracked))throw Error('VSIX contains an untracked or disallowed entry.');
 for(const name of required)if(!files.has(name)||!files.get(name).length)throw Error('VSIX missing required production assets.');
 const read=n=>{const b=files.get(n);if(!b)throw Error('Missing production metadata.');return b.toString('utf8');};
 const pkg=JSON.parse(read('extension/package.json')),actual=identity(pkg);
 if(actual.name!==id.name||actual.version!==id.version||actual.publisher!==id.publisher||
    pkg.main!=='./dist/extension.js'||pkg.icon!=='public-assets/logo.png'||pkg.capabilities?.untrustedWorkspaces?.supported!==false||
    pkg.capabilities?.virtualWorkspaces?.supported!==false||pkg.contributes?.configuration?.properties?.['bilingualStudio.providerMode']?.default!=='mock'||
    /\[TEST ONLY\]|bilingualStudio\.legacy\.|bls-test-only/i.test(JSON.stringify(pkg)))throw Error('VSIX manifest does not match production policy.');
 const xml=read('extension.vsixmanifest'),match=/<Identity\b[^>]*>/.exec(xml);
 if(!match||!new RegExp('\\bId="'+id.name+'"').test(match[0])||!match[0].includes('Publisher="'+id.publisher+'"')||!match[0].includes('Version="'+id.version+'"'))throw Error('VSIX XML identity mismatch.');
 const bundle=read('extension/dist/extension.js');
 if(/BLS_TEST_(?:WORKSPACE|REPORT|PROJECT)|legacy[\\/]dist[\\/]extension|bilingualStudio\.legacy\.|LOCAL[-_]DIAGNOSTIC|LOCAL[-_]FIX[-_]VERIFY|BLS_(?:PRIVATE|LOCAL|DIAG)_[A-Z0-9_]+|["'][a-f0-9]{64}["']/i.test(bundle)||!bundle.includes('endpoint-consent-v1.json')||!bundle.includes('API authorization required'))throw Error('VSIX bundle lacks production safety guards or contains a test/legacy runtime.');
 if(verifyVendor)for(const [rel,digest] of Object.entries(VENDOR_HASHES)){
  const buf=files.get('extension/media/vendor/'+rel);if(!buf||sha(buf)!==digest)throw Error('VSIX vendor asset digest mismatch.');
 }
 // Conservative credential/path scanner. Never output matched text or the
 // name of a rejected file (which itself could contain confidential material).
 const sensitive=/\b(?:sk-[A-Za-z0-9_-]{28,}|gh[pousr]_[A-Za-z0-9]{30,}|github_pat_[A-Za-z0-9_]{40,}|AKIA[A-Z0-9]{16})\b|[A-Z]:[\\/]+Users[\\/]+[^\\/\s"'<>]+[\\/]/i;
 const forbiddenPaths=privatePaths.filter(p=>typeof p==='string'&&path.isAbsolute(p)).map(p=>p.replace(/\\+/g,'/').toLowerCase()).filter(p=>p.length>3);
 for(const [name,buf] of files)if(/\.(?:json|md|txt|tex|js|css|xml|vsixmanifest|svg)$/i.test(name)){
  const content=buf.toString('utf8');
  if(sensitive.test(content)||forbiddenPaths.some(p=>content.replace(/\\+/g,'/').toLowerCase().includes(p)))throw Error('VSIX contains a credential-like value or private local path.');
 }
 return {entries:files.size};
}
async function verifyPackage(file,id,tracked,expected,privatePaths=[]){
 const before=await hashFile(file);if(expected&&before!==expectedSha(expected))throw Error('VSIX SHA256 does not match expected receipt.');
 const result=validateEntries(await zipFiles(file),id,tracked,{privatePaths});
 if(await hashFile(file)!==before)throw Error('VSIX changed during validation.');
 return {sha256:before,...result};
}
async function ensureDirectory(dir){
 await fsp.mkdir(dir,{recursive:true});const stat=await fsp.lstat(dir);if(!stat.isDirectory()||stat.isSymbolicLink()||path.resolve(await fsp.realpath(dir))!==path.resolve(dir))throw Error('Release directory must not be linked.');}
// Some local volumes (notably exFAT) have no hard links. Keep the atomic
// hard-link fast path on supporting filesystems and fall back to the OS's
// exclusive copy operation, which cannot overwrite an existing artifact.
async function publishExclusive(temp,target){
 try{await fsp.link(temp,target);}
 catch(e){
  if(e.code==='EEXIST')throw e;
  if(!['EXDEV','ENOTSUP','EOPNOTSUPP','EPERM','EACCES','EISDIR','EINVAL','ENOSYS'].includes(e.code))throw e;
  await fsp.copyFile(temp,target,fs.constants.COPYFILE_EXCL);
 }
}
async function publishCopy(source,target,digest){
 digest=expectedSha(digest);if(await hashFile(source)!==digest)throw Error('Source SHA256 mismatch.');
 await ensureDirectory(path.dirname(target));
 const exists=async()=>{try{return await hashFile(target);}catch(e){if(e.code==='ENOENT')return;throw e;}};
 const previous=await exists();if(previous){if(previous!==digest)throw Error('Refusing to overwrite a different release artifact.');return {copied:false,sha256:digest};}
 const temp=path.join(path.dirname(target),'.release-copy-'+crypto.randomUUID()+'.tmp');
 try{
  await fsp.copyFile(source,temp,fs.constants.COPYFILE_EXCL);
  if(await hashFile(temp)!==digest)throw Error('Copied bytes do not match source release.');
  // Publish without overwrite, including filesystems without hard-link support.
  try{await publishExclusive(temp,target);}catch(e){if(e.code!=='EEXIST')throw e;if(await exists()!==digest)throw Error('Refusing to overwrite a different release artifact.');return {copied:false,sha256:digest};}
  if(await hashFile(target)!==digest||await hashFile(source)!==digest)throw Error('Release copy verification failed.');
  return {copied:true,sha256:digest};
 }finally{await fsp.unlink(temp).catch(()=>{});}
}
function receiptFile(file){return file+'.sha256';}
async function readReceipt(file){
 const r=receiptFile(file),st=await regular(r);if(st.size>512)throw Error('Invalid release checksum receipt.');
 const contents=(await fsp.readFile(r,'utf8')).trim(),expected=contents.match(/^([A-Fa-f0-9]{64})  (.+)$/);
 if(!expected||expected[2]!==path.basename(file))throw Error('Invalid release checksum receipt.');
 return expectedSha(expected[1]);
}
async function writeReceipt(file,digest){
 digest=expectedSha(digest);
 const r=receiptFile(file),content=digest+'  '+path.basename(file)+'\n',temp=r+'.tmp-'+crypto.randomUUID();
 try{await fsp.writeFile(temp,content,{flag:'wx'});try{await publishExclusive(temp,r);}catch(e){if(e.code!=='EEXIST'||await readReceipt(file)!==digest)throw Error('Refusing to overwrite a different release checksum receipt.');}if(await readReceipt(file)!==digest)throw Error('Release checksum receipt verification failed.');}
 finally{await fsp.unlink(temp).catch(()=>{});}
}
async function main(args=process.argv.slice(2),root=ROOT){
 const opts=parseArgs(args),pkg=readJson(path.join(root,'package.json')),id=identity(pkg),destination=explicitDestination(root);
 const releaseDir=path.join(root,'releases'),final=path.join(releaseDir,id.filename);
 await ensureDirectory(releaseDir);
 const tracked=trackedPaths(root);
 let verified;
 if(opts.syncOnly){
  if(!destination)throw Error('No machine-local release-sync.local.json destination configured.');
  const digest=opts.expected??await readReceipt(final);
  verified=await verifyPackage(final,id,tracked,digest,[root,destination]);
 }else{
  // Stable versions are immutable. A separate --sync-only invocation handles
  // already audited releases and cannot inadvertently rebuild them.
  try{await fsp.lstat(final);throw Error('Production release already exists; use --sync-only with its audited SHA256.');}catch(e){if(e.code!=='ENOENT')throw e;}
  const stage=await fsp.mkdtemp(path.join(releaseDir,'.release-build-'));
  try{
   const candidate=path.join(stage,id.filename),vp=require.resolve('@vscode/vsce/package.json'),vsce=readJson(vp);
   const bin=path.resolve(path.dirname(vp),typeof vsce.bin==='string'?vsce.bin:vsce.bin.vsce);
   execFileSync(process.execPath,[bin,'package','--no-dependencies','--allow-missing-repository','--githubBranch','main','--out',candidate],{cwd:root,stdio:'inherit'});
   verified=await verifyPackage(candidate,id,tracked,undefined,[root,destination]);
   await publishCopy(candidate,final,verified.sha256);
   await writeReceipt(final,verified.sha256);
  }finally{
   // Only our own generated temporary directory, resolved under releases.
   const resolved=await fsp.realpath(stage);if(path.dirname(resolved)===path.resolve(releaseDir)&&path.basename(resolved).startsWith('.release-build-'))await fsp.rm(resolved,{recursive:true,force:true});
  }
 }
 console.log('Production VSIX: '+id.filename+' SHA256 '+verified.sha256+' ('+verified.entries+' entries)');
 if(destination){
  const target=path.join(destination,id.filename),result=await publishCopy(final,target,verified.sha256);
  console.log((result.copied?'Verified release copied to ':'Existing identical release verified at ')+target);
 }else console.log('No local mirror configured; package retained in releases.');
 return verified;
}
if(require.main===module)main().catch(e=>{console.error('Release packaging failed: '+e.message);process.exitCode=1;});
module.exports={identity,parseArgs,explicitDestination,permittedEntry,hashFile,publishCopy,zipFiles,validateEntries,verifyPackage,readReceipt,writeReceipt,main,REQUIRED};
