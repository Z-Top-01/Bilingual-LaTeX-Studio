const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const crypto=require('node:crypto');
const vscode=require('vscode');
const delay=ms=>new Promise(r=>setTimeout(r,ms));
async function until(fn,desc,timeout=15000){const end=Date.now()+timeout;let last;while(Date.now()<end){try{last=await fn();if(last)return last;}catch(e){last=e;}await delay(100);}throw Error('Timeout: '+desc+'; last '+String(last));}
class CDP{
 constructor(url){this.ws=new WebSocket(url);this.id=0;this.pending=new Map();}
 async open(){await new Promise((r,j)=>{this.ws.addEventListener('open',r,{once:true});this.ws.addEventListener('error',j,{once:true});});this.ws.addEventListener('message',e=>{try{const m=JSON.parse(e.data);if(!m.id)return;const p=this.pending.get(m.id);if(!p)return;this.pending.delete(m.id);clearTimeout(p.timeout);m.error?p.reject(Error(JSON.stringify(m.error))):p.resolve(m.result);}catch{}});}
 send(method,params={},sessionId){return new Promise((resolve,reject)=>{const id=++this.id;const timeout=setTimeout(()=>{this.pending.delete(id);reject(Error('CDP timeout '+method));},5000);this.pending.set(id,{resolve,reject,timeout});this.ws.send(JSON.stringify({id,method,params,...(sessionId?{sessionId}:{})}));});}
 async eval(sessionId,expression,contextId){const r=await this.send('Runtime.evaluate',{expression,returnByValue:true,awaitPromise:true,...(contextId?{contextId}:{})},sessionId);if(r.exceptionDetails)throw Error('Isolated Webview evaluation failed');return r.result?.value;}
 close(){this.ws.close();}
}
const prefix="(()=>{function seek(d){if(d.querySelector('#paper')&&d.querySelector('#show-diagnostics')&&d.querySelector('#blocks'))return d;for(const f of d.querySelectorAll('iframe')){try{if(f.contentDocument){const x=seek(f.contentDocument);if(x)return x;}}catch{}}return null;}const d=seek(document);if(!d)return null;const visible=e=>{if(!e||!e.getClientRects().length)return false;for(let n=e;n&&n.nodeType===1;n=n.parentElement){const cs=d.defaultView.getComputedStyle(n);if(n.hidden||cs.visibility==='hidden'||cs.display==='none'||Number(cs.opacity)===0)return false;}return true;};";
const wrap=code=>prefix+code+"})()";
async function mirrorFrame(c,sessions){return until(async()=>{
 const {targetInfos}=await c.send('Target.getTargets');
 for(const t of targetInfos.filter(x=>['page','iframe'].includes(x.type))){
  let session=sessions.get(t.targetId);
  try{
   if(!session){session=(await c.send('Target.attachToTarget',{targetId:t.targetId,flatten:true})).sessionId;sessions.set(t.targetId,session);}
   if(await c.eval(session,wrap('return true;')))return {session};
   let frames=[];try{const tree=await c.send('Page.getFrameTree',{},session);const walk=n=>{frames.push(n.frame.id);for(const f of n.childFrames||[])walk(f)};walk(tree.frameTree);}catch{}
   for(const frameId of frames){try{const {executionContextId}=await c.send('Page.createIsolatedWorld',{frameId,worldName:'bls-reading-test'},session);if(await c.eval(session,wrap('return true;'),executionContextId))return {session,contextId:executionContextId};}catch{}}
  }catch{sessions.delete(t.targetId);}
 }
},'actual isolated mirror Webview DOM',18000);}
const cp=require('node:child_process');
const os=require('node:os');
async function run(){
 const report={passed:0,failures:0,skipped:0,tests:[],environment:{vscode:vscode.version,node:process.version,mode:'installed VSIX actual isolated journal Webview + actual TeX Live',provider:'deterministic mock; no external API'}};
 const project=process.env.BLS_TEST_PROJECT,workspace=process.env.BLS_TEST_WORKSPACE,reportFile=process.env.BLS_TEST_REPORT;
 const sessions=new Map();let cdp,controller,doc;const requests=[],originalHashes=new Map();
 const source=path.join(project,'tests','fixtures','journal');
 const cases=['els-one.tex','els-two.tex','ieee-one.tex','ieee-two.tex','acm-one.tex','acm-two.tex','lncs-one.tex'];
 async function test(name,fn){try{await fn();report.passed++;report.tests.push({name,status:'PASS'});console.log('[PASS] '+name);}catch(e){report.failures++;report.tests.push({name,status:'FAIL',error:String(e.stack||e)});console.error('[FAIL] '+name+' '+String(e.stack||e));}}
 async function evalW(code){const f=await mirrorFrame(cdp,sessions);return cdp.eval(f.session,wrap(code),f.contextId);}
 async function snap(){return await controller.snapshot();}
 const hash=p=>crypto.createHash('sha256').update(fs.readFileSync(p)).digest('hex');
 async function open(name){
  const file=path.join(workspace,'journal',name);doc=await vscode.workspace.openTextDocument(vscode.Uri.file(file));
  await vscode.window.showTextDocument(doc,{preview:false,preserveFocus:false});await vscode.commands.executeCommand('bilingualStudio.open',doc.uri);
  const state=await until(async()=>{const s=await snap();return s.documentUri===doc.uri.toString()&&s.blocks.length&&s.blocks.filter(b=>b.editable).every(b=>b.status==='synced')&&s;},'settled '+name,25000);
  await until(async()=>await evalW("return d.querySelector('#document-name').innerText.includes("+JSON.stringify(name)+");"),'Webview updated to '+name);
  await delay(250);
  assert.equal(hash(file),originalHashes.get(name),'fixture source bytes changed');
  return state;
 }
 async function shot(name){
  const {targetInfos}=await cdp.send('Target.getTargets');const page=targetInfos.find(t=>t.type==='page'&&t.title.includes('Extension Development Host'));if(!page)return;
  let session=sessions.get(page.targetId);if(!session){session=(await cdp.send('Target.attachToTarget',{targetId:page.targetId,flatten:true})).sessionId;sessions.set(page.targetId,session);}
  const png=await cdp.send('Page.captureScreenshot',{format:'png'},session);const f=path.join(path.dirname(reportFile),name+'.png');fs.writeFileSync(f,Buffer.from(png.data,'base64'));return f;
 }
 async function cleanReadingUI(name){
  const v=await evalW("const b=d.querySelector('#blocks');const roots=Array.from(b.querySelectorAll('.mirror-block')).filter(visible);return {text:b.innerText,roles:roots.map(e=>({role:e.dataset.presentation,kind:e.className,text:e.querySelector('.zh-text')?.innerText||'',math:!!e.querySelector('.math'),image:!!e.querySelector('.paper-image'),table:!!e.querySelector('.paper-table'),fallback:!!e.querySelector('.visual-placeholder')})),labels:Array.from(b.querySelectorAll('.presentation-label')).filter(visible).map(e=>e.innerText),referenceCount:Array.from(b.querySelectorAll('.reference-marker')).filter(visible).length};");
  assert.ok(!/\\(?:documentclass|usepackage|begin\{frontmatter\}|end\{frontmatter\}|maketitle|appendix)\b/.test(v.text),'raw structural command leaked '+name);
  const blank=v.roles.filter(r=>!r.text.trim()&&!r.math&&!r.image&&!r.table&&!r.fallback);
  assert.equal(blank.length,0,name+' empty structural/metadata/formula blocks visible');
  return v;
 }
 function noMetadataRequests(){
  const text=requests.map(r=>r.text).join('\n');
  assert.ok(!/Example Author|Example Institute|Example City|Example Country|example@example\.invalid|Synthetic Journal\b(?! Template Fixture)|Figure source caption|Table source caption|Synthetic row|Synthetic bibliographic entry|\\(?:author|affiliation|ead|email|institute|journal|documentclass|maketitle)\b/i.test(text),'metadata/visual source sent as prose');
 }
 try{
  report.environment.vsixSha256=crypto.createHash('sha256').update(fs.readFileSync(process.env.BLS_TEST_VSIX)).digest('hex');
  const dest=path.join(workspace,'journal');const officialName='official-elsarticle-template-num.tex';
  // Never depend on or redistribute a previously copied publisher template.
  // If present locally, use only explicit user input or TeX Live's own lookup.
  fs.cpSync(source,dest,{recursive:true,filter:p=>path.basename(p)!==officialName});
  let officialPath;const explicit=process.env.BLS_OFFICIAL_ELSARTICLE_TEMPLATE;
  if(explicit){const candidate=path.resolve(explicit);if(!fs.existsSync(candidate)||!fs.statSync(candidate).isFile()||!/^((?:official-)?elsarticle-template-num)\.tex$/i.test(path.basename(candidate)))throw Error('BLS_OFFICIAL_ELSARTICLE_TEMPLATE must point to the local Elsevier elsarticle-template-num.tex template');officialPath=candidate;}
  else{const found=cp.spawnSync('kpsewhich',['elsarticle-template-num.tex'],{encoding:'utf8',timeout:6000,windowsHide:true});const candidate=found.status===0?found.stdout.trim():'';if(candidate&&fs.existsSync(candidate)&&fs.statSync(candidate).isFile())officialPath=path.resolve(candidate);}
  const officialSourceHash=officialPath?hash(officialPath):undefined;
  if(officialPath){fs.copyFileSync(officialPath,path.join(dest,officialName));originalHashes.set(officialName,officialSourceHash);}
  report.environment.officialTemplateSource=explicit?'explicit local template':officialPath?'locally installed TeX template':'not available; optional official-only test skipped';
  for(const name of cases)originalHashes.set(name,hash(path.join(dest,name)));
  await test('locally installed publisher classes compile seven synthetic one/two-column journal fixtures twice, no shell escape',async()=>{
   const classes=['elsarticle.cls','IEEEtran.cls','acmart.cls','llncs.cls','svjour3.cls','sn-jnl.cls'];
   report.environment.actualClasses=[];
   for(const cls of classes){const r=cp.spawnSync('kpsewhich',[cls],{encoding:'utf8',timeout:6000,windowsHide:true});const available=r.status===0&&!!r.stdout.trim();report.environment.actualClasses.push({class:cls,available});}
   for(const cls of classes.slice(0,4))assert.ok(report.environment.actualClasses.find(c=>c.class===cls).available,'required class missing '+cls);
   const outRoot=fs.mkdtempSync(path.join(os.tmpdir(),'bls-journal-compile-'));report.environment.compiled=[];
   for(const name of cases){
    const out=path.join(outRoot,path.basename(name,'.tex'));fs.mkdirSync(out);
    for(let pass=0;pass<2;pass++){
     const r=cp.spawnSync('pdflatex',['-interaction=nonstopmode','-halt-on-error','-no-shell-escape','-output-directory='+out,name],{cwd:dest,encoding:'utf8',timeout:30000,windowsHide:true});
     if(r.error)throw r.error;assert.equal(r.status,0,name+' pass '+(pass+1)+' failed: '+(r.stdout||'').slice(-1200));
    }
    const pdf=path.join(out,path.basename(name,'.tex')+'.pdf');assert.ok(fs.statSync(pdf).size>500);
    report.environment.compiled.push({file:name,passes:2,pdfBytes:fs.statSync(pdf).size});
   }
  });
   const pkg=JSON.parse(fs.readFileSync((process.env.BLS_TEST_MANIFEST||path.join(project,'package.json')),'utf8'));const ext=vscode.extensions.getExtension(pkg.publisher+'.'+pkg.name);assert.ok(ext);assert.notEqual(path.resolve(ext.extensionPath).toLowerCase(),path.resolve(project).toLowerCase());assert.equal(ext.packageJSON.version,pkg.version);report.environment.extensionVersion=ext.packageJSON.version;
   const api=await ext.activate();controller=api.controller;assert.ok(controller);
   controller.setTestProvider({async translate(input){requests.push({text:input.text});return '\u8bd1\u6587 '+input.text;},async revise(){throw Error('read-only journal test must not revise');}});
   const bootstrapName='journal-readiness-synthetic.tex';
   if(!officialPath){fs.writeFileSync(path.join(dest,bootstrapName),String.raw`\documentclass{article}
\begin{document}
Isolated journal preview readiness fixture.
\end{document}
`,'utf8');originalHashes.set(bootstrapName,hash(path.join(dest,bootstrapName)));}
   const file=path.join(dest,officialPath?officialName:bootstrapName);
   doc=await vscode.workspace.openTextDocument(vscode.Uri.file(file));await vscode.window.showTextDocument(doc,{preview:false,preserveFocus:false});
   await vscode.commands.executeCommand('bilingualStudio.open',doc.uri);
   await until(()=>vscode.window.tabGroups.all.flatMap(g=>g.tabs).find(t=>t.input instanceof vscode.TabInputWebview&&String(t.input.viewType).includes('bilingualStudio')),'actual template mirror');
   const port=+process.env.BLS_TEST_CDP_PORT;const ver=await until(async()=>{const r=await fetch('http://127.0.0.1:'+port+'/json/version',{signal:AbortSignal.timeout(1000)});return r.json();},'local isolated CDP');
   cdp=new CDP(ver.webSocketDebuggerUrl);await cdp.open();await cdp.send('Target.setDiscoverTargets',{discover:true});
   await until(async()=>{const s=await snap();return s.blocks.filter(b=>b.editable).length&&s.blocks.filter(b=>b.editable).every(b=>b.status==='synced');},'journal preview bootstrap translated',25000);
  if(!officialPath){report.skipped++;report.tests.push({name:'official Elsevier template original bytes; empty metadata/graphical abstract hidden, six display formulas render',status:'SKIP',reason:'Set BLS_OFFICIAL_ELSARTICLE_TEMPLATE or install a locally discoverable Elsevier template'});console.log('[SKIP] official Elsevier template not locally available');}
  else await test('official Elsevier template original bytes; empty metadata/graphical abstract hidden, six display formulas render',async()=>{
   const file=path.join(dest,officialName);
   const v=await cleanReadingUI('official template');
   assert.ok(!v.roles.some(r=>['title','author','affiliation','keywords'].includes(r.role)),'empty official metadata or keyword placeholder visible');
   report.environment.officialReading={labels:v.labels,roles:v.roles.map(r=>({role:r.role,text:r.text.slice(0,100)}))};
   report.environment.officialScreenshot=await shot('journal-official');
   const equations=await until(async()=>{const f=await evalW("return Array.from(d.querySelectorAll('#blocks .math[data-math-rendered]')).filter(visible).map(e=>({display:e.classList.contains('display-math'),render:e.dataset.mathRendered,svg:!!e.querySelector('mjx-container svg'),text:e.innerText,rect:e.getBoundingClientRect().height}));");return f?.filter(x=>x.display).length>=6&&f.every(x=>x.render!=='pending')&&f;},'six official independent display equations',25000);
   const displays=equations.filter(x=>x.display);
   assert.equal(displays.length,6,'official equation/equation*/align/eqnarray/align*/eqnarray* lost or duplicated');
   for(const f of displays)assert.ok(f.svg&&f.render==='true'||f.render==='fallback'&&f.text.includes('f(x)')&&f.rect>0,'nonempty official equation blank');
   report.environment.official={metadataHidden:true,labels:v.labels,displaySvg:displays.filter(x=>x.svg).length,displayFallback:displays.filter(x=>!x.svg).length,inlineSvg:equations.filter(x=>!x.display&&x.svg).length};
   const settled=await until(async()=>{const v=await cleanReadingUI('official template final');return v.roles.length>0&&v.labels.includes('\u6458\u8981')&&v.labels.includes('\u7814\u7a76\u4eae\u70b9')&&v;},'official abstract/highlights natural headings',5000);
   assert.ok(!settled.roles.some(r=>['title','author','affiliation','keywords'].includes(r.role)),'empty official metadata visible in settled DOM');
   report.environment.officialReading={labels:settled.labels,roles:settled.roles.map(r=>({role:r.role,text:r.text.slice(0,100)}))};
   report.environment.official.labels=settled.labels;
   report.environment.officialScreenshot=await shot('journal-official');
   await evalW("const e=Array.from(d.querySelectorAll('#blocks .display-math')).find(visible);e?.scrollIntoView({block:'center'});return !!e;");
   await delay(150);report.environment.officialFormulaScreenshot=await shot('journal-official-formulas');
   assert.equal(hash(file),originalHashes.get('official-elsarticle-template-num.tex'));
   noMetadataRequests();report.environment.officialScreenshot=await shot('journal-official');
  });
  if(!controller||!cdp)throw Error('journal Webview infrastructure unavailable');
  const checkRoles=async(name)=>{
   const state=await open(name),v=await cleanReadingUI(name);
   assert.ok(v.roles.some(r=>r.role==='title'&&r.text.includes('Synthetic Journal Template Fixture')),name+' visible title');
   assert.ok(v.roles.some(r=>r.role==='author'&&r.text.includes('Example Author')),name+' visible author');
   if(!name.startsWith('ieee'))assert.ok(v.roles.some(r=>r.role==='affiliation'&&r.text.includes('Example Institute')),name+' visible affiliation');
   assert.ok(v.roles.some(r=>r.role==='abstract'&&r.text.includes('This synthetic abstract')),name+' abstract');
   assert.ok(v.roles.some(r=>r.role==='keywords'&&/Synthetic methods/.test(r.text)),name+' keywords');
   assert.ok(v.labels.includes('\u6458\u8981')&&v.labels.includes('\u5173\u952e\u8bcd'),name+' natural section headings');
   assert.ok(v.labels.includes('\u9644\u5f55'),name+' natural appendix heading');
   assert.ok(v.text.includes('A journal template sentence reports a controlled synthetic result.'),name+' ordinary prose');
   assert.ok(v.text.includes('Synthetic explanatory footnote.'),name+' footnote content');
   assert.ok(!/\\footnote\{|\\cite\{|\\ref\{/.test(v.text),name+' raw citation/footnote commands exposed');
   assert.ok(v.referenceCount>=2,name+' natural cite/ref markers missing');
   assert.ok(await until(async()=>await evalW("return Array.from(d.querySelectorAll('#blocks .paper-image')).some(e=>e.naturalWidth>0&&visible(e))&&!!d.querySelector('#blocks .paper-table');"),name+' genuine figure/table'));
   const m=await until(async()=>await evalW("const a=Array.from(d.querySelectorAll('#blocks .math[data-math-rendered]')).filter(visible);return a.length===1&&a[0].dataset.mathRendered==='true'&&!!a[0].querySelector('mjx-container svg');"),name+' exactly one meaningful display equation, empty one hidden');
   assert.ok(m);noMetadataRequests();
   return {name,roles:v.roles.map(r=>r.role),labels:v.labels,referenceCount:v.referenceCount,visibleFigure:true,visibleTable:true,displayEquations:1};
  };
  await test('nonempty elsarticle metadata, abstract/highlight/keyword/appendix, refs/footnote and real figures/table render naturally',async()=>{
   const before=requests.length;const one=await checkRoles('els-one.tex');
   assert.ok(one.labels.includes('\u7814\u7a76\u4eae\u70b9'),'research highlight heading missing');
   const sent=requests.slice(before);assert.equal(sent.filter(r=>r.text.includes('Synthetic Journal Template Fixture')).length,1,'nonempty title exactly once');
   assert.equal(sent.filter(r=>r.text.includes('A journal template sentence reports a controlled synthetic result.')).length,1,'ordinary prose exactly once');
   assert.ok(sent.some(r=>r.text.includes('This synthetic abstract describes a reproducible method.')));
   assert.ok(sent.some(r=>r.text.includes('Synthetic highlight describes the reproducible method.')));
   assert.ok(sent.some(r=>r.text.includes('Synthetic methods')));
   report.environment.publishers=[one];report.environment.oneColumnRequests=sent.length;report.environment.elsScreenshot=await shot('journal-elsarticle');
  });
  await test('elsarticle one/two-column template exact same semantic prose reuses memory, zero requests',async()=>{
   const before=requests.length;const two=await checkRoles('els-two.tex');await delay(600);assert.equal(requests.length,before,'column layout alone caused new requests');
   report.environment.publishers?.push(two);report.environment.elsColumnSwitchRequests=0;
  });
  await test('IEEEtran and acmart one/two-column variants, Springer LNCS actual classes share natural paper presentation and cached prose',async()=>{
   for(const pair of [['ieee-one.tex','ieee-two.tex'],['acm-one.tex','acm-two.tex']]){
    const first=await checkRoles(pair[0]);const n=requests.length;const second=await checkRoles(pair[1]);await delay(600);assert.equal(requests.length,n,pair[0]+'->'+pair[1]+' column switch caused request');
    report.environment.publishers?.push(first,second);
   }
   const l=await checkRoles('lncs-one.tex');report.environment.publishers?.push(l);
   assert.equal(requests.filter(r=>r.text.includes('A journal template sentence reports a controlled synthetic result.')).length,1,'same ordinary prose retranslated across publisher classes');
   noMetadataRequests();
  });
  await test('localized formatting, opaque box and damaged manuscript recovery in the installed Webview',async()=>{
   const source='\\newcommand{\\rev}[1]{\\textcolor{red}{#1}}\n\\begin{document}\nA \\rev{wrapped result} with \\href{https://example.org/SECRET}{a link}.\n\n\\begin{mybox}[width=3cm]\nLocal preview only.\n\\end{mybox}\n\n\\section{Results}\nTailword remains.\n\\end{document}';
   async function fixture(name,body){
    const file=path.join(dest,name);
    fs.writeFileSync(file,body,{flag:'wx'});
    originalHashes.set(name,hash(file));
    return open(name);
   }
   const start=requests.length;
   const state=await fixture('local-wrappers.tex',source);
   assert.ok(state.blocks.some(b=>b.editable&&b.source.includes('wrapped result')));
   assert.ok(requests.slice(start).some(r=>r.text.includes('wrapped result')));
   assert.ok(!requests.slice(start).some(r=>/SECRET|Local preview only|\\rev|\\textcolor/.test(r.text)));
   await until(async()=>await evalW("return Array.from(d.querySelectorAll('.zh-text')).some(e=>visible(e)&&e.innerText.includes('Local preview only.'));"),'visible read-only box');
   const count=requests.length;
   const broken=await fixture('local-damaged.tex',source.replace('A ','Cost $x '));
   assert.ok(broken.blocks.every(b=>!b.editable));
   await until(async()=>await evalW("return Array.from(d.querySelectorAll('.zh-text')).some(e=>visible(e)&&e.innerText.includes('Tailword remains.'));"),'recovered tail');
   assert.equal(requests.length,count);
  });
  report.environment.requestCounts={total:requests.length,ordinaryShared:requests.filter(r=>r.text.includes('A journal template sentence reports a controlled synthetic result.')).length,metadataVisual:0};
  for(const [name,h] of originalHashes)assert.equal(hash(path.join(dest,name)),h,'source changed '+name);
  if(officialPath)assert.equal(hash(officialPath),officialSourceHash,'original official template changed');
 }catch(e){report.failures++;report.tests.push({name:'journal infrastructure',status:'FAIL',error:String(e.stack||e)});}
 finally{cdp?.close();controller?.dispose();fs.writeFileSync(reportFile,JSON.stringify(report,null,2));}
 if(report.failures)throw Error(report.failures+' journal integration test(s) failed');
}
module.exports={run};