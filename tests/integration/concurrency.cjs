const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const crypto=require('node:crypto');
const http=require('node:http');
const vscode=require('vscode');
const delay=ms=>new Promise(r=>setTimeout(r,ms));
async function until(fn,desc,timeout=15000){let last;const end=Date.now()+timeout;while(Date.now()<end){try{last=await fn();if(last)return last;}catch(e){last=e;}await delay(50);}throw Error('Timeout: '+desc+'; last '+String(last));}
async function run(){
 const project=process.env.BLS_TEST_PROJECT,workspace=process.env.BLS_TEST_WORKSPACE,reportFile=process.env.BLS_TEST_REPORT;
 const report={passed:0,failures:0,skipped:0,tests:[],environment:{vscode:vscode.version,node:process.version,mode:'installed VSIX, real isolated VS Code, loopback HTTP mock; no real API'}};
 const records=[];let active=0,peak=0,server,controller,ctx,C,ext,key,doc;
 const cfg=vscode.workspace.getConfiguration('bilingualStudio');
 async function test(name,fn){try{await fn();report.passed++;report.tests.push({name,status:'PASS'});console.log('[PASS] '+name);}catch(e){report.failures++;report.tests.push({name,status:'FAIL',error:String(e.stack||e)});console.error('[FAIL] '+name+' '+String(e.stack||e));}}
 function alphabet(n){return String.fromCharCode(97+Math.floor(n/26),97+n%26);}
 function paragraphs(prefix,n){return Array.from({length:n},(_,i)=>prefix+' token '+alphabet(i)+' is a synthetic statement.');}
 const source=ps=>String.raw`\documentclass{article}
\begin{document}
`+'\n'+ps.join('\n\n')+'\n'+String.raw`\end{document}
`;
 function pending(route){return records.filter(r=>!r.done&&(!route||r.route===route));}
 function settle(r,cancel){if(r.done)return;r.done=true;r.cancelled=!!cancel;active--;}
 function respond(r,status=200,headers={}){
  if(r.done)return;settle(r,false);r.status=status;r.respondedAt=Date.now();
  r.res.writeHead(status,{'content-type':'application/json',...headers});
  r.res.end(JSON.stringify(status===200?{choices:[{message:{content:JSON.stringify({translation:'Translated '+r.text})},finish_reason:'stop'}]}:{error:{code:'synthetic_'+status,message:'Synthetic controlled error'}}));
 }
 function destroy(r){if(r.done)return;r.status='network';r.req.socket.destroy();}
 async function count(n,desc){return until(()=>records.length>=n&&records.length,desc,15000);}
 async function quiet(n,ms,desc){await delay(ms);assert.equal(records.length,n,desc);}
 async function fillAll(base,expected,desc){
  await until(async()=>{for(const r of pending().reverse())respond(r);const s=await controller.snapshot();const e=s.blocks.filter(b=>b.editable);return records.length===base+expected&&e.length>=expected&&e.every(b=>b.status==='synced')&&s;},desc,20000);
 }
 async function open(name,ps){
  const file=path.join(workspace,name);fs.writeFileSync(file,source(ps),'utf8');
  doc=await vscode.workspace.openTextDocument(vscode.Uri.file(file));await vscode.window.showTextDocument(doc,{preview:false,preserveFocus:false});
  await controller.openDocument(doc,false);return doc;
 }
 async function newHost(cap,route){
  if(controller){try{await controller.flushPersistence();}catch{}controller.dispose();}
  for(const r of pending())respond(r);await until(()=>active===0,'prior HTTP requests settled');
  await cfg.update('providerMode','mock',vscode.ConfigurationTarget.Global);
  await cfg.update('baseUrl','http://127.0.0.1:'+server.address().port+route+'/v1',vscode.ConfigurationTarget.Global);
  await cfg.update('model','parallel-loopback-model',vscode.ConfigurationTarget.Global);
  await cfg.update(key,cap,vscode.ConfigurationTarget.Global);
  await cfg.update('providerMode','openai',vscode.ConfigurationTarget.Global);
  controller=new C(ctx);await controller.init();await controller.authorizeEndpointForTests('http://127.0.0.1:'+server.address().port+route+'/v1');await delay(400);
 }
 async function snapshot(){return await controller.snapshot();}
 async function pause(){return until(async()=>{const s=await snapshot();return s.notice&&/401|429|\u6682\u505c|\u7f51\u7edc|\u8fde\u63a5/.test(s.notice)&&s;},'provider failure pauses queue',15000);}
 try{
  report.environment.vsixSha256=crypto.createHash('sha256').update(fs.readFileSync(process.env.BLS_TEST_VSIX)).digest('hex');
  server=http.createServer((req,res)=>{
   const chunks=[];req.on('data',c=>chunks.push(c));req.on('end',()=>{try{
    const body=JSON.parse(Buffer.concat(chunks).toString('utf8')),u=JSON.parse(body.messages.find(m=>m.role==='user').content);
    assert.equal(typeof u.text,'string');assert.equal(req.headers.authorization,undefined);assert.ok(req.url.startsWith('/'));
    const r={id:records.length+1,route:req.url,text:u.text,t:Date.now(),req,res,done:false,cancelled:false};
    records.push(r);active++;peak=Math.max(peak,active);
    res.on('close',()=>{if(!r.done)settle(r,true);});
   }catch{res.writeHead(400);res.end('{}');}});
  });
  await new Promise((r,j)=>{server.once('error',j);server.listen(0,'127.0.0.1',r)});
  await test('default is 30; peak exactly 30 actual held HTTP requests; dynamic lowering does not cancel; raising refills slots',async()=>{
   const pkg=JSON.parse(fs.readFileSync((process.env.BLS_TEST_MANIFEST||path.join(project,'package.json')),'utf8'));ext=vscode.extensions.getExtension(pkg.publisher+'.'+pkg.name);assert.ok(ext);assert.notEqual(path.resolve(ext.extensionPath).toLowerCase(),path.resolve(project).toLowerCase());assert.equal(ext.packageJSON.version,pkg.version);report.environment.extensionVersion=ext.packageJSON.version;
   const configSections=ext.packageJSON.contributes.configuration;const properties=Object.assign({},...(Array.isArray(configSections)?configSections:[configSections]).map(s=>s.properties||{}));
   const fullKey=Object.keys(properties).find(k=>/concurrenc|parallel/i.test(k)&&/translat/i.test(k));assert.ok(fullKey,'concurrency configuration missing');
   key=fullKey.replace(/^bilingualStudio\./,'');assert.equal(properties[fullKey].default,30);assert.equal(cfg.get(key),30);
   report.environment.config={key:fullKey,default:cfg.get(key),minimum:properties[fullKey].minimum,maximum:properties[fullKey].maximum};
   await cfg.update('providerMode','mock',vscode.ConfigurationTarget.Global);
   await cfg.update('baseUrl','http://127.0.0.1:'+server.address().port+'/default/v1',vscode.ConfigurationTarget.Global);
   await cfg.update('model','parallel-loopback-model',vscode.ConfigurationTarget.Global);
   await cfg.update('providerMode','openai',vscode.ConfigurationTarget.Global);
   const api=await ext.activate();controller=api.controller;assert.ok(controller);ctx=controller.context;C=controller.constructor;await controller.authorizeEndpointForTests('http://127.0.0.1:'+server.address().port+'/default/v1');await delay(400);
   const p=paragraphs('Default phase',45);p.splice(20,0,p[0],p[0]);const d=await open('parallel-default.tex',p);
   await count(30,'first held default batch');await quiet(30,600,'default cap exceeded');
   assert.equal(active,30);assert.equal(peak,30);
   const snap=await until(async()=>{const s=await snapshot(),p=s.translationProgress;return p?.configured===30&&p.effective===30&&p.active===30&&p.globalActive===30&&p.queued===17&&s;},'default snapshot configured/effective/active/global/queued');
   report.environment.defaultSnapshot=snap.translationProgress;
   await cfg.update(key,5,vscode.ConfigurationTarget.Global);await until(async()=>{const p=(await snapshot()).translationProgress;return p?.configured===5&&p.effective===5&&p.active===30;},'lowered limit progress with active unchanged');await quiet(30,400,'lower cap should not dispatch or cancel');
   assert.equal(active,30,'lowering cap canceled already active requests');assert.equal(records.filter(r=>r.cancelled).length,0);
   for(const r of pending().slice(0,25).reverse())respond(r);
   await until(()=>active===5,'lower to five active');await quiet(30,350,'at lowered cap must not dispatch');
   respond(pending()[0]);await count(31,'one slot below lowered cap');assert.equal(active,5);await quiet(31,250,'lower cap refill count');
   const raised=Date.now();await cfg.update(key,8,vscode.ConfigurationTarget.Global);await count(34,'immediate refill on increase');
   const raiseDelay=records[33].t-raised;assert.equal(active,8);assert.ok(raiseDelay<1500,'raising cap not immediately applied');
   await fillAll(0,45,'all 45 semantic requests and 47 mapped paragraphs');
   const state=await snapshot();const b=state.blocks.filter(b=>b.editable);assert.equal(b.length,47);
   for(const x of b){assert.ok(x.chinese.includes(x.source.trim()),'out-of-order completion mapped wrong paragraph');}
   assert.equal(records.filter(r=>r.text.includes(p[0])).length,1,'same semantic duplicate requests');
   assert.equal(d.getText(),source(p),'translation mutated source');
   report.environment.defaultPhase={unique:45,paragraphs:47,initialPeak:30,noCancelLower:true,lowerCap:5,raiseCap:8,raiseRefillMs:raiseDelay,duplicates:1,outOfOrderMapping:true};
  });
  if(!controller||!key||!C)throw Error('concurrency infrastructure unavailable');
  await test('persistent cache reopen under new actual host adds zero HTTP requests',async()=>{
   const before=records.length;const d=doc;
   await controller.flushPersistence();controller.dispose();controller=new C(ctx);await controller.init();
   await controller.openDocument(d,false);await until(async()=>{const s=await snapshot();return s.blocks.filter(b=>b.editable).every(b=>b.status==='synced');},'persistent cache reused',15000);
   await quiet(before,500,'reopened cached source issued HTTP requests');report.environment.cacheReopenRequests=0;
  });
  await test('two duplicate forced selections and repeated clicks coalesce to one actual HTTP request',async()=>{
   const state=await snapshot(),twins=state.blocks.filter(b=>b.editable&&b.source.includes('Default phase token aa'));
   assert.equal(twins.length,3);
   const refs=twins.slice(0,2).map(b=>({blockId:b.id,baseHash:b.currentHash??b.baseHash}));
   const before=records.length,payload={type:'retranslateBlocks',documentUri:state.documentUri,blocks:refs};
   await controller.handleMessage(payload);await count(before+1,'first forced duplicate semantic request');
   await controller.handleMessage(payload);await quiet(before+1,500,'repeated click while in flight generated duplicate');
   for(const r of pending())respond(r);
   await until(async()=>{const s=await snapshot();return refs.every(ref=>s.blocks.find(b=>b.id===ref.blockId)?.status==='synced');},'forced duplicate results settled');
   await quiet(before+1,350,'duplicate force after completion unexpectedly sent');
   report.environment.repeatedForceRequests=1;
  });
  await test('urgent saved changed paragraph gets next available permit before normal pending work, stale text never mapped',async()=>{
   await newHost(2,'/urgent');
   const base=records.length,ps=paragraphs('Urgent phase',10),d=await open('parallel-urgent.tex',ps);
   await count(base+2,'urgent initial two requests');await quiet(base+2,200,'urgent cap exceeded');
   const old=ps.at(-1),fresh=old.replace('synthetic','newly revised');
   const pos=d.getText().indexOf(old);assert.ok(pos>=0);
   const e=new vscode.WorkspaceEdit();e.replace(d.uri,new vscode.Range(d.positionAt(pos),d.positionAt(pos+old.length)),fresh);assert.ok(await vscode.workspace.applyEdit(e));assert.ok(await d.save());
   await quiet(base+2,200,'queued paragraph saved while permits occupied');
   respond(pending()[0]);await count(base+3,'urgent changed paragraph receives next permit');
   assert.ok(records[base+2].text.includes(fresh),'newly saved paragraph did not get next available permit');
   assert.ok(!records.slice(base).some(r=>r.text.includes(old)),'stale queued text was sent');
   await fillAll(base,10,'urgent phase completed');
   const b=(await snapshot()).blocks.find(x=>x.source.includes(fresh));assert.ok(b?.chinese.includes(fresh)&&!b.chinese.includes(old));
   report.environment.urgent={cap:2,firstNewPermitIsSaved:true,staleRequests:0};
  });
  await test('Stop aborts existing in-flight requests, dispatches no replacements and ignores late responses',async()=>{
   await newHost(3,'/stop');
   const base=records.length,ps=paragraphs('Stop phase',9),d=await open('parallel-stop.tex',ps);
   await count(base+3,'stop held requests');const held=pending().slice();
   await controller.handleMessage({type:'stop',documentUri:d.uri.toString()});
   await until(()=>held.every(r=>r.done),'actual HTTP cancellation');assert.ok(held.every(r=>r.cancelled));
   for(const r of held)respond(r);await quiet(base+3,700,'stop triggered replacement requests');
   const b=(await snapshot()).blocks.filter(x=>x.editable);assert.ok(b.every(x=>x.status!=='synced'),'stopped stale response became translation');assert.equal(d.getText(),source(ps));
   report.environment.stop={activeAtStop:3,cancelled:held.length,replacements:0};
  });
  await test('401 only allows already active dispatch, never queued new requests',async()=>{
   await newHost(3,'/auth');
   const base=records.length,ps=paragraphs('Auth phase',8);await open('parallel-auth.tex',ps);
   await count(base+3,'three already active authentication requests');
   respond(records[base],401);const s=await pause();
   for(const r of pending())respond(r);
   await quiet(base+3,800,'401 admitted queued requests');
   const afterAuth=await until(async()=>{const a=(await snapshot()).blocks.filter(b=>b.editable&&b.status==='synced');return a.length>=2&&a;},'already dispatched successes after401');
   const unsent=s.blocks.filter(b=>b.editable&&/\u672a\u53d1\u9001/.test(b.reason||'')).length;
   assert.ok(unsent>=5,'queued blocks lack never-sent distinction');
   report.environment.auth={activeBeforeFailure:3,newRequestsAfter401:0,unsentAtLeast:unsent};
  });
  await test('two real host controllers with separate workspace storage share one global concurrency budget',async()=>{
   await newHost(4,'/two-hosts');const base=records.length;
   const first=controller;let second;let localPeak=0;
   try{
    await open('two-host-first.tex',paragraphs('First host phase',6));
    await count(base+4,'first host fills global four slots');assert.equal(active,4);localPeak=active;
    const other=Object.create(ctx),otherStorage=vscode.Uri.file(path.join(path.dirname(workspace),'second-host-storage'));
    fs.mkdirSync(otherStorage.fsPath,{recursive:true});Object.defineProperty(other,'storageUri',{value:otherStorage,enumerable:true});
    second=new C(other);await second.init();
    const f=path.join(workspace,'two-host-second.tex');fs.writeFileSync(f,source(paragraphs('Second host phase',6)),'utf8');
    const d=await vscode.workspace.openTextDocument(vscode.Uri.file(f));await second.openDocument(d,false);
    await quiet(base+4,700,'second host exceeded shared permit cap');
    assert.equal((await first.snapshot()).translationProgress.globalActive,4);
    assert.equal((await second.snapshot()).translationProgress.globalActive,4);
    await until(async()=>{localPeak=Math.max(localPeak,active);assert.ok(active<=4,'shared limiter exceeded cap');for(const r of pending())respond(r);const a=(await first.snapshot()).blocks.filter(b=>b.editable),b=(await second.snapshot()).blocks.filter(b=>b.editable);return records.length===base+12&&a.every(x=>x.status==='synced')&&b.every(x=>x.status==='synced');},'all two-host translations');
    assert.equal(records.length,base+12);report.environment.twoHosts={globalCap:4,observedPeak:localPeak,requests:12,sharedGlobalActive:true};
   }finally{second?.dispose();}
  });
  await test('429 Retry-After shows shared cooldown, bounded retry, shrink, second failure pauses without storm',async()=>{
   await newHost(4,'/throttle');
   const base=records.length,ps=paragraphs('Throttle phase',12);await open('parallel-throttle.tex',ps);
   await count(base+4,'four threshold requests');const target=records[base];const start=Date.now();
   respond(target,429,{'Retry-After':'1'});const cooled=await until(async()=>{const p=(await snapshot()).translationProgress;return p?.effective===2&&p.cooldownUntil>Date.now()&&p;},'shared adaptive cooldown and halved effective cap',1500);
   // Free all other slots while the cooldown is active; no unrelated work is admitted by the shared limiter.
   for(const r of pending())respond(r);
   await quiet(base+4,650,'shared Retry-After cooldown admitted work early');
   let postCooldownPeak=0,unrelatedSettled=0;const retry=await until(async()=>{
    postCooldownPeak=Math.max(postCooldownPeak,active);const found=records.slice(base+4).find(r=>r.text===target.text);
    // Permit acquisition is not FIFO. A held unrelated request may own the
    // slot before a retry; release one unrelated response at a time so the
    // harness cannot starve the intended retry by withholding all permits.
    const effective=(await snapshot()).translationProgress.effective;
    assert.ok(active<=Math.max(2,effective),'post-cooldown active exceeds effective cap');
    if(found)return found;
    const unrelated=pending(target.route).find(r=>r.text!==target.text);if(unrelated){respond(unrelated);unrelatedSettled++;}
    return false;
   },'single automatic retry after Retry-After',15000);
   const retryDelay=retry.t-start;assert.ok(retryDelay>=850,'Retry-After ignored '+retryDelay);
   await until(async()=>{const n=records.length,a=active;const state=(await snapshot()).translationProgress;if(state.active!==a)return false;await delay(400);return records.length===n&&active===a&&(await snapshot()).translationProgress.active===a;},'all already-dispatched requests have reached held loopback server before second failure',10000);const afterStart=records.length;const activeAtRetry=active;assert.ok(activeAtRetry<=Math.max(2,(await snapshot()).translationProgress.effective),'429 did not shrink effective concurrency');
   respond(retry,429,{'Retry-After':'1'});
   const paused=await until(async()=>{const s=await snapshot();return s.notice&&s.blocks.some(b=>b.status==='failed'&&/429/.test(b.reason||''))&&s;},'second 429 document pause');await delay(2500);
   assert.equal(records.filter(r=>r.route===target.route&&r.text===target.text).length,2,'more than one retry');
   assert.equal(records.length,afterStart,'second 429 failed to pause queued work');
   report.environment.throttle={initialCap:4,retryDelayMs:retryDelay,targetRequests:2,afterCooldownActiveAtRetry:activeAtRetry,halvedEffective:cooled.effective,postCooldownPeak,unrelatedSettled,pauseNotice:!!paused.notice,requestsAfterSecond429:0};
  });
  await test('transport disconnection pauses without automatic retries',async()=>{
   await newHost(1,'/network');
   const base=records.length;await open('parallel-network.tex',paragraphs('Network phase',4));
   await count(base+1,'network first request');destroy(records[base]);
   await pause();await quiet(base+1,1200,'network transport failure retried automatically');
   report.environment.network={requests:1,retries:0};
  });
  report.environment.requestSummary={total:records.length,globalPeak:peak,byRoute:Object.fromEntries([...new Set(records.map(r=>r.route))].map(r=>[r,records.filter(x=>x.route===r).length]))};
 }catch(e){report.failures++;report.tests.push({name:'concurrency infrastructure',status:'FAIL',error:String(e.stack||e)});}
 finally{try{controller?.dispose();}catch{}for(const r of pending())respond(r);if(server)await new Promise(r=>{server.closeAllConnections?.();server.close(r);});fs.writeFileSync(reportFile,JSON.stringify(report,null,2));}
 if(report.failures)throw Error(report.failures+' concurrency integration test(s) failed');
}
module.exports={run};
