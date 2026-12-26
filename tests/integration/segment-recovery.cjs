'use strict';
// Actual installed VS Code regression for 0.2.2. All texts, endpoints and replies are synthetic.
const assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto'),http=require('node:http'),vscode=require('vscode');
const delay=ms=>new Promise(r=>setTimeout(r,ms));
const hash=p=>crypto.createHash('sha256').update(fs.readFileSync(p)).digest('hex');
const locks=t=>t.match(/\[\[LOCK_[A-Za-z0-9_-]+\]\]/g)||[];
async function until(fn,label,ms=20000){let x;const end=Date.now()+ms;while(Date.now()<end){if(x=await fn())return x;await delay(80);}throw Error('Timeout: '+label);}
async function run(){
 const report={passed:0,failures:0,skipped:0,tests:[],environment:{vscode:vscode.version,mode:'isolated actual installed TEST-ONLY VSIX; loopback HTTP; no external service'}},project=process.env.BLS_TEST_PROJECT,workspace=process.env.BLS_TEST_WORKSPACE;
 const records=[],originals=new Map();let server,controller;const control='A stable synthetic control paragraph remains unchanged.';
 const make=phase=>String.raw`The 12.5 ms synthetic ${phase} case uses 32 units. A second setup consumes 64 tokens. An auxiliary model uses $M(q)=2q$. The test stores 128 MiB. A separate panel reports 256 MiB. Additional observations count 17 samples. The final statistic reaches 93.2\%.`;
 const cases=['direct','recover','reject'];
 const translated=g=>'\u8bd1\u6587 '+g.text;
 const count=phase=>records.filter(r=>r.phase===phase).length;
 async function test(name,fn){try{await fn();report.passed++;report.tests.push({name,status:'PASS'});console.log('[PASS] '+name);}catch(e){report.failures++;report.tests.push({name,status:'FAIL',error:String(e.stack||e)});console.error('[FAIL] '+String(e.stack||e));}}
 async function open(name,paragraphs){const file=path.join(workspace,name),source=['\\documentclass{article}','\\begin{document}','',paragraphs.join('\r\n\r\n'),'','\\end{document}',''].join('\r\n');if(!fs.existsSync(file))fs.writeFileSync(file,source,'utf8');const d=await vscode.workspace.openTextDocument(vscode.Uri.file(file));originals.set(file,{hash:hash(file),source,doc:d});await vscode.window.showTextDocument(d,{preview:false,preserveFocus:false});await controller.openDocument(d,false);return d;}
 const blocks=async()=> (await controller.snapshot()).blocks.filter(b=>b.editable);
 async function settled(expected){return until(async()=>{const b=await blocks();return b.length===expected&&b.every(x=>['synced','failed'].includes(x.status))&&b;},'all expected paragraphs reached terminal status');}
 function assertSources(){for(const [file,o] of originals){assert.equal(hash(file),o.hash,'source bytes changed');assert.equal(o.doc.getText(),o.source,'source buffer changed');assert.equal(o.doc.isDirty,false,'source unexpectedly dirty');}}
 function assertLocks(b,phase){const first=records.find(r=>r.phase===phase);assert.ok(first&&first.lockCount>=8,'fixture failed to force high-lock protocol');assert.equal(locks(b.chinese).length,first.lockCount);assert.deepEqual(locks(b.chinese),b.atoms.map(a=>'[[LOCK_'+a.id+']]'));assert.ok(!/^\s*The\b/u.test(b.chinese),'English article survived local omission');assert.ok(b.atoms.some(a=>a.kind==='math'&&a.text.includes('M(q)=2q')),'formula protected atom missing');assert.ok(b.atoms.some(a=>a.kind==='number'&&a.text.includes('12.5')),'numeric protected atom missing');}
 try{
  report.environment.vsixSha256=hash(process.env.BLS_TEST_VSIX);
  server=http.createServer((req,res)=>{const chunks=[];req.on('data',c=>chunks.push(c));req.on('end',()=>{try{
   const body=JSON.parse(Buffer.concat(chunks).toString('utf8')),p=JSON.parse(body.messages.find(m=>m.role==='user').content);
   assert.equal(req.headers.authorization,undefined);assert.ok(!p.sentences,'seven sentence fixture must use paragraph protocol');assert.equal(typeof p.text,'string');
   const phase=cases.find(x=>p.text.includes('synthetic '+x+' case'))||(p.text===control?'control':'other'),previous=count(phase),gaps=Array.isArray(p.gaps)?p.gaps:[];
   records.push({phase,structured:Array.isArray(p.gaps),lockCount:locks(p.text).length,gapIds:gaps.map(g=>g.id),isolatedArticle:gaps.some(g=>/^\s*The\s*$/.test(g.text)),literalNumericLeak:gaps.some(g=>/12\.5|93\.2|M\(q\)=2q/.test(g.text))});
   let response;
   if(phase==='control')response={translation:'\u7a33\u5b9a\u7684\u5408\u6210\u5bf9\u7167\u6bb5\u843d\u3002'};
   else if(gaps.length){let real=gaps.filter(g=>!/^\s*The\s*$/.test(g.text));if(phase==='recover'&&previous===0)real=real.slice(0,-1); // omit a substantive ID; fallback must recover.
    if(phase==='reject'){ // duplicate a substantive ID, then omit one; neither response may pass.
     real=previous===0?[...real.slice(0,-1),real[0]]:real.slice(0,-1);
    }
    const legacy=body.messages.find(m=>m.role==='system').content.includes('"id":"g0","translation"');
    response={segments:real.map(g=>legacy?{id:g.id,translation:translated(g)}:[g.id,translated(g)])};
   }else response={translation:'\u8bd1\u6587 '+p.text};
   res.writeHead(200,{'content-type':'application/json'});res.end(JSON.stringify({choices:[{message:{content:JSON.stringify(response)},finish_reason:'stop'}]}));
  }catch(e){records.push({phase:'malformed-test-request',error:String(e.message)});res.writeHead(400);res.end('{}');}});});
  await new Promise((r,j)=>{server.once('error',j);server.listen(0,'127.0.0.1',r);});const endpoint='http://127.0.0.1:'+server.address().port+'/v1';
  const pkg=JSON.parse(fs.readFileSync(process.env.BLS_TEST_MANIFEST||path.join(project,'package.json'),'utf8')),ext=vscode.extensions.getExtension(pkg.publisher+'.'+pkg.name);assert.ok(ext);assert.notEqual(path.resolve(ext.extensionPath),path.resolve(project));report.environment.extensionVersion=ext.packageJSON.version;
  const cfg=vscode.workspace.getConfiguration('bilingualStudio');await cfg.update('providerMode','mock',vscode.ConfigurationTarget.Global);await cfg.update('baseUrl',endpoint,vscode.ConfigurationTarget.Global);await cfg.update('model','synthetic-022-segment-regression',vscode.ConfigurationTarget.Global);await cfg.update('providerMode','openai',vscode.ConfigurationTarget.Global);controller=(await ext.activate()).controller;assert.ok(controller);await controller.authorizeEndpointForTests(endpoint);await delay(400);
  let controlChinese;
  await test('cache baseline control paragraph is translated once using actual loopback provider',async()=>{await open('segment-control.tex',[control]);const [b]=await settled(1);assert.equal(b.status,'synced');assert.equal(count('control'),1);controlChinese=b.chinese;await controller.flushPersistence();assertSources();});
  await test('isolated leading definite article is omitted in seven-sentence high-lock paragraph; one real HTTP, cached neighbor untouched',async()=>{await open('segment-direct.tex',[control,make('direct')]);const b=await settled(2),a=b.find(x=>x.source.includes('synthetic direct case')),c=b.find(x=>x.source===control);assert.ok(a&&c);assert.equal(a.status,'synced');assert.equal(c.status,'synced');assert.equal(c.chinese,controlChinese);assert.equal(count('control'),1);assert.equal(count('direct'),1);const req=records.find(x=>x.phase==='direct');assert.equal(req.structured,true);assert.equal(req.isolatedArticle,false);assert.equal(req.literalNumericLeak,false);assertLocks(a,'direct');assertSources();report.environment.direct={requests:1,lockCount:req.lockCount,articleOmitted:true,cachedNeighborRequests:0};});
  await test('missing substantive segment ID triggers exactly one safe alternative and preserves all locks without translating cached neighbor',async()=>{await open('segment-recover.tex',[control,make('recover')]);const b=await settled(2),a=b.find(x=>x.source.includes('synthetic recover case'));assert.ok(a);assert.equal(a.status,'synced');assert.equal(count('recover'),2);assert.equal(count('control'),1);assert.ok(records.filter(x=>x.phase==='recover').every(x=>x.structured&&!x.isolatedArticle&&!x.literalNumericLeak));assertLocks(a,'recover');await controller.flushPersistence();await controller.reopenForTests();const again=await settled(2);assert.equal(again.find(x=>x.source.includes('synthetic recover case')).chinese,a.chinese);await delay(600);assert.equal(count('recover'),2);assert.equal(count('control'),1);assertSources();report.environment.recovery={requests:2,cacheReopenRequests:0,cachedNeighborRequests:0,sourceUnchanged:true};});
  await test('duplicate and missing substantive IDs still fail closed after one bounded retry; previous cached paragraph remains valid',async()=>{await open('segment-reject.tex',[control,make('reject')]);const b=await settled(2),a=b.find(x=>x.source.includes('synthetic reject case')),c=b.find(x=>x.source===control);assert.ok(a&&c);assert.equal(a.status,'failed');assert.equal(a.translationReady,false);assert.equal(c.chinese,controlChinese);assert.equal(c.status,'synced');assert.equal(count('reject'),2);await delay(1000);assert.equal(count('reject'),2);assert.equal(count('control'),1);assertSources();report.environment.rejected={requests:2,translated:false,cachedNeighborRequests:0,sourceUnchanged:true};});
  assert.equal(records.filter(x=>x.phase==='other'||x.phase==='malformed-test-request').length,0);report.environment.totalHTTP=records.length;report.environment.requestCounts=Object.fromEntries(['control',...cases].map(x=>[x,count(x)]));
 }catch(e){report.failures++;report.tests.push({name:'regression infrastructure',status:'FAIL',error:String(e.stack||e)});console.error('[FAIL] '+String(e.stack||e));}finally{try{controller?.dispose();}catch{}if(server)await new Promise(r=>{server.closeAllConnections?.();server.close(r)});fs.writeFileSync(process.env.BLS_TEST_REPORT,JSON.stringify(report,null,2));}if(report.failures)throw Error('segment recovery regression failed');
}
module.exports={run};
