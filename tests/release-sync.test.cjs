'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs/promises');
const path=require('node:path'),os=require('node:os'),crypto=require('node:crypto');
const {createWriteStream}=require('node:fs'),{pipeline}=require('node:stream/promises');
const yazl=require('yazl');
const r=require('../scripts/package-release.cjs');
const manifest={name:'bilingual-latex-studio',publisher:'Z-Top-01',version:'1.2.3',main:'./dist/extension.js',icon:'public-assets/logo.png',capabilities:{untrustedWorkspaces:{supported:false},virtualWorkspaces:{supported:false}},contributes:{configuration:{properties:{'bilingualStudio.providerMode':{default:'mock'}}}}};
const id=r.identity(manifest);
const tracked=new Set(['package.json','README.md','LICENSE','media/studio.js','public-assets/logo.png','PRIVACY.md']);
const meta={
 'extension.vsixmanifest':'<Identity Id="bilingual-latex-studio" Publisher="Z-Top-01" Version="1.2.3"/>',
 'extension/package.json':JSON.stringify(manifest),
 'extension/dist/extension.js':'/* endpoint-consent-v1.json API authorization required */'
};
const requirements=Object.keys(meta);
const sha=x=>crypto.createHash('sha256').update(x).digest('hex');
async function fixture(fn){
 const base=await fs.realpath(os.tmpdir()),dir=await fs.mkdtemp(path.join(base,'bls-release-test-'));
 try{await fn(dir);}finally{const real=await fs.realpath(dir);if(path.dirname(real)===base&&path.basename(real).startsWith('bls-release-test-'))await fs.rm(real,{recursive:true,force:true});}
}
async function makeZip(file,entries){
 const z=new yazl.ZipFile();for(const [name,value] of Object.entries(entries))z.addBuffer(Buffer.from(value),name);
 z.end();await pipeline(z.outputStream,createWriteStream(file,{flags:'wx'}));
}
test('stable production identity and strict args reject local/test artifacts',()=>{
 assert.equal(id.filename,'bilingual-latex-studio-1.2.3.vsix');
 for(const p of [{version:'1.2.3-LOCAL'},{version:'1.2.3-TEST-ONLY'},{publisher:'bls-test-only'},{name:'other'}])assert.throws(()=>r.identity({...manifest,...p}));
 assert.deepEqual(r.parseArgs([]),{syncOnly:false});assert.deepEqual(r.parseArgs(['--sync-only','--sha256','A'.repeat(64)]),{syncOnly:true,expected:'a'.repeat(64)});
 assert.throws(()=>r.parseArgs(['--sha256','A'.repeat(64)]));assert.throws(()=>r.parseArgs(['--sync-only','--sha256','fake']));
});
test('configuration is explicit absolute local path, never inferred from relative path',()=>fixture(async dir=>{
 const config=path.join(dir,'release-sync.local.json');
 assert.equal(r.explicitDestination(dir),undefined);
 await fs.writeFile(config,JSON.stringify({destination:'relative'}));assert.throws(()=>r.explicitDestination(dir));
 await fs.writeFile(config,JSON.stringify({destination:path.join(dir,'out'),extra:true}));assert.throws(()=>r.explicitDestination(dir));
 await fs.writeFile(config,JSON.stringify({destination:path.join(dir,'out')}));assert.throws(()=>r.explicitDestination(dir));await fs.mkdir(path.join(dir,'out'));assert.equal(r.explicitDestination(dir),path.join(dir,'out'));
}));
test('exclusive sync idempotent for same hash and never overwrites different bytes',()=>fixture(async dir=>{
 const source=path.join(dir,id.filename),target=path.join(dir,'out',id.filename),bytes=Buffer.from('synthetic test only');
 await fs.writeFile(source,bytes);const digest=sha(bytes);
 assert.deepEqual(await r.publishCopy(source,target,digest),{copied:true,sha256:digest});
 assert.deepEqual(await r.publishCopy(source,target,digest),{copied:false,sha256:digest});
 assert.deepEqual(await fs.readFile(target),bytes);
 await fs.writeFile(target,'different');await assert.rejects(r.publishCopy(source,target,digest),/Refusing to overwrite/);
 assert.equal(await fs.readFile(target,'utf8'),'different');assert.deepEqual(await fs.readFile(source),bytes);
 await assert.rejects(r.publishCopy(source,target,'A'.repeat(64)),/Source SHA256 mismatch/);
 assert.deepEqual((await fs.readdir(path.dirname(target))).sort(),[id.filename]);
}));
test('checksum receipt validates exact basename and refuses changing an existing digest',()=>fixture(async dir=>{
 const source=path.join(dir,id.filename);await fs.writeFile(source,'synthetic');
 const digest=await r.hashFile(source);await r.writeReceipt(source,digest);assert.equal(await r.readReceipt(source),digest);
 await r.writeReceipt(source,digest);await assert.rejects(r.writeReceipt(source,'a'.repeat(64)),/different release checksum/);
 await fs.writeFile(source+'.sha256',digest+'  unrelated-LOCAL.vsix\n');
 await assert.rejects(r.readReceipt(source),/Invalid release checksum/);
}));
test('ZIP validation rejects unknown/untracked entries, test env, legacy and unsafe identity',()=>fixture(async dir=>{
 const normal={...meta,'extension/readme.md':'synthetic','extension/LICENSE.txt':'MIT fixture','extension/media/studio.js':'public fixture'};
 const file=path.join(dir,'synthetic.zip');await makeZip(file,normal);
 const files=await r.zipFiles(file);assert.deepEqual(r.validateEntries(files,id,tracked,{verifyVendor:false,required:requirements}),{entries:Object.keys(normal).length});
 const bad=(extra)=>new Map([...files,...Object.entries(extra).map(([k,v])=>[k,Buffer.from(v)])]);
 for(const [name,v] of [['extension/release-sync.local.json','{}'],['extension/media/new-untracked.js','untracked'],['extension/src/private.ts','private'],['extension/legacy/runtime.js','legacy']])
   assert.throws(()=>r.validateEntries(bad({[name]:v}),id,tracked,{verifyVendor:false,required:requirements}),/untracked|disallowed/);
 for(const unsafe of ['BLS_TEST_WORKSPACE','legacy/dist/extension','bilingualStudio.legacy.x','LOCAL-DIAGNOSTIC','LOCAL-FIX-VERIFY','BLS_PRIVATE_FIX','"'+'a'.repeat(64)+'"'])
   assert.throws(()=>r.validateEntries(bad({'extension/dist/extension.js':meta['extension/dist/extension.js']+' '+unsafe}),id,tracked,{verifyVendor:false,required:requirements}),/safety guards|test\/legacy/);
 assert.throws(()=>r.validateEntries(bad({'extension/package.json':JSON.stringify({...manifest,version:'1.2.4'})}),id,tracked,{verifyVendor:false,required:requirements}),/identity|production policy/);
 assert.throws(()=>r.validateEntries(bad({'extension.vsixmanifest':'<Identity Id="bilingual-latex-studio" Publisher="bls-test-only" Version="1.2.3"/>'}),id,tracked,{verifyVendor:false,required:requirements}),/XML identity/);
 assert.throws(()=>r.validateEntries(bad({'extension/readme.md':dir.replace(/\\/g,'\\\\')}),id,tracked,{verifyVendor:false,required:requirements,privatePaths:[dir]}),/private local path/);
 const duplicate=path.join(dir,'duplicate.zip');await makeZip(duplicate,{'extension/media/studio.js':'a','extension/MEDIA/STUDIO.JS':'b'});
 await assert.rejects(r.zipFiles(duplicate),/Unsafe/);
}));
