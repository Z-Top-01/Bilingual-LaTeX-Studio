/* Reproduce independently downloaded MathJax assets. Never import another extension.
 * --verify: offline, strict allowlist and SHA-256 byte verification (used by build).
 * --refresh: explicitly download two pinned npm release archives, verify SHA-512,
 * and restore the unmodified runtime files. The checked-in OFL and font notice
 * files must remain present and hash-valid; no network is used by normal builds.
 */
'use strict';
const fs=require('node:fs'),path=require('node:path'),os=require('node:os'),crypto=require('node:crypto');
const {execFileSync}=require('node:child_process');
const root=path.resolve(__dirname,'..','media','vendor');
const packages=[
 {url:'https://registry.npmjs.org/mathjax/-/mathjax-4.1.2.tgz',integrity:'sha512-EQDS8xBpVg179BXoLeZ9JlwUFftOC5qylw20UlAMDhrTuooENigOocY79aNkkFSyvj/AST/89ZAo12+r5bPI4w==',folder:'mathjax',files:['LICENSE','package.json','tex-svg-nofont.js','input/tex/extensions/color.js','input/tex/extensions/boldsymbol.js','input/tex/extensions/enclose.js','input/tex/extensions/braket.js','input/tex/extensions/cancel.js']},
 {url:'https://registry.npmjs.org/@mathjax/mathjax-tex-font/-/mathjax-tex-font-4.1.2.tgz',integrity:'sha512-rcwIGf9OEJoC1E3SAATvcWAhYadDqsdqpTYjeTA8zfFWHsue386qgV4o7WAM9ZVOgGBrNC2Wy+tCr/Yw1Nz3jw==',folder:'mathjax-tex-font',files:['package.json','svg.js']}
];
const expected={
 'mathjax/input/tex/extensions/cancel.js':'30c8ae8d75543fd59ac39c0d9e36fb8ce34f45aeff914744385714cd147cf4ec',
 'mathjax/input/tex/extensions/enclose.js':'2fd7386d5bdb4cac0b411b575bd71548b503c367b6cc834be6ce63a88c53efaf',
 'mathjax/input/tex/extensions/braket.js':'87bdaa137bde414169f11d7cf29cf42f7ecc9326b32445b8316be31a9b4c11ac',
 'mathjax/input/tex/extensions/color.js':'f8ec10312d3509186a5ca4bce2d82b8cc6bcf571ff858d5a6088ccb5d8bbb43e',
 'mathjax/input/tex/extensions/boldsymbol.js':'c479234609b299d8c901be4a269e30f58537d259a519577326df607e7db58084',
 'mathjax/LICENSE':'cfc7749b96f63bd31c3c42b5c471bf756814053e847c10f3eb003417bc523d30',
 'mathjax/package.json':'eb8f026ba12819e44e392b6b5b4e96c1d2ab6e8bfbe257e30576f318fc3f744f',
 'mathjax/tex-svg-nofont.js':'614dea85c160654fa5e9d66ab09e562c824444c364e52f526ee6eb552697b916',
 'mathjax-tex-font/FONT-NOTICES.txt':'7b28ebbd9d685a87a5ea737638f5863e6327f54bce1de4307d2f84be7521f89b',
 'mathjax-tex-font/OFL-1.1.txt':'a134f3317a1eda90777fedd08533d2d44edbc956bc0fb3130d3e13c05bef34bb',
 'mathjax-tex-font/package.json':'161e4abd971b8656b34f631704df6615f5611f26d69fcd37e4c1c873357a920c',
 'mathjax-tex-font/svg.js':'d2580e386b5968fe4f460ba5b4112eb57124132e5b1538dbaf6470b96ad93d40'
};
function sha(b){return crypto.createHash('sha256').update(b).digest('hex');}
function check(rel,b){if(sha(b)!==expected[rel])throw Error('Unexpected official asset digest: '+rel);}
function walk(dir,prefix=''){
 if(!fs.existsSync(dir)||fs.lstatSync(dir).isSymbolicLink())throw Error('Missing or linked vendor directory');
 return fs.readdirSync(dir,{withFileTypes:true}).flatMap(e=>{
  const rel=prefix+e.name,full=path.join(dir,e.name);
  if(e.isSymbolicLink())throw Error('Unexpected symlink: '+rel);
  return e.isDirectory()?walk(full,rel+'/'):e.isFile()?[rel]:(()=>{throw Error('Unexpected entry: '+rel)})();
 });
}
function verify(){
 const found=walk(root).sort(),want=Object.keys(expected).sort();
 if(JSON.stringify(found)!==JSON.stringify(want))throw Error('Unexpected MathJax vendor inventory');
 for(const rel of found)check(rel,fs.readFileSync(path.join(root,rel)));
 console.log('Verified '+found.length+' pinned, offline official MathJax assets and notices.');
}
async function refresh(){
 const temp=fs.mkdtempSync(path.join(os.tmpdir(),'bls-official-mathjax-'));
 try{
  // Never overwrite any license evidence with a runtime download.
  for(const rel of ['mathjax-tex-font/FONT-NOTICES.txt','mathjax-tex-font/OFL-1.1.txt'])check(rel,fs.readFileSync(path.join(root,rel)));
  const staged=[];
  for(const pkg of packages){
   const archive=path.join(temp,pkg.folder+'.tgz'),dir=path.join(temp,pkg.folder);
   const response=await fetch(pkg.url,{signal:AbortSignal.timeout(120000),redirect:'error'});
   if(!response.ok)throw Error('Registry download failed: HTTP '+response.status);
   const bytes=Buffer.from(await response.arrayBuffer());
   if('sha512-'+crypto.createHash('sha512').update(bytes).digest('base64')!==pkg.integrity)throw Error('Official release integrity mismatch');
   fs.writeFileSync(archive,bytes);
   fs.mkdirSync(dir);
   execFileSync('tar',['-xzf',archive,'-C',dir,...pkg.files.map(f=>'package/'+f)],{stdio:'inherit'});
   for(const file of pkg.files){
    const rel=pkg.folder+'/'+file,b=fs.readFileSync(path.join(dir,'package',file));check(rel,b);staged.push([rel,b]);
   }
  }
  // Write the exact verified official bytes, not a bundle rebuilt from third-party code.
  for(const [rel,b] of staged){const p=path.join(root,rel);fs.mkdirSync(path.dirname(p),{recursive:true});fs.writeFileSync(p,b);}
  verify();
 }finally{if(path.dirname(path.resolve(temp))===path.resolve(os.tmpdir())&&path.basename(temp).startsWith('bls-official-mathjax-'))fs.rmSync(temp,{recursive:true,force:true});}
}
(async()=>{if(process.argv[2]==='--refresh')await refresh();else if(process.argv[2]==='--verify')verify();else throw Error('Use --verify or --refresh');})().catch(e=>{console.error(e.message);process.exitCode=1;});
