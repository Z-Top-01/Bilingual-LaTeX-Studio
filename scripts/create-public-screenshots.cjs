/* Reproduce v0.2.0 public README screenshots from synthetic data only.
 * Uses the actual packaged Webview HTML/CSS/JS and local MathJax assets, with
 * a mocked VS Code message bridge. No extension host, API or private files.
 * Set BLS_PLAYWRIGHT_PATH / BLS_CHROMIUM_PATH if Playwright/Chromium are not on PATH.
 */
'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const http = require('node:http');
const vm = require('node:vm');
const ts = require('typescript');
const ROOT = path.resolve(__dirname, '..');
const OUT = path.join(ROOT, 'public-assets');
let pw;
try { pw = require('playwright'); }
catch { if(process.env.BLS_PLAYWRIGHT_PATH) pw=require(process.env.BLS_PLAYWRIGHT_PATH); else throw Error('Install Playwright or set BLS_PLAYWRIGHT_PATH'); }
const candidates = [process.env.BLS_CHROMIUM_PATH, path.join(process.env['ProgramFiles(x86)']||'C:/Program Files (x86)','Microsoft','Edge','Application','msedge.exe')];
const executablePath = candidates.find(p => p && fs.existsSync(p));
function uiHtml(file, functionName, origin) {
  const source=fs.readFileSync(path.join(ROOT,'src',file),'utf8');
  const script=ts.transpileModule(source,{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}}).outputText;
  const module={exports:{}};
  vm.runInNewContext(script,{module,exports:module.exports,require:name=>name==='vscode'?{Uri:{joinPath:(base,...parts)=>[base,...parts].join('/')}}:require(name)});
  return module.exports[functionName]({cspSource:"'self'",asWebviewUri:x=>({toString:()=>x})},origin);
}
const tex=String.raw;
const chartSvg=`<svg xmlns="http://www.w3.org/2000/svg" width="780" height="270" viewBox="0 0 780 270">
<rect width="780" height="270" fill="#fff"/>
<g font-family="Arial,sans-serif" font-size="12" fill="#3f4d58">
<text x="45" y="19" font-size="14" font-weight="bold">(a) Cache budget</text>
<text x="425" y="19" font-size="14" font-weight="bold">(b) Request completion</text>
<g stroke="#dfe7eb" stroke-width="1"><path d="M54 57H352M54 102H352M54 147H352M54 192H352M434 57H732M434 102H732M434 147H732M434 192H732"/></g>
<g stroke="#687680" stroke-width="1.1" fill="none"><path d="M54 40V215H352M434 40V215H732"/></g>
<g text-anchor="end"><text x="45" y="61">128</text><text x="45" y="106">96</text><text x="45" y="151">64</text><text x="45" y="196">32</text><text x="425" y="61">12</text><text x="425" y="106">9</text><text x="425" y="151">6</text><text x="425" y="196">3</text></g>
<g text-anchor="middle"><text x="66" y="232">2</text><text x="134" y="232">4</text><text x="202" y="232">6</text><text x="270" y="232">8</text><text x="338" y="232">10</text><text x="446" y="232">2</text><text x="514" y="232">4</text><text x="582" y="232">6</text><text x="650" y="232">8</text><text x="718" y="232">10</text><text x="203" y="252">Batch size (requests)</text><text x="583" y="252">Batch size (requests)</text></g>
<text x="13" y="128" transform="rotate(-90 13 128)" text-anchor="middle">Memory (MiB)</text><text x="393" y="128" transform="rotate(-90 393 128)" text-anchor="middle">Completion (ms)</text>
<g fill="none" stroke="#176d85" stroke-width="3" stroke-linecap="round" stroke-linejoin="round"><path d="M66 192L134 165L202 136L270 108L338 80"/><path d="M446 185L514 164L582 142L650 110L718 78"/></g>
<g fill="#176d85" stroke="#fff" stroke-width="1.5"><circle cx="66" cy="192" r="4"/><circle cx="134" cy="165" r="4"/><circle cx="202" cy="136" r="4"/><circle cx="270" cy="108" r="4"/><circle cx="338" cy="80" r="4"/><circle cx="446" cy="185" r="4"/><circle cx="514" cy="164" r="4"/><circle cx="582" cy="142" r="4"/><circle cx="650" cy="110" r="4"/><circle cx="718" cy="78" r="4"/></g>
</g></svg>`;
let origin='';
const server=http.createServer((req,res)=>{
 if(req.url==='/studio'||req.url==='/settings'){
  res.setHeader('Content-Type','text/html;charset=utf-8');
  return res.end(req.url==='/studio'?uiHtml('webview.ts','getStudioHtml',origin):uiHtml('settingsWebview.ts','getSettingsHtml',origin));
 }
 if(req.url==='/synthetic-chart.svg'){res.setHeader('Content-Type','image/svg+xml');return res.end(chartSvg);}
 let target;
 try{
  const rel=decodeURIComponent(String(req.url||'').split('?')[0]).replace(/^\//,'');
  const prefix=rel.startsWith('media/')?'media':undefined;
  if(!prefix||/[\\\u0000-\u001f\u007f]/u.test(rel)||rel.split('/').some(part=>part==='..'||part==='.'))throw Error('Invalid asset path');
  const expected=path.resolve(fs.realpathSync(ROOT),prefix),allowed=fs.realpathSync(path.join(ROOT,prefix));
  if(path.relative(expected,allowed)!=='')throw Error('Unexpected asset root');
  target=fs.realpathSync(path.resolve(ROOT,rel));
  const relative=path.relative(allowed,target);
  if(!relative||relative==='..'||relative.startsWith('..'+path.sep)||path.isAbsolute(relative)||!fs.statSync(target).isFile())throw Error('Outside allowed assets');
 }catch{res.statusCode=404;return res.end();}
 res.setHeader('Content-Type',target.endsWith('.js')?'text/javascript':target.endsWith('.css')?'text/css':target.endsWith('.png')?'image/png':'application/octet-stream');
 fs.createReadStream(target).pipe(res);
});
function block(id,kind,source,chinese,extra={}){
 return {id,kind,source,chinese,editable:true,status:'synced',translationReady:true,baseHash:id,currentHash:id,atoms:[],...extra};
}
function metadata(id,kind,text){return block(id,kind,text,text,{editable:false,status:'readonly',presentation:{role:kind,text}});}
function snapshot(blocks){
 return {type:'snapshot',documentUri:'file:///demo/synthetic-demo.tex',documentHash:'synthetic-document-v1',version:1,blocks,mode:'confirm',providerMode:'mock',dirty:false,research:{offline:false,annotations:[],glossary:{'batch size':'批次大小','cache budget':'缓存预算'},projectContinuous:false},projectFiles:[{uri:'file:///demo/synthetic-demo.tex',label:'synthetic-demo.tex'}],translationProgress:{configured:30,effective:30,active:0,queued:0}};
}
const mathAtom=(id,raw)=>({id,kind:'math',text:'$'+raw+'$',displayText:'$'+raw+'$'});
const mathTarget=(id,raw)=>({id,kind:'formula',tex:raw,displayTex:raw});
const paperTitle=block('title','title','Cache-aware batch scheduling: a demonstration','缓存感知批处理调度示例',{presentation:{role:'title'}});
const author=metadata('author','author','Example Research Group');
const affiliation=metadata('affiliation','affiliation','Synthetic manuscript · Illustrative data only');
const abstract=block('abstract','paragraph','This synthetic example examines the relationship between batch size and memory use.','本示例考察批次大小与缓存预算的关系，展示如何在中文阅读镜像中联合检查文字、公式与数值。所有数据仅用于功能演示。',{presentation:{role:'abstract'}});
const heading=block('heading','heading','Model and constraints','模型与约束',{presentation:{role:'heading',headingLevel:1}});
const paragraph=block('para','paragraph','Let b denote the batch size. Assume each request requires 16 MiB of cache. The budget is M ≥ bm.','设批次包含 [[LOCK_a1]] 条请求，每条请求需要 [[LOCK_a2]] 的缓存。给定显存预算，系统须满足约束 [[LOCK_a3]]，以保证批次内所有请求能够安全执行。',{
 atoms:[mathAtom('a1','b'),{id:'a2',kind:'number',text:'16 MiB',displayText:'16 MiB'},mathAtom('a3',tex`M\geq bm`)],
 inlineTargets:[mathTarget('a1','b'),{id:'a2',kind:'number',tex:'16 MiB',displayTex:'16 MiB'},mathTarget('a3',tex`M\geq bm`)],
 formulas:[{...mathTarget('a1','b'),display:false,editable:true},{...mathTarget('a3',tex`M\geq bm`),display:false,editable:true}]
});
const cell=(id,tex,col,editable=true)=>({id,tex,displayTex:tex,col,colspan:1,rowspan:1,editable});
const nextStep=block('next-step','paragraph','Next, compare resource budgets for several batch sizes.','接下来比较不同批次规模下的资源预算。');
const illustrationNote=block('note','paragraph','The values below are illustrative, not benchmark measurements.','下文数值仅为演示，不代表真实性能测量。');
const results=block('results','heading','Illustrative results','示例数据与图表',{presentation:{role:'heading',headingLevel:1}});
const figure=block('figure','figure','Synthetic figure','',{editable:false,status:'readonly',figureCaption:'Illustrative memory and time curves (synthetic data).',figures:[{id:'fig1',src:undefined,width:95,alt:'Synthetic chart'}]});
const table=block('table','table','Synthetic table','',{editable:false,status:'readonly',tables:[{
 id:'table1',caption:'Illustrative values for the synthetic example.',style:'booktabs',columns:[{align:'center'},{align:'right'},{align:'right'}],
 rows:[{ruleBefore:'top',ruleAfter:'mid',cells:[cell('r1c1','$b$',0,false),cell('r1c2','$M$ (MiB)',1,false),cell('r1c3','Completion (ms)',2,false)]},
 {cells:[cell('r2c1','2',0),cell('r2c2','32',1),cell('r2c3','3.4',2)]},
 {cells:[cell('r3c1','4',0),cell('r3c2','51',1),cell('r3c3','4.8',2)]},
 {cells:[cell('r4c1','6',0),cell('r4c2','72',1),cell('r4c3','6.2',2)]},
 {ruleAfter:'bottom',cells:[cell('r5c1','8',0),cell('r5c2','92',1),cell('r5c3','8.4',2)]}]
}]});
async function send(page,message){await page.evaluate(m=>window.dispatchEvent(new MessageEvent('message',{data:m})),message);}
async function main(){
 fs.mkdirSync(OUT,{recursive:true});await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));origin='http://127.0.0.1:'+server.address().port;
 for(const attempted of ['/media/%2e%2e/README.md','/media/%5c..%5cREADME.md','/media/%zz','/media/vendor/%2e%2e/README.md']){
  const status=await new Promise((resolve,reject)=>http.get(origin,{path:attempted},res=>{res.resume();res.on('end',()=>resolve(res.statusCode));}).on('error',reject));
  assert.equal(status,404,'asset server must reject traversal or malformed encoding');
 }
 const browser=await pw.chromium.launch({headless:true,...(executablePath?{executablePath}:{}),args:['--no-sandbox']});
 const outside=[];
 async function open(route,viewport={width:1120,height:900}){
  const page=await browser.newPage({viewport,deviceScaleFactor:1.5,colorScheme:'light'});
  await page.addInitScript(()=>{window.demoMessages=[];let state={};window.acquireVsCodeApi=()=>({postMessage:m=>window.demoMessages.push(m),getState:()=>state,setState:v=>{state=v;}});});
  await page.route('**/*',r=>{try{if(new URL(r.request().url()).origin===origin)return r.continue();}catch{}outside.push(r.request().url());return r.abort();});
  await page.goto(origin+route);
  return page;
 }
 try{
  if(process.env.BLS_SCREENSHOT_SETTINGS_ONLY!=='1'){
  const editor=await open('/studio',{width:1120,height:840});
  await send(editor,snapshot([paperTitle,author,affiliation,abstract,heading,paragraph,nextStep,illustrationNote]));
  await editor.waitForFunction(()=>document.querySelectorAll('#blocks .math[data-math-rendered="true"]').length===2);
  await editor.locator('[data-block-id="para"] .zh-text').hover();
  await editor.locator('[data-block-id="para"]').getByRole('button',{name:'编辑中文'}).click();
  await editor.locator('.rich-editor [data-inline-target="a2"]').click();
  await editor.locator('[data-block-id="para"] .inline-atom-input').fill('24 MiB');
  await editor.getByRole('button',{name:'暂存修改'}).click();
  await editor.locator('.rich-editor [data-inline-target="a3"]').dblclick();
  await editor.locator('[data-block-id="para"] .inline-atom-input').fill(tex`M\geq (b+1)m`);
  await editor.waitForFunction(()=>document.querySelector('.inline-atom-preview .math[data-math-rendered="true"] svg'));
  assert.equal(await editor.locator('.segment-editor textarea').count(),0);
  assert.equal(await editor.evaluate(()=>window.demoMessages.filter(m=>m.type==='edit'||m.type==='formulaEdit').length),0);
  await editor.mouse.move(1085,20);
  await editor.screenshot({path:path.join(OUT,'editor-demo.png'),animations:'disabled',clip:{x:0,y:0,width:1120,height:775}});
  await editor.close();

  const visual=await open('/studio',{width:1120,height:960});
  figure.figures[0].src=origin+'/synthetic-chart.svg';
  await send(visual,snapshot([paperTitle,author,affiliation,results,figure,table]));
  await visual.waitForFunction(()=>document.querySelector('.paper-image')?.naturalWidth>0&&document.querySelectorAll('.paper-table .math[data-math-rendered="true"]').length===2);
  await visual.mouse.move(1085,20);
  const paperBottom=Math.ceil(await visual.locator('.studio-footer').evaluate(e=>e.getBoundingClientRect().top));
  await visual.screenshot({path:path.join(OUT,'visual-demo.png'),animations:'disabled',clip:{x:0,y:0,width:1120,height:Math.min(960,paperBottom)}});
  await visual.close();


  // Real workspace UI, same synthetic data and isolated message bridge.
  const workspace=await open('/studio',{width:1440,height:900});
  const intro=block('intro','heading','Introduction','研究背景',{presentation:{role:'heading',headingLevel:1}});
  const background=block('background','paragraph','A scheduler balances request latency against a finite cache budget. This illustrative example shows how a bilingual manuscript can retain its mathematical notation.','调度器需要在有限的缓存预算下平衡请求时延。本示例展示双语论文如何保留原有数学记号。');
  const conclusion=block('conclusion','heading','Discussion','讨论',{presentation:{role:'heading',headingLevel:1}});
  await send(workspace,snapshot([paperTitle,author,affiliation,intro,background,heading,paragraph,nextStep,results,illustrationNote,conclusion]));
  await workspace.locator('#reading-layout').selectOption('side');
  await workspace.locator('#open-outline').click();
  await workspace.waitForFunction(()=>document.querySelectorAll('.english-reading').length>2 && document.querySelectorAll('#blocks .math[data-math-rendered="true"] svg').length>=2);
  assert.equal(await workspace.locator('#research-sidebar').isVisible(),true);
  assert.equal(await workspace.locator('[data-block-id="para"] .english-reading').isVisible(),true);
  await workspace.mouse.move(1420,20);
  await workspace.screenshot({path:path.join(OUT,'research-demo.png'),animations:'disabled',clip:{x:0,y:0,width:1440,height:825}});
  await workspace.setViewportSize({width:1440,height:1080});
  await workspace.locator('#reading-layout').selectOption('stack');
  await workspace.locator('#open-research-tools').click();
  await workspace.locator('[data-block-id="background"] .zh-text').click();
  assert.equal(await workspace.locator('#glossary-list').isVisible(),true);
  await workspace.mouse.move(1420,20);
  await workspace.screenshot({path:path.join(OUT,'research-tools.png'),animations:'disabled'});
  await workspace.close();
  }

  const settings=await open('/settings',{width:1120,height:960});
  await send(settings,{type:'settingsSnapshot',mode:'openai',baseUrl:'https://api.example.invalid/v1',model:'demo-model',timeoutMs:60000,translationConcurrency:30,hasKey:false,consent:false});
  await settings.waitForFunction(()=>document.querySelector('#base-url').value==='https://api.example.invalid/v1');
  assert.equal(await settings.locator('#api-key').inputValue(),'');
  assert.equal(await settings.locator('#consent').isChecked(),false);
  assert.equal(await settings.evaluate(()=>window.demoMessages.filter(m=>m.type==='saveSettings'||m.type==='testSettings').length),0);
  await settings.mouse.move(1085,20);
  await settings.screenshot({path:path.join(OUT,'api-settings.png'),animations:'disabled',fullPage:true});
  await settings.close();
  assert.deepEqual(outside,[],'Public screenshots must not request network resources');
  console.log((process.env.BLS_SCREENSHOT_SETTINGS_ONLY==='1'?'Created settings screenshot':'Created five screenshots')+' in public-assets (synthetic fixtures only; no outbound requests).');
 }finally{await browser.close();await new Promise(resolve=>server.close(resolve));}
}
main().catch(e=>{console.error(e);process.exitCode=1;});

