'use strict';
// Import the publisher's exact released artifact locally. Public Git deliberately
// does not redistribute the original VSIX or any extracted third-party assets.
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const yauzl = require('yauzl');
const root = path.resolve(__dirname, '..');
const legacy = path.join(root, 'legacy');
const expected = 'f4ddc15ef7d4d10ef2f8085bc4c25cb388c452a3e918212005ba477ebd456a1e';
const expectedBundle = 'e3c5107aee484d857ba3a505f6178e3bfbd21bcb1be1827ac421fd974dbd1d89';
const expectedLicense = 'd587cfba6f83388d839f8932030fdd30d7b6f07e2b97fe16fc648a90d72bdf90';
const release = 'https://github.com/yangkaixin233/PaperMirror/releases/tag/v1.0.3';
const sha = bytes => crypto.createHash('sha256').update(bytes).digest('hex');
const usage = `Usage: npm run legacy:import -- <papermirror-vscode-1.0.3.vsix>\nOfficial release: ${release}\nExpected SHA256: ${expected}`;
const fail = message => { throw new Error(message); };
function inside(base, rel) {
  if (typeof rel !== 'string' || !rel || rel.includes('\\') || rel.split('/').some(p => !p || p === '.' || p === '..' || p.includes(':'))) fail('Invalid archive path.');
  const destination = path.resolve(base, ...rel.split('/'));
  const relative = path.relative(base, destination);
  if (!relative || relative === '..' || relative.startsWith('..' + path.sep) || path.isAbsolute(relative)) fail('Archive path escapes import root.');
  return destination;
}
function write(base, rel, bytes) {
  const destination = inside(base, rel);
  fs.mkdirSync(path.dirname(destination), {recursive:true});
  fs.writeFileSync(destination, bytes, {flag:'wx'});
}
function readMembers(bytes) {
  return new Promise((resolve, reject) => {
    yauzl.fromBuffer(bytes, {lazyEntries:true, decodeStrings:true, validateEntrySizes:true, strictFileNames:true}, (err, zip) => {
      if (err) return reject(err);
      const entries = new Map(); let total = 0, settled = false;
      const abort = e => { if (settled) return; settled = true; try {zip.close();} catch {} reject(e); };
      zip.on('error', abort);
      zip.on('end', () => { if (!settled) {settled=true;resolve(entries);} });
      zip.on('entry', entry => {
        const name = entry.fileName;
        const needed = name === 'extension/dist/extension.js' || /^extension\/(?:LICENSE\.md|readme\.md|changelog\.md|package\.json)$/.test(name) || (name.startsWith('extension/media/') && !name.endsWith('/'));
        if (!needed) return zip.readEntry();
        try {
          inside(root, name);
          if (entries.has(name) || entry.uncompressedSize > 16 * 1024 * 1024 || (total += entry.uncompressedSize) > 128 * 1024 * 1024) fail('Invalid or oversized archive member.');
        } catch (e) { return abort(e); }
        zip.openReadStream(entry, (error, stream) => {
          if (error) return abort(error);
          const parts=[];
          stream.on('data', p => parts.push(p));
          stream.on('error', abort);
          stream.on('end', () => { if (settled) return; const data=Buffer.concat(parts); if (data.length !== entry.uncompressedSize) return abort(new Error('Archive member length mismatch.')); entries.set(name,data);zip.readEntry(); });
        });
      });
      zip.readEntry();
    });
  });
}
function safelyRemoveStage(stage) {
  if (!fs.existsSync(stage)) return;
  const real = fs.realpathSync(stage), parent = fs.realpathSync(root);
  if (path.dirname(real) !== parent || !path.basename(real).startsWith('.legacy-import-')) fail('Unexpected import staging path; retained for inspection.');
  fs.rmSync(real, {recursive:true,force:true});
}
async function main() {
  const arg=process.argv[2];
  if (!arg || process.argv.length!==3 || arg==='--help') { console.log(usage); if(arg!=='--help') process.exitCode=1; return; }
  const input=path.resolve(arg);
  const stat=fs.statSync(input);
  if (!stat.isFile() || stat.size!==19956758) fail('Expected the exact published PaperMirror v1.0.3 VSIX.');
  const bytes=fs.readFileSync(input);
  if (sha(bytes)!==expected) fail('VSIX SHA256 mismatch; nothing imported.');
  if (fs.existsSync(legacy) && fs.lstatSync(legacy).isSymbolicLink()) fail('Refusing symbolic legacy directory.');
  if (fs.existsSync(path.join(legacy,'recovered','manifest.json')) && fs.existsSync(path.join(legacy,'media','vendor','mathjax','tex-svg-nofont.js'))) {
    const old=JSON.parse(fs.readFileSync(path.join(legacy,'recovered','manifest.json'),'utf8'));
    if(old.assetSha256!==expected || old.bundleSha256!==expectedBundle) fail('Existing imported baseline differs; use a clean checkout.');
    console.log('Verified publisher artifact; matching local baseline already imported. No files overwritten.');return;
  }
  for(const name of ['recovered','media','provenance']) if(fs.existsSync(path.join(legacy,name)))fail('Partial legacy baseline exists; use a clean checkout (no files overwritten).');
  const entries=await readMembers(bytes);
  function get(name){const data=entries.get(name);if(!data)fail('Required published member missing: '+name);return data;}
  const original=get('extension/dist/extension.js'),license=get('extension/LICENSE.md');
  if(sha(original)!==expectedBundle || sha(license)!==expectedLicense)fail('Published code or MIT license checksum mismatch.');
  const existingLicense=path.join(legacy,'LICENSE.md');
  if(fs.existsSync(existingLicense)&&sha(fs.readFileSync(existingLicense))!==expectedLicense)fail('Existing MIT notice differs; retained unchanged.');
  const source=original.toString('utf8'),lines=source.match(/[^\r\n]*(?:\r\n|\r|\n)|[^\r\n]+$/gu)||[];
  if(Buffer.from(lines.join(''),'utf8').compare(original)!==0)fail('Unable to preserve exact upstream source bytes.');
  const apiStart=lines.findIndex(l=>l.startsWith('// src/extension.ts'));
  const vendorStart=lines.findIndex(l=>l.startsWith('// ../../node_modules/undici/'));
  if(vendorStart<1 || apiStart<=vendorStart)fail('Unrecognized publisher bundle layout.');
  const starts=[0,...lines.flatMap((l,i)=>i<vendorStart&&l.startsWith('// ../core/dist/')?[i]:[]),vendorStart,...lines.flatMap((l,i)=>i>=apiStart&&l.startsWith('// src/')?[i]:[]),lines.length];
  if(starts.some((v,i)=>i>0&&v<=starts[i-1]))fail('Invalid bundle partition.');
  const stage=fs.mkdtempSync(path.join(root,'.legacy-import-'));
  try {
    const fragments=[],coreFragments=[];
    for(let j=0;j<starts.length-1;j++){
      const a=starts[j],b=starts[j+1];
      let rel;
      if(a===0)rel='recovered/core/00-runtime.cjs';
      else if(a<vendorStart)rel=`recovered/core/${String(j).padStart(2,'0')}-${path.posix.basename(lines[a].trim().slice(3))}.cjs`;
      else if(a===vendorStart)rel='recovered/vendor/undici-bundled.cjs';
      else rel=`recovered/host/${String(j).padStart(2,'0')}-${path.posix.basename(lines[a].trim().slice(3))}.cjs`;
      const chunk=Buffer.from(lines.slice(a,b).join(''),'utf8');write(stage,rel,chunk);
      fragments.push({path:rel,startLine:a+1,endLine:b,sha256:sha(chunk),bytes:chunk.length});if(a<vendorStart)coreFragments.push(rel);
    }
    for(const [name,data] of entries){
      if(!name.startsWith('extension/media/'))continue;
      const rel=name.slice('extension/'.length),parts=rel.split('/');
      write(stage,parts.length===2&&rel.endsWith('.js')?'recovered/'+rel:rel,data);
    }
    for(const n of ['LICENSE.md','readme.md','changelog.md','package.json'])write(stage,'provenance/upstream-'+n,get('extension/'+n));
    const manifest={upstream:'PaperMirror v1.0.3',assetSha256:expected,bundleSha256:expectedBundle,fragments,coreFragments,note:'Recovered author bundle portions with original lexical scope. Build concatenates in exact order; not author TypeScript sources.'};
    write(stage,'recovered/manifest.json',JSON.stringify(manifest,null,2));
    if(fragments.length!==31||coreFragments.length!==14||!fs.existsSync(inside(stage,'media/vendor/mathjax/tex-svg-nofont.js')))fail('Unexpected imported asset layout.');
    fs.mkdirSync(legacy,{recursive:true});
    for(const name of ['recovered','media','provenance']){
      const destination=inside(root,'legacy/'+name);
      if(fs.existsSync(destination))fail('Existing local output found; not overwritten.');
      fs.renameSync(inside(stage,name),destination);
    }
    if(!fs.existsSync(existingLicense))fs.writeFileSync(existingLicense,license,{flag:'wx'});
    console.log(`Imported ${fragments.length} exact publisher fragments and local rendering assets. Imported files are ignored by Git.`);
  } finally { safelyRemoveStage(stage); }
}
main().catch(e=>{console.error(e instanceof Error?e.message:'Legacy import failed.');process.exitCode=1;});
