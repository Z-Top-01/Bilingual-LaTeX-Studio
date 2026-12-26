'use strict';
// Actual installed host/HTTP integration with wholly synthetic LaTeX and loopback only.
const assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto'),http=require('node:http'),vscode=require('vscode');
const delay=ms=>new Promise(r=>setTimeout(r,ms));
const hash=p=>crypto.createHash('sha256').update(fs.readFileSync(p)).digest('hex');
const locks=t=>t.match(/\[\[LOCK_[A-Za-z0-9_-]+\]\]/g)||[];
async function until(fn,label,ms=20000){const end=Date.now()+ms;while(Date.now()<end){const x=await fn();if(x)return x;await delay(80);}throw Error('Timeout: '+label);}
async function run(){
 const project=process.env.BLS_TEST_PROJECT,workspace=process.env.BLS_TEST_WORKSPACE,report={passed:0,failures:0,skipped:0,tests:[],environment:{vscode:vscode.version,mode:'actual installed test-only VSIX; typed regions and sparse fallback over loopback HTTP'}};
 const records=[],files=new Map(),phases=['direct','recover','duplicate','inject'];let controller,server;
 const control='A synthetic stable control paragraph remains unchanged.';
 const make=phase=>`A synthetic region ${phase} case reports 42 units and offers\r\n  an elementary description using $x+1$ and a stable baseline.`;
 const count=p=>records.filter(r=>r.phase===p).length;
 async function test(name,fn){try{await fn();report.passed++;report.tests.push({name,status:'PASS'});console.log('[PASS] '+name);}catch(e){report.failures++;report.tests.push({name,status:'FAIL',error:String(e.stack||e)});console.error('[FAIL] '+String(e.stack||e));}}
 async function open(name,paragraphs){const file=path.join(workspace,name),source=['\\documentclass{article}','\\begin{document}','',paragraphs.join('\r\n\r\n'),'','\\end{document}',''].join('\r\n');fs.writeFileSync(file,source,'utf8');const doc=await vscode.workspace.openTextDocument(vscode.Uri.file(file));files.set(file,{source,hash:hash(file),doc});await vscode.window.showTextDocument(doc,{preview:false,preserveFocus:false});await controller.openDocument(doc,false);return doc;}
 async function terminal(n){return until(async()=>{const s=await controller.snapshot(),a=s.blocks.filter(b=>b.editable);return a.length===n&&a.every(b=>['synced','failed'].includes(b.status))&&a;},'expected paragraphs terminal');}
 function unchanged(){for(const [file,f] of files){assert.equal(hash(file),f.hash);assert.equal(f.doc.getText(),f.source);assert.equal(f.doc.isDirty,false);}}
 function validLocks(b){assert.deepEqual(locks(b.chinese),b.atoms.map(a=>'[[LOCK_'+a.id+']]'));assert.equal(b.atoms.filter(a=>a.kind==='number'&&a.text==='42').length,1);assert.equal(b.atoms.filter(a=>a.kind==='math'&&a.text==='$x+1$').length,1);}
 try{
  report.environment.vsixSha256=hash(process.env.BLS_TEST_VSIX);
  server=http.createServer((req,res)=>{const chunks=[];req.on('data',c=>chunks.push(c));req.on('end',()=>{try{
   const body=JSON.parse(Buffer.concat(chunks).toString('utf8')),p=JSON.parse(body.messages.find(x=>x.role==='user').content);assert.equal(req.headers.authorization,undefined);assert.equal(typeof p.text,'string');assert.ok(!p.sentences);
   const phase=phases.find(q=>p.text.includes('synthetic region '+q+' case'))||(p.text===control?'control':'other'),mode=Array.isArray(p.regions)?'region':Array.isArray(p.gaps)?'sparse':'flat',sourceLocks=locks(p.text),kinds=p.lockKinds||[],typed=sourceLocks.length===kinds.length;
   const hard=sourceLocks.filter((_,i)=>kinds[i]!=='whitespace');const regionTokens=(p.regions||[]).flatMap(r=>locks(r.text)),joined=(p.regions||[]).filter(r=>r.text.split(/\[\[LOCK_[A-Za-z0-9_-]+\]\]/u).filter(x=>/\p{L}/u.test(x)).length>=2).length;
   records.push({phase,mode,typed,kinds,hardCount:hard.length,joinedRegions:joined,hardTokenLeaked:regionTokens.some(x=>hard.includes(x)),actualNumberOrFormulaLeaked:(p.regions||[]).some(r=>/42|x\+1/.test(r.text))});
   let out;
   if(mode==='region'){
    let arr=p.regions.map(r=>[r.id,'\u8bd1\u6587 '+r.text]);
    if(phase==='recover')arr=arr.slice(0,-1); // one missing region triggers sparse fallback
    if(phase==='duplicate')arr=[...arr.slice(0,-1),arr[0]];
    if(phase==='inject')arr[0]=[arr[0][0],arr[0][1]+hard[0]]; // inject known hard anchor into a region
    out={regions:arr};
   }else if(mode==='sparse'){
    let arr=p.gaps.map(g=>({id:g.id,translation:'\u8bd1\u6587 '+g.text}));if(phase==='duplicate'||phase==='inject')arr=arr.slice(0,-1);out={segments:arr};
   }else out={translation:'\u8bd1\u6587 '+p.text};
   res.writeHead(200,{'content-type':'application/json'});res.end(JSON.stringify({choices:[{message:{content:JSON.stringify(out)},finish_reason:'stop'}]}));
  }catch(e){records.push({phase:'bad-request',error:String(e.message)});res.writeHead(400);res.end('{}');}});});await new Promise((r,j)=>{server.once('error',j);server.listen(0,'127.0.0.1',r);});const endpoint='http://127.0.0.1:'+server.address().port+'/v1';
  const pkg=JSON.parse(fs.readFileSync(process.env.BLS_TEST_MANIFEST||path.join(project,'package.json'),'utf8')),ext=vscode.extensions.getExtension(pkg.publisher+'.'+pkg.name);assert.ok(ext);assert.notEqual(path.resolve(ext.extensionPath),path.resolve(project));report.environment.extensionVersion=ext.packageJSON.version;const cfg=vscode.workspace.getConfiguration('bilingualStudio');await cfg.update('providerMode','mock',vscode.ConfigurationTarget.Global);await cfg.update('baseUrl',endpoint,vscode.ConfigurationTarget.Global);await cfg.update('model','synthetic-regions-loopback',vscode.ConfigurationTarget.Global);await cfg.update('providerMode','openai',vscode.ConfigurationTarget.Global);controller=(await ext.activate()).controller;assert.ok(controller);await controller.authorizeEndpointForTests(endpoint);await delay(400);
  let controlValue;
  await test('seed stable ordinary paragraph for cache reuse',async()=>{await open('region-control.tex',[control]);const [a]=await terminal(1);assert.equal(a.status,'synced');assert.equal(count('control'),1);controlValue=a.chinese;await controller.flushPersistence();unchanged();});
  function assertRegion(p){const first=records.find(r=>r.phase===p);assert.equal(first.mode,'region');assert.ok(first.typed);assert.equal(first.hardCount,2);assert.ok(first.joinedRegions>=1);assert.equal(first.hardTokenLeaked,false);assert.equal(first.actualNumberOrFormulaLeaked,false);}
  async function check(phase,status){await open('region-'+phase+'.tex',[control,make(phase)]);const b=await terminal(2),a=b.find(x=>x.source.includes('synthetic region '+phase+' case')),c=b.find(x=>x.source===control);assert.ok(a&&c);assert.equal(a.status,status);assert.equal(c.status,'synced');assert.equal(c.chinese,controlValue);assert.equal(count('control'),1);assertRegion(phase);unchanged();return a;}
  await test('typed region groups separated lexical fragments and holds hard anchors locally; one actual HTTP; cache reopen zero',async()=>{const a=await check('direct','synced');assert.equal(count('direct'),1);validLocks(a);await controller.flushPersistence();await controller.reopenForTests();const b=await terminal(2);assert.equal(b.find(x=>x.source.includes('synthetic region direct case')).chinese,a.chinese);await delay(450);assert.equal(count('direct'),1);assert.equal(count('control'),1);unchanged();report.environment.direct={requests:1,cacheReopenRequests:0,hardAnchorsPreserved:true};});
  await test('missing region ID retries exactly one sparse fallback, with all source locks and cached neighbor intact',async()=>{const a=await check('recover','synced');assert.deepEqual(records.filter(r=>r.phase==='recover').map(r=>r.mode),['region','sparse']);assert.equal(count('recover'),2);validLocks(a);await controller.flushPersistence();await controller.reopenForTests();const b=await terminal(2);assert.equal(b.find(x=>x.source.includes('synthetic region recover case')).chinese,a.chinese);await delay(450);assert.equal(count('recover'),2);unchanged();report.environment.recovery={requests:2,cacheReopenRequests:0,hardAnchorsPreserved:true};});
  await test('duplicate region IDs followed by missing sparse IDs fail closed; no extra request or source mutation',async()=>{const a=await check('duplicate','failed');assert.equal(a.translationReady,false);assert.deepEqual(records.filter(r=>r.phase==='duplicate').map(r=>r.mode),['region','sparse']);await delay(650);assert.equal(count('duplicate'),2);unchanged();});
  await test('hard-anchor token injected into translated region is rejected; malformed sparse alternative fail closed',async()=>{const a=await check('inject','failed');assert.equal(a.translationReady,false);assert.deepEqual(records.filter(r=>r.phase==='inject').map(r=>r.mode),['region','sparse']);await delay(650);assert.equal(count('inject'),2);unchanged();});
  assert.equal(records.filter(r=>['other','bad-request'].includes(r.phase)).length,0);report.environment.requestCounts=Object.fromEntries(['control',...phases].map(x=>[x,count(x)]));report.environment.regionEvidence=records.filter(r=>r.mode==='region').map(({phase,typed,hardCount,joinedRegions,hardTokenLeaked,actualNumberOrFormulaLeaked})=>({phase,typed,hardCount,joinedRegions,hardTokenLeaked,actualNumberOrFormulaLeaked}));report.environment.totalHTTP=records.length;
 }catch(e){report.failures++;report.tests.push({name:'typed region integration infrastructure',status:'FAIL',error:String(e.stack||e)});console.error('[FAIL] '+String(e.stack||e));}finally{try{controller?.dispose();}catch{}if(server)await new Promise(r=>{server.closeAllConnections?.();server.close(r)});fs.writeFileSync(process.env.BLS_TEST_REPORT,JSON.stringify(report,null,2));}if(report.failures)throw Error('typed region regression failed');
}
module.exports={run};
