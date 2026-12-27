'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const {createRequire} = require('node:module');
const root=path.resolve(__dirname,'..');
const code=fs.readFileSync(path.join(root,'media','studio.js'),'utf8');

function html(base="file:///test") {
  const {stripTypeScriptTypes}=require('node:module');
  const source=fs.readFileSync(path.join(root,'src','webview.ts'),'utf8');
  const js=stripTypeScriptTypes(source).replace("import * as vscode from 'vscode';", "const vscode=require('vscode');").replace("import { randomBytes } from 'node:crypto';","const {randomBytes}=require('node:crypto');").replace("export function getStudioHtml","function getStudioHtml")+'\nmodule.exports={getStudioHtml};';
  const mod={exports:{}};
  const req=name=>name==='vscode' ? {Uri:{joinPath:(base,...parts)=>[base,...parts].join('/')}} : require(name);
  vm.runInNewContext(js,{exports:mod.exports,module:mod,require:req});
  return mod.exports.getStudioHtml({cspSource:"'self'",asWebviewUri:x=>({toString:()=>x})},base);
}

test('studio UI source is syntactically valid and no uncontrolled markup insertion',()=>{
  assert.doesNotThrow(()=>new vm.Script(code));
  assert.doesNotMatch(code,/\.(?:innerHTML|outerHTML)\s*=|insertAdjacentHTML\s*\(/);
  const page=html();
  assert.match(page,/default-src 'none'/);
  assert.match(page,/media\/vendor\/mathjax\/tex-svg-nofont\.js/);
  assert.match(page,/script-src 'nonce-[^']+'/);
});

const {playwright,executable:edge,available}=require('./browser-test-runtime.cjs').browserRuntime();

function block(extra={}) {
  return {id:'paragraph-1',kind:'paragraph',source:'Our method improves \$x\$.',chinese:'我们的方法提高了 [[LOCK_a1]]。',editable:true,baseHash:'oldhash',currentHash:'oldhash',status:'synced',atoms:[{id:'a1',kind:'math',text:'\$x\$'}],...extra};
}
function snap(b, version=1, extra={}) {
  return {type:'snapshot',documentUri:'file:///test/main.tex',version,blocks:[b],providerMode:'mock',mode:'confirm',dirty:false,...extra};
}
async function boot(page,state={}) {
  const raw=html().replace(/<meta http-equiv="Content-Security-Policy"[^>]*>/,'').replace(/<script\b[^>]*>[\s\S]*?<\/script>/g,'').replace(/<link rel="stylesheet"[^>]*>/,'');
  await page.setContent(raw);
  await page.evaluate(st=>{
    window.sent=[]; window.webviewState=st;
    window.acquireVsCodeApi=()=>({postMessage:m=>window.sent.push(m),getState:()=>window.webviewState,setState:s=>window.webviewState=s});
  },state);
  await page.addScriptTag({content:code});
}
async function send(page,msg) { await page.evaluate(m=>window.dispatchEvent(new MessageEvent('message',{data:m})),msg); }
async function getSent(page,type) {return page.evaluate(t=>window.sent.filter(m=>m.type===t),type)}

test('browser: IME, local draft persistence, stale snapshots, proposal acknowledgement, and escaped manuscript data',{skip:!available?'Playwright + Chromium/Edge required':false,timeout:30000},async()=>{
  const browser=await playwright.chromium.launch({executablePath:edge,headless:true,args:['--no-sandbox']});
  try {
    const page=await browser.newPage();
    page.setDefaultTimeout(3500);
    await boot(page);
    const malicious='<img src=x onerror="window.hacked=true">';
    await send(page,snap(block({source:malicious})));
    assert.equal(await page.locator('.source-text').textContent(),malicious);
    assert.equal(await page.locator('#blocks img').count(),0);
    assert.equal((await getSent(page,'ready')).length,1);
    await page.getByRole('button',{name:'编辑中文'}).click();
    await page.getByRole('button',{name:'查看锁定标记'}).click();
    const editor=page.locator('.raw-editor');
    await editor.evaluate(e=>{
      e.dispatchEvent(new CompositionEvent('compositionstart',{bubbles:true,data:'zhong'}));
      e.value='临时拼音';
      e.dispatchEvent(new InputEvent('input',{bubbles:true,data:'zhong'}));
    });
    await page.waitForTimeout(930);
    assert.equal((await getSent(page,'edit')).length,0,'IME composition must not trigger translation');
    assert.equal((await getSent(page,'draft')).length,0,'IME uncommitted text must not replace persistent draft');
    await send(page,snap(block({chinese:'服务器旧译文'}),2));
    assert.equal(await editor.inputValue(),'临时拼音','snapshot deferred while composing');
    const revised='我们的方法改善了 [[LOCK_a1]]。';
    await editor.evaluate((e,zh)=>{
      e.value=zh;
      e.dispatchEvent(new CompositionEvent('compositionend',{bubbles:true,data:'改善'}));
      e.dispatchEvent(new InputEvent('input',{bubbles:true,data:'改善'}));
    },revised);
    assert.equal(await editor.inputValue(),revised);
    const drafts=await getSent(page,'draft');
    assert.equal(drafts.length,1);
    assert.equal(drafts[0].text,revised);
    await page.waitForTimeout(930);
    assert.equal((await getSent(page,'edit')).length,0,'editing stays local until explicit submission');
    await editor.press('Control+Enter');assert.equal((await getSent(page,'edit')).length,1);
    assert.equal((await page.evaluate(()=>window.webviewState)).pendingDrafts[0].text,revised);
    await send(page,snap(block({chinese:'旧版本'}),1));
    assert.equal(await editor.inputValue(),revised);
    // A fresh host conflict must preserve the local draft even if block.text changes.
    await send(page,snap(block({status:'conflict',currentHash:'newhash',baseHash:'oldhash',draft:revised}),3));
    assert.equal(await editor.inputValue(),revised);
    assert.match(await page.locator('.block-state').textContent(),/冲突/);
    // Simulate a reviewed transaction, then a Webview reload prior to ack.
    await send(page,snap(block({status:'review',draft:revised,proposal:{operationId:'op-1',summary:'局部修改',englishBefore:'before',englishAfter:'after',uncertain:false}}),4));
    await page.getByRole('button',{name:'确认写回英文'}).click();
    assert.equal((await getSent(page,'confirm'))[0].operationId,'op-1');
    const persisted=await page.evaluate(()=>window.webviewState);
    assert.equal(persisted.pendingOperations[0].operationId,'op-1');
    const moved=await browser.newPage();
    await boot(moved,persisted);
    const ready=(await getSent(moved,'ready'))[0];
    assert.equal(ready.pendingDrafts[0].text,revised);
    assert.equal(ready.pendingOperations[0].operationId,'op-1');
    await send(moved,snap(block({chinese:revised,status:'synced',baseHash:'newhash',currentHash:'newhash'}),5));
    assert.equal((await moved.evaluate(()=>window.webviewState)).pendingDrafts.length,1,'must not drop draft before ack');
    await send(moved,{type:'ack',operationId:'op-1',status:'applied',blockId:'paragraph-1',documentUri:'file:///test/main.tex'});
    assert.equal((await moved.evaluate(()=>window.webviewState)).pendingDrafts.length,0);
    assert.equal((await moved.evaluate(()=>window.webviewState)).pendingOperations.length,0);
    await moved.close();
    const recovered=await browser.newPage();
    await boot(recovered,persisted);
    await send(recovered,snap(block({chinese:revised,status:'synced',baseHash:'newhash',currentHash:'newhash',lastAppliedOperationId:'op-1',lastAppliedRevision:persisted.pendingDrafts[0].revision}),5));
    assert.equal((await recovered.evaluate(()=>window.webviewState)).pendingDrafts.length,0,'durable Host record resolves ack loss');
    await recovered.close();
    // Removed source block retains local draft in an orphan area.
    await send(page,snap(block(),5,{blocks:[]}));
    assert.match(await page.locator('#orphan-drafts').textContent(),/未匹配/);
    assert.match(await page.locator('#orphan-drafts').textContent(),/改善/);
  } finally { await browser.close(); }
});


test('browser: actual local MathJax asset and CSP render locked formula without external network',{skip:!available?'Playwright + Chromium/Edge required':false,timeout:30000},async()=>{
  const http=require('node:http');
  const forbidden=[];
  let origin='';
  const server=http.createServer((req,res)=>{
    if(req.url==='/'){
      res.setHeader('Content-Type','text/html;charset=utf-8');
      return res.end(html(origin));
    }
    const rel=decodeURIComponent(req.url.split('?')[0]).replace(/^\//,'');
    if(!rel.startsWith('media/')){res.statusCode=404;return res.end();}
    const dest=path.resolve(root,rel);
    if(!dest.startsWith(root+path.sep)||!fs.existsSync(dest)||!fs.statSync(dest).isFile()){res.statusCode=404;return res.end();}
    res.setHeader('Content-Type',dest.endsWith('.js')?'text/javascript':dest.endsWith('.css')?'text/css':'application/octet-stream');
    fs.createReadStream(dest).pipe(res);
  });
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  origin='http://127.0.0.1:'+server.address().port;
  const browser=await playwright.chromium.launch({executablePath:edge,headless:true,args:['--no-sandbox']});
  try {
    const page=await browser.newPage();
    const errors=[];
    page.on('console',msg=>{if(msg.type()==='error')errors.push(msg.text());});
    page.on('pageerror',e=>errors.push(String(e)));
    await page.route('**/*',route=>{
      if(route.request().url().startsWith(origin+'/')) return route.continue();
      forbidden.push(route.request().url()); return route.abort();
    });
    await page.addInitScript(()=>{
      window.sent=[];window.webviewState={};
      window.acquireVsCodeApi=()=>({postMessage:m=>window.sent.push(m),getState:()=>window.webviewState,setState:s=>window.webviewState=s});
    });
    await page.goto(origin);
    await page.waitForFunction(()=>window.sent.some(m=>m.type==='ready'));
    await send(page,snap(block({atoms:[{id:'a1',kind:'math',text:'$x^2+1$'}]})));
    try { await page.locator('.zh-text mjx-container svg').first().waitFor({timeout:10000}); }
    catch(e) { throw new Error('MathJax local render failed: '+errors.join(' | ')+'; '+e.message); }
    assert.equal(forbidden.length,0,'MathJax must not fetch external resources');
    assert.equal(await page.locator('.zh-text mjx-container').count(),1);
  } finally {await browser.close();await new Promise(resolve=>server.close(resolve));}
});


test('browser: natural protected segments and distinct structural proposals',{skip:!available?'Playwright + Chromium/Edge required':false,timeout:30000},async()=>{
  const browser=await playwright.chromium.launch({executablePath:edge,headless:true,args:['--no-sandbox']});
  try {
    const page=await browser.newPage();
    page.setDefaultTimeout(3500);
    await boot(page);
    await send(page,snap(block({canInsert:true,canDelete:true})));
    await page.getByRole('button',{name:'编辑中文'}).click();
    assert.equal(await page.locator('.segment-editor textarea').count(),0);
    assert.equal(await page.locator('.segment-editor').getAttribute('contenteditable'),'true');
    assert.equal(await page.locator('.raw-editor').isVisible(),false);
    const first=page.locator('.segment-editor');
    await first.evaluate(e=>{
      e.dispatchEvent(new CompositionEvent('compositionstart',{bubbles:true,data:'gai'}));
      e.firstChild.data='未提交拼音';
      e.dispatchEvent(new InputEvent('input',{bubbles:true,data:'gai'}));
    });
    assert.equal((await getSent(page,'draft')).length,0);
    await first.evaluate(e=>{
      e.firstChild.data='我们的方法改进了 ';
      e.dispatchEvent(new CompositionEvent('compositionend',{bubbles:true,data:'改进'}));
    });
    assert.equal((await getSent(page,'draft')).at(-1).text,'我们的方法改进了 [[LOCK_a1]]。');
    assert.equal(await page.locator('.segment-editor .locked-atom').count(),1);
    await page.getByRole('button',{name:'结束编辑'}).click();
    await page.getByRole('button',{name:'放弃草稿',exact:true}).first().click();
    await send(page,{type:'ack',status:'discarded',operationId:'discard',blockId:'paragraph-1',documentUri:'file:///test/main.tex'});
    await send(page,snap(block({canInsert:true,canDelete:true}),2));
    await page.getByRole('button',{name:'新增段落',exact:true}).click();
    const insertion=page.getByRole('textbox',{name:'新增段落中文草稿'});
    await insertion.fill('这是新的研究段落。');
    assert.equal((await getSent(page,'insertParagraph')).length,0);
    await page.getByRole('button',{name:'生成英文新增段落建议'}).click();
    const request=(await getSent(page,'insertParagraph'))[0];
    assert.equal(request.text,'这是新的研究段落。');
    assert.equal(request.baseHash,'oldhash');
    const inReview=block({canInsert:false,canDelete:false,status:'review',draftKind:'insert',draft:request.text,revision:request.revision,proposal:{operationId:'insert-op',operationType:'insert',summary:'新增',englishBefore:'',englishAfter:'This is the new paragraph.',uncertain:false}});
    await send(page,snap(inReview,3));
    assert.match(await page.locator('.zh-text').textContent(),/我们的方法/);
    assert.equal(await insertion.inputValue(),request.text);
    assert.equal(await page.getByRole('button',{name:'确认新增英文段落'}).count(),1);
    await page.getByRole('button',{name:'确认新增英文段落'}).click();
    assert.equal((await getSent(page,'confirm')).at(-1).operationId,'insert-op');
    await send(page,{type:'ack',status:'applied',operationId:'insert-op',documentUri:'file:///test/main.tex',blockId:'paragraph-1',revision:request.revision});
    await send(page,snap(block({canInsert:true,canDelete:true,baseHash:'newhash',currentHash:'newhash'}),4));
    assert.equal((await page.evaluate(()=>window.webviewState)).insertionDrafts.length,0);
    await page.getByRole('button',{name:'删除段落',exact:true}).click();
    assert.equal((await getSent(page,'deleteParagraph')).at(-1).baseHash,'newhash');
    await send(page,snap(block({canInsert:false,canDelete:false,status:'review',baseHash:'newhash',currentHash:'newhash',draftKind:'delete',draft:'',revision:request.revision+1,proposal:{operationId:'delete-op',operationType:'delete',summary:'删除',englishBefore:'Our paragraph.',englishAfter:'',uncertain:false}}),5));
    assert.match(await page.locator('.zh-text').textContent(),/我们的方法/);
    await page.getByRole('button',{name:'确认删除英文段落'}).click();
    assert.equal((await getSent(page,'confirm')).at(-1).operationId,'delete-op');
  } finally {await browser.close();}
});

test('browser: translation failure is distinguished from retained revision and structural drafts',{skip:!available?'Playwright + Chromium/Edge required':false,timeout:30000},async()=>{
  const browser=await playwright.chromium.launch({executablePath:edge,headless:true,args:['--no-sandbox']});
  try{
    const page=await browser.newPage();page.setDefaultTimeout(3500);await boot(page);
    const source='The model has 74.9\\% accuracy and $x^2$.';
    const reason='HTTP 401：请检查 API Key。';
    await send(page,snap(block({status:'failed',translationReady:false,source,chinese:'The model has [[LOCK_a1]] accuracy',reason,canInsert:true,canDelete:true})));
    assert.match(await page.locator('.block-state').textContent(),/翻译失败 · 未覆盖原文/);
    assert.match(await page.locator('.fallback-label').textContent(),/英文原文/);
    assert.equal(await page.locator('.fallback-source').textContent(),source);
    assert.equal(await page.locator('.failure-reason').textContent(),'失败原因：'+reason);
    assert.equal(await page.getByRole('button',{name:'编辑中文'}).isDisabled(),true);
    assert.equal(await page.getByRole('button',{name:'新增段落',exact:true}).isDisabled(),true);
    assert.equal(await page.getByRole('button',{name:'删除段落',exact:true}).isDisabled(),true);
    await page.locator('.zh-text').dblclick();
    assert.equal(await page.locator('.raw-editor').isVisible(),false);
    assert.equal(await page.locator('.segment-editor').isVisible(),false);
    assert.equal(await page.getByRole('button',{name:'放弃草稿',exact:true}).isVisible(),false);
    await page.getByRole('button',{name:'重试翻译'}).click();
    assert.equal((await getSent(page,'retry')).length,1);
    await page.getByRole('button',{name:'接口设置'}).click();
    assert.equal((await getSent(page,'settings')).length,1);

    const zh='原有译文 [[LOCK_a1]]。';
    await send(page,snap(block({status:'failed',translationReady:true,chinese:zh,reason}),2));
    assert.match(await page.locator('.block-state').textContent(),/重译失败/);
    assert.match(await page.locator('.fallback-label').textContent(),/上一版中文译文/);
    assert.equal(await page.getByRole('button',{name:'编辑中文'}).isDisabled(),true);

    const draft='中文修订草稿 [[LOCK_a1]]。';
    await send(page,snap(block({status:'failed',translationReady:true,draft,draftKind:'revise',revision:6,reason}),3));
    assert.match(await page.locator('.block-state').textContent(),/英文修订失败 · 草稿保留/);
    assert.match(await page.locator('.zh-text').textContent(),/中文修订草稿/);
    assert.equal(await page.getByRole('button',{name:'编辑中文'}).isDisabled(),false);
    await page.getByRole('button',{name:'编辑中文'}).click();
    await page.getByRole('button',{name:'查看锁定标记'}).click();
    assert.equal(await page.locator('.raw-editor').inputValue(),draft);
    await page.getByRole('button',{name:'结束编辑'}).click();

    await send(page,snap(block({status:'failed',translationReady:true,draft:'新增中文草稿',draftKind:'insert',revision:7,reason}),4));
    assert.match(await page.locator('.block-state').textContent(),/新增段落失败 · 草稿保留/);
    assert.equal(await page.getByRole('textbox',{name:'新增段落中文草稿'}).inputValue(),'新增中文草稿');
    await send(page,snap(block({status:'failed',translationReady:true,draft:'',draftKind:'delete',revision:8,reason}),5));
    assert.match(await page.locator('.block-state').textContent(),/删除段落失败 · 原文保留/);
    assert.equal(await page.getByRole('button',{name:'重试删除'}).isVisible(),true);
  }finally{await browser.close();}
});

test('browser: quiet paper layout, actual SVG math on cold local assets, formula-only editing and draft restore',{skip:!available?'Playwright + Chromium/Edge required':false,timeout:45000},async()=>{
  const http=require('node:http');
  const outside=[];
  let origin='';
  const server=http.createServer((req,res)=>{
    if(req.url==='/'){
      res.setHeader('Content-Type','text/html;charset=utf-8');return res.end(html(origin));
    }
    const rel=decodeURIComponent(req.url.split('?')[0]).replace(/^\//,'');
    if(!rel.startsWith('media/')){res.statusCode=404;return res.end();}
    const dest=path.resolve(root,rel);
    if(!dest.startsWith(root+path.sep)||!fs.existsSync(dest)||!fs.statSync(dest).isFile()){res.statusCode=404;return res.end();}
    res.setHeader('Content-Type',dest.endsWith('.js')?'text/javascript':dest.endsWith('.css')?'text/css':'application/octet-stream');
    // Cold font resources intentionally lag, simulating the actual Webview's
    // asynchronous MathJax startup while multiple snapshots arrive.
    const serve=()=>fs.createReadStream(dest).pipe(res);
    if(rel.includes('mathjax-tex-font'))setTimeout(serve,80);else serve();
  });
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));origin='http://127.0.0.1:'+server.address().port;
  const browser=await playwright.chromium.launch({executablePath:edge,headless:true,args:['--no-sandbox']});
  try{
    const page=await browser.newPage({viewport:{width:780,height:1120}});
    const errors=[];
    page.on('console',m=>{if(m.type()==='error')errors.push(m.text());});
    page.on('pageerror',e=>errors.push(String(e)));
    await page.route('**/*',route=>{if(route.request().url().startsWith(origin+'/'))return route.continue();outside.push(route.request().url());return route.abort();});
    await page.addInitScript(()=>{
      window.sent=[];window.webviewState={};
      window.acquireVsCodeApi=()=>({postMessage:m=>window.sent.push(m),getState:()=>window.webviewState,setState:s=>window.webviewState=s});
    });
    await page.goto(origin);
    await page.waitForFunction(()=>window.sent.some(m=>m.type==='ready'));
    // Dark VS Code-like reading fixture with only synthetic manuscript content.
    await page.evaluate(()=>{
      const vars={'--vscode-editor-background':'#15171a','--vscode-editor-foreground':'#d5d8dc','--vscode-descriptionForeground':'#92989f','--vscode-panel-border':'#33383e','--vscode-focusBorder':'#4ea0d5','--vscode-textLink-foreground':'#70b5e6','--vscode-editorWarning-foreground':'#e5b55c','--vscode-editorWidget-background':'#1d2024','--vscode-button-background':'#2479ad','--vscode-button-foreground':'#fff','--vscode-font-family':'Segoe UI','--vscode-editor-font-family':'Consolas'};
      for(const [k,v] of Object.entries(vars))document.documentElement.style.setProperty(k,v);
    });
    const locked=(id,raw,kind='readonly',reason='Protected source structure')=>({id,kind,source:raw,chinese:raw,editable:false,baseHash:'r'+id,currentHash:'r'+id,translationReady:false,status:'readonly',reason,atoms:[{id:'r',text:raw,kind:'readonly'}]});
    const body=(id,kind,source,zh)=>block({id,kind,source,chinese:zh,baseHash:'h'+id,currentHash:'h'+id,translationReady:true,atoms:[],formulas:[],canInsert:kind==='paragraph',canDelete:kind==='paragraph'});
    const mathbody=body('para2','paragraph','The transient KV workstation is described by \\(M_1(q)=2qhds\\), for q=$q=16{,}384$ and 64 MiB.','瞬态键值缓存工作区由 [[LOCK_a1]] 描述。对于 [[LOCK_a2]]，一个示例工作区值为 [[LOCK_a3]] MiB。');
    mathbody.atoms=[{id:'a1',kind:'math',text:'\\(M_1(q)=2qhds\\)'},{id:'a2',kind:'math',text:'$q=16{,}384$'},{id:'a3',kind:'math',text:'\\(64\\)'}];
    mathbody.formulas=[{id:'a1',tex:'M_1(q)=2qhds',display:false,editable:true},{id:'a2',tex:'q=16{,}384',display:false,editable:true},{id:'a3',tex:'64',display:false,editable:false}];
    const literal=body('literal','paragraph','We obtain 74.9\\% under [test] and A\\_1; \\cite{demo2026} \\label{p}.','我们取得 [[LOCK_n1]] 的达标率，变量 [[LOCK_n2]] 在该场景下有效。[[LOCK_c]][[LOCK_l]]');
    literal.atoms=[{id:'n1',kind:'number',text:'74.9\\%'},{id:'n2',kind:'symbol',text:'A\\_1'},{id:'c',kind:'command',text:'\\cite{demo2026}'},{id:'l',kind:'command',text:'\\label{p}'}];
    const display=(id,source,tex)=>({...locked(id,source,'math','Display math'),formulas:[{id:'display',tex,display:true,editable:true}]});
    const papers=[locked('pre','\\documentclass{article}','readonly','Preamble'),body('title','title','An illustrative example','逐层 KV 缓存重建与截止期感知调度'),
      locked('open','\\begin{document}','environment','Preamble/document opener'),locked('maketitle','\\maketitle','paragraph','Unsupported command: \\maketitle'),
      body('intro','heading','Introduction','引言'),body('para1','paragraph','This method improves performance.','该方法显著提升了性能。'),
      body('method','heading','Methods','方法'),mathbody,literal,
      display('display1','\\[M_{\\mathrm{all}}(q)=LM_1(q)\\]','M_{\\mathrm{all}}(q)=LM_1(q)'),
      display('display2','$$q=16{,}384$$','q=16{,}384'),
      display('display3','\\begin{equation} a+b=3\\label{eq:x}\\end{equation}','a+b=3'),
      display('display4','\\begin{align} a&=b+c\\\\ d&=e+f\\end{align}','a&=b+c\\\\ d&=e+f'),
      locked('fig','\\begin{figure}\\includegraphics{example.pdf}\\end{figure}','environment','Protected figure/table structure'),
      body('caption','caption','Example caption','图 1　重建工作区示意图'),
      body('conclusion','heading','Conclusion','结论'),body('para3','paragraph','This method reduces overhead.','我们的方法显著降低了开销。'),locked('post','\\end{document}','readonly','Document closer/postamble')];
    await send(page,snap(papers[0],1,{blocks:papers,notice:'已安全回写到英文编辑缓冲区。按 Ctrl+S 保存后，Codex 读取到磁盘新内容。'}));
    await send(page,snap(papers[0],2,{blocks:papers.map(b=>b.id==='para2'?{...b,chinese:b.chinese+' 最新版本。'}:b),notice:'已安全回写到英文编辑缓冲区。'}));
    for(const id of ['pre','open','maketitle','fig','post'])assert.equal(await page.locator('[data-block-id="'+id+'"]').isVisible(),false,id+' must be folded');
    assert.equal(await page.locator('[data-block-id="para1"] .block-state').isVisible(),false);
    assert.equal(await page.locator('#notice').isVisible(),false);
    assert.match(await page.locator('#document-status').textContent(),/Ctrl\+S/);
    await send(page,{type:'notice',text:'磁盘文件已删除，翻译暂停，请重新打开源文件。'});assert.equal(await page.locator('#notice').isVisible(),true);
    await send(page,{type:'notice',text:'已安全回写到英文编辑缓冲区。'});assert.equal(await page.locator('#notice').isVisible(),false);
    assert.equal(await page.locator('[data-block-id="caption"]').isVisible(),true);
    const literalText=await page.locator('[data-block-id="literal"] .zh-text').textContent();
    assert.match(literalText,/74\.9%/);assert.match(literalText,/A_1/);assert.match(literalText,/demo2026/);assert.doesNotMatch(literalText,/\\label|\\%|\\_/);
    try{await page.waitForFunction(()=>document.querySelectorAll('.zh-text [data-math-rendered="true"] svg').length>=7,null,{timeout:20000});}
    catch(e){throw new Error('Expected all seven actual SVG math nodes: '+errors.join(' | ')+' | '+e.message);}
    assert.equal(await page.locator('[data-block-id="para2"] .zh-text [data-math-rendered="true"]').count(),3);
    for(const id of ['display1','display2','display3','display4'])assert.equal(await page.locator('[data-block-id="'+id+'"] .zh-text [data-math-rendered="true"]').count(),1,id);
    assert.equal(outside.length,0,'no external font/API calls');
    const shot=process.env.BLS_UI_SCREENSHOT_DIR;
    if(shot){fs.mkdirSync(shot,{recursive:true});await page.mouse.move(767,20);await page.screenshot({path:path.join(shot,'studio-reading-qa.png'),fullPage:true});}
    await page.locator('#show-diagnostics').check();
    assert.equal(await page.locator('[data-block-id="pre"]').isVisible(),true);
    assert.equal(await page.locator('[data-block-id="para1"] .block-state').isVisible(),true);
    await page.locator('#show-diagnostics').uncheck();
    assert.equal(await page.locator('[data-block-id="pre"]').isVisible(),false);
    await page.locator('#show-source').check();
    assert.equal(await page.locator('[data-block-id="pre"] .source-text').isVisible(),true);
    await page.locator('#show-source').uncheck();
    // Formula-only double-click must never activate the paragraph editor.
    await page.locator('[data-block-id="para2"] [data-formula-id="a1"]').dblclick();
    const panel=page.locator('[data-block-id="para2"] .formula-panel');
    assert.equal(await panel.isVisible(),true);
    assert.equal(await page.locator('[data-block-id="para2"] .raw-editor').isVisible(),false);
    assert.equal(await page.locator('[data-block-id="para2"] .segment-editor').isVisible(),false);
    const editor=panel.locator('textarea');
    assert.equal(await editor.inputValue(),'M_1(q)=2qhds');
    await editor.fill('M_1(q)=3qhds');
    await page.waitForFunction(()=>document.querySelector('[data-block-id="para2"] .formula-preview-node')?.dataset.mathRendered==='true');
    if(shot)await page.screenshot({path:path.join(shot,'studio-formula-edit-qa.png'),fullPage:false});
    const persisted=await page.evaluate(()=>window.webviewState);
    assert.equal(persisted.formulaDrafts[0].text,'M_1(q)=3qhds');assert.equal(persisted.pendingDrafts.length,0);
    const restored=await browser.newPage();await boot(restored,persisted);await send(restored,snap(mathbody,2));assert.equal(await restored.locator('.formula-editor').inputValue(),'M_1(q)=3qhds');assert.equal(await restored.locator('.formula-panel').isVisible(),true);assert.equal((await messagesFor(restored,'formulaEdit')).length,0);await restored.close();
    await panel.getByRole('button',{name:'生成公式修改建议'}).click();
    const formulaMessage=(await messagesFor(page,'formulaEdit'))[0];
    assert.deepEqual(formulaMessage,{type:'formulaEdit',documentUri:'file:///test/main.tex',blockId:'para2',baseHash:'hpara2',formulaId:'a1',text:'M_1(q)=3qhds'});
    const proposalPaper={...mathbody,status:'review',draftKind:'formula',draftFormulaId:'a1',draft:'M_1(q)=3qhds',revision:7,proposal:{operationId:'fx-1',operationType:'formula',summary:'公式局部修改',englishBefore:'\\(M_1(q)=2qhds\\)',englishAfter:'\\(M_1(q)=3qhds\\)',uncertain:false}};
    await send(page,snap(proposalPaper,3,{blocks:papers.map(b=>b.id==='para2'?proposalPaper:b)}));
    assert.equal(await panel.getByRole('textbox').inputValue(),'M_1(q)=3qhds');
    const hostRestored=await browser.newPage();await boot(hostRestored);await send(hostRestored,snap(proposalPaper,3));assert.equal(await hostRestored.locator('.formula-editor').inputValue(),'M_1(q)=3qhds');assert.equal(await hostRestored.getByRole('button',{name:'确认修改公式'}).isVisible(),true);await hostRestored.close();
    assert.match(await page.locator('[data-block-id="para2"] .zh-text').textContent(),/瞬态键值缓存/);
    await page.getByRole('button',{name:'确认修改公式'}).click();
    assert.equal((await messagesFor(page,'confirm')).at(-1).operationId,'fx-1');
    await send(page,{type:'ack',status:'applied',operationId:'fx-1',documentUri:'file:///test/main.tex',blockId:'para2',revision:7});
    const updated={...mathbody,currentHash:'updated',baseHash:'updated',lastAppliedOperationId:'fx-1',lastAppliedRevision:7,atoms:mathbody.atoms.map(a=>a.id==='a1'?{...a,text:'\\(M_1(q)=3qhds\\)'}:a),formulas:mathbody.formulas.map(f=>f.id==='a1'?{...f,tex:'M_1(q)=3qhds'}:f)};
    await send(page,snap(updated,4,{blocks:papers.map(b=>b.id==='para2'?updated:b)}));
    assert.equal(await panel.isVisible(),false);
    assert.equal((await page.evaluate(()=>window.webviewState)).formulaDrafts.length,0);
    // Directly keyboard-target a standalone editable display formula.
    await page.locator('[data-block-id="display1"] [data-formula-id="display"]').focus();
    await page.keyboard.press('Enter');
    assert.equal(await page.locator('[data-block-id="display1"] .formula-panel').isVisible(),true);
  }finally{await browser.close();await new Promise(resolve=>server.close(resolve));}
});
async function messagesFor(page,type){return page.evaluate(t=>window.sent.filter(m=>m.type===t),type)}
test('browser: selected reading ranges retranslate only eligible intersected blocks, keep native editors and close safely',{skip:!available?'Playwright + Chromium/Edge required':false,timeout:30000},async()=>{
 const browser=await playwright.chromium.launch({executablePath:edge,headless:true,args:['--no-sandbox']});
 try{
  const page=await browser.newPage();await boot(page);
  const b=(id,extra={})=>block({id,chinese:'中文正文 '+id,atoms:[],currentHash:'current-'+id,baseHash:'old-'+id,...extra});
  const blocks=[b('a'),b('locked',{editable:false,status:'readonly'}),b('draft',{draft:'中文草稿',status:'draft'}),b('math',{kind:'math',editable:false,status:'readonly',source:'$$x$$',chinese:'$$x$$'}),b('formula',{draft:'x+1',draftKind:'formula',status:'review'}),b('conflict',{status:'conflict'}),b('b'),b('c')];
  await send(page,snap(blocks[0],1,{blocks}));
  const node=id=>page.locator('[data-block-id="'+id+'"] .zh-text');
  const menu=page.locator('#translation-menu');
  async function select(from,to,endAtStart=false){
   await page.evaluate(({from,to,endAtStart})=>{
    const a=document.querySelector('[data-block-id="'+from+'"] .zh-text');
    const z=document.querySelector('[data-block-id="'+to+'"] .zh-text');
    const range=document.createRange();range.selectNodeContents(a);range.setEnd(z,endAtStart?0:z.childNodes.length);
    const sel=window.getSelection();sel.removeAllRanges();sel.addRange(range);
   },{from,to,endAtStart});
  }
  async function context(id){await node(id).dispatchEvent('contextmenu',{bubbles:true,cancelable:true,clientX:150,clientY:250});}
  await select('a','b');
  await context('a');
  assert.equal(await menu.isVisible(),true);
  assert.match(await menu.textContent(),/重新翻译所选 2 段/);
  assert.match(await menu.textContent(),/已排除/);
  await menu.getByRole('menuitem',{name:'重新翻译所选 2 段'}).click();
  assert.deepEqual((await getSent(page,'retranslateBlocks')).at(-1).blocks,[{blockId:'a',baseHash:'current-a'},{blockId:'b',baseHash:'current-b'}]);
  // Boundary touching at the next block must not select it.
  await select('a','b',true);await context('a');
  assert.match(await menu.textContent(),/重新翻译所选 1 段/);
  await page.keyboard.press('Escape');assert.equal(await menu.isVisible(),false);
  // Old selection retained elsewhere: context action targets the clicked paragraph.
  await select('a','a');await context('c');
  assert.match(await menu.textContent(),/重新翻译所选 1 段/);
  await menu.getByRole('menuitem',{name:'重新翻译所选 1 段'}).click();
  assert.deepEqual((await getSent(page,'retranslateBlocks')).at(-1).blocks,[{blockId:'c',baseHash:'current-c'}]);
  await page.evaluate(()=>window.getSelection().removeAllRanges());
  await context('draft');assert.equal(await menu.getByRole('menuitem',{name:/重新翻译/}).isDisabled(),true);
  await page.locator('#document-name').click();assert.equal(await menu.isVisible(),false);
  await context('math');assert.equal(await menu.getByRole('menuitem',{name:/重新翻译/}).isDisabled(),true);
  await page.keyboard.press('Escape');
  await node('b').focus();await page.keyboard.press('Shift+F10');assert.equal(await menu.isVisible(),true);
  await page.keyboard.press('ArrowDown');assert.equal(await menu.getByRole('menuitem',{name:'复制',exact:true}).evaluate(e=>document.activeElement===e),true);
  // Fresh snapshot invalidates menu before it can dispatch stale hash.
  await send(page,snap(blocks[0],2,{blocks:blocks.map(x=>x.id==='b'?{...x,currentHash:'changed'}:x)}));
  assert.equal(await menu.isVisible(),false);
  const count=(await getSent(page,'retranslateBlocks')).length;
  const native=await page.locator('[data-block-id="draft"] .raw-editor').evaluate(e=>e.dispatchEvent(new MouseEvent('contextmenu',{bubbles:true,cancelable:true})));
  assert.equal(native,true);assert.equal(await menu.isVisible(),false);
  assert.equal((await getSent(page,'retranslateBlocks')).length,count);
  assert.equal(await page.locator('#refresh').textContent(),'同步');
  await page.locator('#refresh').click();assert.equal((await getSent(page,'refresh')).length,1);
 }finally{await browser.close();}
});
test('browser: actual figure image, booktabs and merged cells, local MathJax, secure table edit and draft recovery',{skip:!available?'Playwright + Chromium/Edge required':false,timeout:45000},async()=>{
 const http=require('node:http');let origin='';const outside=[];
 const server=http.createServer((req,res)=>{
  if(req.url==='/'){res.setHeader('Content-Type','text/html;charset=utf-8');return res.end(html(origin));}
  if(req.url==='/fixture.svg'){res.setHeader('Content-Type','image/svg+xml');return res.end('<svg xmlns="http://www.w3.org/2000/svg" width="480" height="150" viewBox="0 0 480 150"><rect width="480" height="150" fill="white"/><path d="M25 120H460 M25 120V10" stroke="#333" fill="none"/><path d="M45 102L125 75L205 87L285 39L365 58L445 18" fill="none" stroke="#147fab" stroke-width="4"/><text x="40" y="15" font-family="Arial" font-size="12">Synthetic experiment</text></svg>');}
  const rel=decodeURIComponent(req.url.split('?')[0]).replace(/^\//,'');
  const dest=path.resolve(root,rel);
  if((!rel.startsWith('media/'))||!dest.startsWith(root+path.sep)||!fs.existsSync(dest)||!fs.statSync(dest).isFile()){res.statusCode=404;return res.end();}
  res.setHeader('Content-Type',dest.endsWith('.js')?'text/javascript':dest.endsWith('.css')?'text/css':'application/octet-stream');
  fs.createReadStream(dest).pipe(res);
 });
 await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));origin='http://127.0.0.1:'+server.address().port;
 const browser=await playwright.chromium.launch({executablePath:edge,headless:true,args:['--no-sandbox']});
 try{
  const page=await browser.newPage({viewport:{width:850,height:1000}});
  let state={};
  await page.addInitScript(()=>{window.sent=[];window.webviewState={};window.acquireVsCodeApi=()=>({postMessage:m=>window.sent.push(m),getState:()=>window.webviewState,setState:s=>window.webviewState=s});});
  await page.route('**/*',route=>{if(route.request().url().startsWith(origin))return route.continue();outside.push(route.request().url());return route.abort();});
  await page.goto(origin);
  const figure=block({id:'fig',kind:'figure',editable:false,status:'readonly',source:'\\begin{figure}...\\end{figure}',chinese:'',atoms:[],figures:[{id:'f1',src:origin+'/fixture.svg',caption:'(a) Main result',width:48},{id:'f2',src:origin+'/fixture.svg',caption:'(b) Hold-out validation',width:48},{id:'f3',src:'https://unexpected.invalid/no.png',reason:'不允许外部资源'}],figureCaption:'Performance comparison at \\(q=16{,}384\\).'});
  const cell=(id,tex,col,extra={})=>({id,tex,col,editable:true,colspan:1,rowspan:1,...extra});
  const table=block({id:'tbl',kind:'table',editable:false,status:'readonly',baseHash:'hash',currentHash:'hash',source:'\\begin{table}...\\end{table}',chinese:'',atoms:[],tables:[{id:'table-1',caption:'\\textbf{Comparison of $M_1(q)$}',environment:'tabular',style:'booktabs',columns:[{align:'left'},{align:'right'},{align:'center'}],rows:[{ruleBefore:'top',cells:[cell('r1c1','Method',0,{editable:false}),cell('r1c2','Metrics',1,{colspan:2,editable:false})]},{partialRules:[{start:1,end:2,kind:'cmidrule'}],cells:[cell('r2c1','Layerwise',0,{rowspan:2,editable:false}),cell('r2c2','$64$',1),cell('r2c3','74.9\\%',2)]},{ruleAfter:'bottom',cells:[cell('r3c2','2 GiB',1),cell('r3c3','<img src=x onerror=alert(1)>',2,{editable:false})]}]}]});
  const bad=block({id:'bad',kind:'table',editable:false,status:'readonly',tables:[{id:'table-x',style:'plain',rows:[],reason:'复杂表格结构，保留源码'}],atoms:[]});
  const blocks=[block({id:'intro',chinese:'这是正式论文的中文正文。图表保留原文以确保数据准确。',atoms:[]}),figure,table,bad];
  await send(page,snap(blocks[0],1,{blocks:blocks.map(b=>b.id==='fig'?{...b,figures:[{id:'f1'}]}:b)}));
  assert.match(await page.locator('[data-block-id="fig"] .visual-content').textContent(),/正在加载/);
  await send(page,snap(blocks[0],2,{blocks}));
  await page.waitForFunction(()=>Array.from(document.querySelectorAll('.paper-image')).length===2&&Array.from(document.querySelectorAll('.paper-image')).every(x=>x.complete&&x.naturalWidth>0));
  await page.waitForFunction(()=>Array.from(document.querySelectorAll('.visual-content [data-math-rendered="true"]')).filter(el=>el.querySelector('svg')).length===3);
  assert.equal(await page.locator('.paper-table tr').count(),3);
  assert.equal(await page.locator('.table-wrap .visual-caption strong svg').count(),1);
  assert.equal(await page.locator('.paper-table td[colspan="2"]').count(),1);
  assert.equal(await page.locator('.paper-table td[rowspan="2"]').count(),1);
  assert.equal(await page.locator('.paper-table tr').nth(1).locator('.rule-before').count(),2);
  assert.match(await page.locator('.paper-table').textContent(),/74\.9%/);
  assert.equal(await page.locator('.paper-table img').count(),0);
  assert.match(await page.locator('.paper-table').textContent(),/<img src=x/);
  assert.equal(await page.locator('[data-block-id="tbl"] .zh-text').isVisible(),false);
  assert.equal(await page.locator('[data-block-id="bad"] .visual-placeholder').isVisible(),true);
  assert.deepEqual(outside,[]);
  const shot=process.env.BLS_UI_SCREENSHOT_DIR;
  if(shot){fs.mkdirSync(shot,{recursive:true});await page.screenshot({path:path.join(shot,'studio-figures-tables-qa.png'),fullPage:true});}
  const editable=page.locator('[data-cell-id="r2c2"]');
  await editable.dblclick();
  const panel=page.locator('[data-block-id="tbl"] .table-panel');
  const editor=panel.locator('textarea');
  assert.equal(await editor.inputValue(),'$64$');
  assert.equal(await page.locator('[data-block-id="tbl"] .raw-editor').isVisible(),false);
  await editor.fill('$128$');await page.waitForFunction(()=>document.querySelector('.table-live-preview [data-math-rendered="true"] svg'));
  assert.equal(await page.locator('[data-cell-id="r3c2"]').count(),0,'dirty table cell blocks other cell editors');
  state=await page.evaluate(()=>window.webviewState);
  assert.equal(state.tableDrafts[0].text,'$128$');
  if(shot)await page.screenshot({path:path.join(shot,'studio-table-editor-qa.png'),fullPage:true});
  await panel.getByRole('button',{name:'生成表格修改建议'}).click();
  assert.deepEqual((await getSent(page,'tableCellEdit')).at(-1),{type:'tableCellEdit',documentUri:'file:///test/main.tex',blockId:'tbl',baseHash:'hash',tableId:'table-1',cellId:'r2c2',text:'$128$'});
  assert.equal((await getSent(page,'edit')).length,0);
  assert.equal((await getSent(page,'retranslateBlocks')).length,0);
  const proposed={...table,status:'review',draftKind:'table',draftTableId:'table-1',draftCellId:'r2c2',draft:'$128$',revision:100,proposal:{operationId:'table-op',operationType:'table',englishBefore:'$64$',englishAfter:'$128$',uncertain:false}};
  await send(page,snap(proposed,3,{blocks:blocks.map(b=>b.id==='tbl'?proposed:b)}));
  assert.equal(await editor.inputValue(),'$128$');
  await page.getByRole('button',{name:'确认修改表格数据'}).click();
  assert.equal((await getSent(page,'confirm')).at(-1).operationId,'table-op');
  // Durable acknowledgement allows local draft cleanup after host commit.
  const applied={...table,currentHash:'hash2',baseHash:'hash2',lastAppliedOperationId:'table-op',lastAppliedRevision:100};
  await send(page,snap(applied,4,{blocks:blocks.map(b=>b.id==='tbl'?applied:b)}));
  assert.equal(await panel.isVisible(),false);
  assert.equal((await page.evaluate(()=>window.webviewState)).tableDrafts.length,0);
  // Reload from an unsubmitted local draft (no in-flight translation).
  const reloaded=await browser.newPage();await boot(reloaded,state);await send(reloaded,snap(table,5));
  assert.equal(await reloaded.locator('.table-panel textarea').inputValue(),'$128$');
  assert.equal((await getSent(reloaded,'tableCellEdit')).length,0);
  assert.equal((await getSent(reloaded,'ready'))[0].pendingDrafts.length,0);
  await send(reloaded,snap({...table,currentHash:'changed'},6));
  assert.equal(await reloaded.locator('.table-panel textarea').inputValue(),'$128$');
  assert.equal(await reloaded.getByRole('button',{name:'生成表格修改建议'}).isDisabled(),true);
  await reloaded.getByRole('button',{name:'取消表格编辑'}).click();
  assert.equal((await reloaded.evaluate(()=>window.webviewState)).tableDrafts.length,0);
  assert.deepEqual(outside,[]);
 }finally{await browser.close();await new Promise(resolve=>server.close(resolve));}
});
test('browser: TeX comments disappear from reading, raw diagnostics, lock editors and local visual previews without dropping locks',{skip:!available?'Playwright + Chromium/Edge required':false,timeout:30000},async()=>{
 const browser=await playwright.chromium.launch({executablePath:edge,headless:true,args:['--no-sandbox']});
 try{
  const page=await browser.newPage();await boot(page);
  const secret='SECRET-COMMENT';
  const b=block({id:'comment-lock',source:'First \\% literal %'+secret+'\r\n second \\verb|%literal| and \\begin{verbatim}\n%code literal\n\\end{verbatim}',chinese:'前文[[LOCK_c1]]第二段[[LOCK_n1]]末尾',atoms:[{id:'c1',kind:'comment',text:'%'+secret},{id:'n1',kind:'number',text:'74.9\\%'}]});
  const pure=block({id:'pure',kind:'readonly',source:'',chinese:'',editable:false,status:'readonly',atoms:[{id:'c',kind:'comment',text:''}]});
  const failed=block({id:'failed',status:'failed',translationReady:false,source:'Original \\% %'+secret+'\n continued',chinese:'Original',atoms:[]});
  const math=block({id:'formula',kind:'math',editable:false,status:'readonly',source:'$$\\input{x}%'+secret+'\nx\\%$$',chinese:'',atoms:[],formulas:[{id:'display',tex:'\\input{x}%'+secret+'\nx\\%',display:true,editable:true}]});
  const table=block({id:'table',kind:'table',editable:false,status:'readonly',source:'\\begin{table}%'+secret+'\n\\end{table}',chinese:'',atoms:[],tables:[{id:'table-1',caption:'Performance \\% %'+secret+'\n literal \\verb|%keep|',style:'booktabs',columns:[{align:'left'}],rows:[{cells:[{id:'r1c1',tex:'74.9\\% %'+secret+'\n value',editable:true,colspan:1,rowspan:1,col:0}]}]}]});
  const blocks=[b,pure,failed,math,table];
  await send(page,snap(b,1,{blocks}));
  const para=page.locator('[data-block-id="comment-lock"]');
  assert.equal(await para.locator('.zh-text').textContent(),'前文第二段74.9%末尾');
  assert.equal(await page.locator('[data-block-id="pure"]').isVisible(),false);
  assert.match(await page.locator('[data-block-id="failed"] .fallback-source').textContent(),/Original \\% .*continued/);
  assert.equal(await page.locator('[data-block-id="formula"] .editable-formula').count(),0);
  assert.match(await page.locator('[data-block-id="formula"] .zh-text').textContent(),/公式预览不可用/);
  assert.match(await page.locator('.paper-table').textContent(),/74\.9% .*value/);
  assert.equal(await page.locator('.paper-table .editable-cell').count(),0);
  assert.match(await page.locator('.visual-caption').textContent(),/%keep/);
  await page.locator('#show-source').check();await page.locator('#show-diagnostics').check();
  assert.equal(await page.locator('[data-block-id="pure"]').isVisible(),false);
  assert.match(await para.locator('.source-text').textContent(),/\\verb\|%literal\|/);
  assert.match(await para.locator('.source-text').textContent(),/%code literal/);
  assert.match(await page.locator('[data-block-id="formula"] .source-text').textContent(),/x\\%/);
  assert.doesNotMatch(await page.locator('body').textContent(),/SECRET-COMMENT/);
  await para.getByRole('button',{name:'编辑中文'}).click();
  assert.equal(await para.locator('.raw-editor').isVisible(),false);
  assert.equal(await para.getByRole('button',{name:'查看锁定标记'}).isVisible(),false);
  assert.equal(await para.locator('.segment-editor .rich-lock:not(.rich-lock-invisible)').count(),1,'only non-comment lock displayed');
  const inputs=para.locator('.segment-editor');assert.equal(await inputs.locator('textarea').count(),0);
  await inputs.evaluate(e=>{const text=Array.from(e.childNodes).filter(n=>n.nodeType===Node.TEXT_NODE)[1];text.data='新第二段';e.dispatchEvent(new InputEvent('input',{bubbles:true}));});
  const expected='前文[[LOCK_c1]]新第二段[[LOCK_n1]]末尾';
  assert.equal((await getSent(page,'draft')).at(-1).text,expected,'hidden comment token survives edit in exact order');
  await page.waitForTimeout(900);assert.equal((await getSent(page,'edit')).length,0);await inputs.press('Control+Enter');assert.equal((await getSent(page,'edit')).at(-1).text,expected);
  assert.equal((await page.evaluate(()=>window.webviewState)).pendingDrafts[0].text,expected);
  const proposed={...b,draft:expected,status:'review',proposal:{operationId:'comment-op',englishBefore:b.source,englishAfter:'Changed \\% %'+secret+'\n text',uncertain:false}};
  await send(page,snap(proposed,2,{blocks:[proposed,...blocks.slice(1)]}));
  assert.doesNotMatch(await para.locator('.proposal').textContent(),/SECRET-COMMENT/);
  assert.match(await para.locator('.proposal .after').textContent(),/\\%/);
  assert.equal(await para.locator('.segment-editor .rich-lock:not(.rich-lock-invisible)').count(),1);
 }finally{await browser.close();}
});
test('browser: academic template front matter and all six equation environments render compactly in one reading column',{skip:!available?'Playwright + Chromium/Edge required':false,timeout:45000},async()=>{
 const http=require('node:http');let origin='';const outside=[];
 const server=http.createServer((req,res)=>{
   if(req.url==='/'){res.setHeader('Content-Type','text/html;charset=utf-8');return res.end(html(origin));}
   const rel=decodeURIComponent(req.url.split('?')[0]).replace(/^\//,'');
   const dest=path.resolve(root,rel);
   if((!rel.startsWith('media/'))||!dest.startsWith(root+path.sep)||!fs.existsSync(dest)||!fs.statSync(dest).isFile()){res.statusCode=404;return res.end();}
   res.setHeader('Content-Type',dest.endsWith('.js')?'text/javascript':dest.endsWith('.css')?'text/css':'application/octet-stream');
   fs.createReadStream(dest).pipe(res);
 });
 await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));origin='http://127.0.0.1:'+server.address().port;
 const browser=await playwright.chromium.launch({executablePath:edge,headless:true,args:['--no-sandbox']});
 try{
  const page=await browser.newPage({viewport:{width:900,height:1120}});
  await page.addInitScript(()=>{window.sent=[];window.webviewState={};window.acquireVsCodeApi=()=>({postMessage:m=>window.sent.push(m),getState:()=>window.webviewState,setState:s=>window.webviewState=s});});
  await page.route('**/*',route=>{if(route.request().url().startsWith(origin))return route.continue();outside.push(route.request().url());return route.abort();});
  await page.goto(origin);
  const tex=String.raw;
  const body=(id,kind,source,chinese,presentation,extra={})=>block({id,kind,source,chinese,presentation,atoms:[],baseHash:'b'+id,currentHash:'b'+id,status:'synced',translationReady:true,...extra});
  const locked=(id,kind,source,presentation)=>body(id,kind,source,source,presentation,{editable:false,status:'readonly'});
  const formula=(id,source)=>locked(id,'math',source,undefined);
  const equationSources=[
    tex`\begin{equation} E=mc^2 \end{equation}`,
    tex`\begin{equation*} \int_0^1 x\,dx=\frac12 \end{equation*}`,
    tex`\begin{align} a &= b+c \\ d &= e+f \nonumber \end{align}`,
    tex`\begin{eqnarray} a &=& b+c \\ % comment
    d &=& e+f \nonumber \end{eqnarray}`,
    tex`\begin{align*} x &= y+z \\ u &= v+w \end{align*}`,
    tex`\begin{eqnarray*} x &=& y+z \\ a &=& b+c \end{eqnarray*}`
  ];
  const blocks=[
   locked('pre','structure',tex`\documentclass[5p,twocolumn]{elsarticle}`,{role:'structure',hidden:true}),
   locked('empty-title','title',tex`\title{}`,{role:'title',hidden:true,text:''}),
   locked('empty-author','author',tex`\author{}`,{role:'author',hidden:true,text:''}),
   locked('empty-aff','affiliation',tex`\affiliation{ }`,{role:'affiliation',hidden:true,text:''}),
   body('title','title','Example manuscript','面向推理系统的研究示例',{role:'title'}),
   locked('author','author',tex`\author[inst1]{Alice Example}`,{role:'author',text:'Alice Example'}), 
   locked('aff','affiliation',tex`\affiliation[inst1]{organization={Example University}}`,{role:'affiliation',text:'Example University · Department of Computing'}),
   body('abs1','paragraph','Abstract first','这是论文摘要的第一段。',{role:'abstract'}),
   locked('abs-marker','structure',tex`\label{abstract}`,{role:'structure',hidden:true}),
   body('abs2','paragraph','Abstract second','摘要第二段给出核心结果。',{role:'abstract'}),
   body('keys','paragraph',tex`KV Cache \sep Scheduling`,'KV 缓存[[LOCK_sep]]截止期调度',{role:'keywords'},{atoms:[{id:'sep',kind:'structure',text:tex`\sep`}]}),
   body('hi1','list','First highlight','降低临时工作区显存峰值。',{role:'highlight'}),
   body('hi2','list','Second highlight','保持双侧截止期约束。',{role:'highlight'}),
   locked('cols','structure',tex`\twocolumn`,{role:'structure',hidden:true}),
   body('sec','heading','Introduction','引言',{role:'heading',headingLevel:1}),
   body('inline','paragraph',tex`We use $\alpha$.`,'研究使用 [[LOCK_a1]] 作为目标。[[LOCK_note]][[LOCK_cit]]',undefined,{atoms:[{id:'a1',kind:'math',text:tex`$\alpha$`},{id:'note',kind:'structure',text:tex`\footnote{Some note}`},{id:'cit',kind:'citation',text:tex`\cite{UnusuallyLongCitationKeyOne,UnusuallyLongCitationKeyTwo}`}]}),
   formula('empty-eq',tex`\begin{equation} \label{empty} \end{equation}`),
   ...equationSources.map((s,i)=>formula('eq'+i,s)),
   locked('appendix-marker','structure',tex`\appendix`,{role:'structure',hidden:true}),
   body('appendix-title','heading','Proof','证明',{role:'heading',appendix:true,headingLevel:1}),
   body('appendix-body','paragraph','Proof text','附加证明内容。',{appendix:true}),
  ];
  await send(page,snap(blocks[0],1,{blocks}));
  await page.waitForFunction(()=>Array.from(document.querySelectorAll('[data-block-id^="eq"] .zh-text .math')).length===6&&Array.from(document.querySelectorAll('[data-block-id^="eq"] .zh-text .math')).every(x=>x.dataset.mathRendered==='true'&&x.querySelector('svg')));
  assert.equal(await page.locator('[data-block-id="inline"] .math svg').count()>=1,true);
  assert.match(await page.locator('[data-block-id="eq0"] .math').getAttribute('aria-label'),/E=mc/);
  assert.match(await page.locator('[data-block-id="inline"] .paper-footnote').textContent(),/Some note/);
  assert.match(await page.locator('[data-block-id="inline"] .reference-marker').textContent(),/UnusuallyLongCitationKeyOne/);
  assert.equal(await page.locator('[data-block-id="keys"] .zh-text').textContent(),'KV 缓存；截止期调度');
  for(const id of ['empty-title','empty-author','empty-aff','empty-eq','appendix-marker','cols','pre']) assert.equal(await page.locator('[data-block-id="'+id+'"]').isVisible(),false,id);
  assert.equal(await page.locator('[data-block-id="author"] .zh-text').textContent(),'Alice Example');
  assert.equal(await page.locator('[data-block-id="aff"] .zh-text').textContent(),'Example University · Department of Computing');
  assert.equal(await page.locator('.presentation-label:visible').count(),4);
  const labels=await page.locator('.presentation-label:visible').allTextContents();
  assert.deepEqual(labels,['摘要','关键词','研究亮点','附录']);
  const boxes=await page.locator('[data-block-id="abs1"],[data-block-id="abs2"],[data-block-id="sec"]').evaluateAll(els=>els.map(e=>{const r=e.getBoundingClientRect();return {x:r.x,y:r.y,width:r.width}}));
  assert.ok(boxes.every(x=>Math.abs(x.x-boxes[0].x)<2&&Math.abs(x.width-boxes[0].width)<2));
  assert.ok(boxes[0].y<boxes[1].y&&boxes[1].y<boxes[2].y);
  await page.mouse.move(870,20);
  assert.equal(await page.locator('[data-block-id="abs1"] .block-meta').evaluate(e=>getComputedStyle(e).opacity),'0');
  assert.equal(await page.locator('[data-block-id="abs1"] .block-meta').evaluate(e=>getComputedStyle(e).visibility),'hidden');
  const selectedText=await page.evaluate(()=>{const range=document.createRange();range.selectNodeContents(document.getElementById('blocks'));const sel=window.getSelection();sel.removeAllRanges();sel.addRange(range);const t=sel.toString();sel.removeAllRanges();return t;});
  assert.match(selectedText,/这是论文摘要/);assert.doesNotMatch(selectedText,/定位英文|重译|新增段落|删除段落/);
  await page.locator('[data-block-id="abs1"]').focus();
  assert.equal(await page.locator('[data-block-id="abs1"] .block-meta').evaluate(e=>getComputedStyle(e).visibility),'visible');
  await page.keyboard.press('Tab');assert.equal(await page.evaluate(()=>!!document.activeElement.closest('[data-block-id="abs1"] .block-tools')),true);
  await page.locator('#document-name').click();
  // During translation, English fallback is readable prose (no raw template wrapper), global status is compact.
  const pending={...blocks.find(b=>b.id==='title'),source:tex`\title{A real title}`,chinese:'',status:'translating',translationReady:false};
  await send(page,snap(pending,2,{blocks:blocks.map(x=>x.id==='title'?pending:x)}));
  assert.equal(await page.locator('[data-block-id="title"] .zh-text').textContent(),'A real title');
  assert.equal(await page.locator('[data-block-id="title"] .block-state').isVisible(),false);
  await send(page,snap(blocks[0],3,{blocks}));
  await page.waitForFunction(()=>document.querySelector('[data-block-id="eq5"] .math').dataset.mathRendered==='true');
  const shot=process.env.BLS_UI_SCREENSHOT_DIR;
  if(shot){fs.mkdirSync(shot,{recursive:true});await page.mouse.move(870,20);await page.screenshot({path:path.join(shot,'studio-journal-template-qa.png'),fullPage:true});}
  assert.deepEqual(outside,[]);
 }finally{await browser.close();await new Promise(resolve=>server.close(resolve));}
});
test('browser: compact translation concurrency status, global active tooltip and live rate-limit cooldown',{skip:!available?'Playwright + Chromium/Edge required':false,timeout:30000},async()=>{
 const browser=await playwright.chromium.launch({executablePath:edge,headless:true,args:['--no-sandbox']});
 try{
  const page=await browser.newPage();await boot(page);
  const b=block();const progress=page.locator('#translation-progress');
  await send(page,snap(b,1,{translationProgress:{configured:30,effective:12,active:8,queued:17,globalActive:12,cooldownUntil:Date.now()+1200}}));
  assert.match(await progress.textContent(),/翻译 8\/12 路 · 等待 17 · 限流冷却/);
  assert.match(await progress.getAttribute('title'),/全局配置上限 30/);
  assert.match(await progress.getAttribute('title'),/所有窗口在途 12/);
  assert.equal(await progress.getAttribute('data-cooldown'),'true');
  await page.waitForFunction(()=>document.querySelector('#translation-progress').dataset.cooldown==='false');
  assert.match(await progress.textContent(),/翻译 8\/12 路 · 等待 17$/);
  await send(page,snap(b,2,{translationProgress:{configured:4,effective:4,active:8,queued:5,globalActive:8}}));
  assert.match(await progress.textContent(),/翻译 8\/4 路 · 等待 5/,'lower cap shows old in-flight requests honestly');
  await send(page,snap(b,3));assert.equal(await progress.isVisible(),false);
 }finally{await browser.close();}
});
test('browser: projected manuscript aliases, nested algorithms, resolved references and native copy preserve mathematical text',{skip:!available?'Playwright + Chromium/Edge required':false,timeout:45000},async()=>{
 const http=require('node:http');let origin='';const outside=[];
 const server=http.createServer((req,res)=>{
  if(req.url==='/'){res.setHeader('Content-Type','text/html;charset=utf-8');return res.end(html(origin));}
  const rel=decodeURIComponent(req.url.split('?')[0]).replace(/^\//,'');
  const dest=path.resolve(root,rel);
  if((!rel.startsWith('media/'))||!dest.startsWith(root+path.sep)||!fs.existsSync(dest)||!fs.statSync(dest).isFile()){res.statusCode=404;return res.end();}
  res.setHeader('Content-Type',dest.endsWith('.js')?'text/javascript':dest.endsWith('.css')?'text/css':'application/octet-stream');
  fs.createReadStream(dest).pipe(res);
 });
 await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));origin='http://127.0.0.1:'+server.address().port;
 const browser=await playwright.chromium.launch({executablePath:edge,headless:true,args:['--no-sandbox']});
 try{
  const page=await browser.newPage({viewport:{width:900,height:1000}});
  await page.addInitScript(()=>{window.sent=[];window.webviewState={};window.acquireVsCodeApi=()=>({postMessage:m=>window.sent.push(m),getState:()=>window.webviewState,setState:s=>window.webviewState=s});});
  await page.route('**/*',route=>{if(route.request().url().startsWith(origin))return route.continue();outside.push(route.request().url());return route.abort();});
  await page.goto(origin);
  const tex=String.raw;
  const macros={soft:'Soft',edf:'EDF',QueueGrowth:tex`\Delta Q`,PredD:tex`\widehat{D}`};
  const mk=(id,kind,source,chinese,extra={})=>block({id,kind,source,chinese,displayMacros:macros,atoms:[],baseHash:id,currentHash:id,status:'synced',translationReady:true,...extra});
  const title=mk('projected-title','title','Example title', '研究方法[[LOCK_break]]调度验证',{atoms:[{id:'break',kind:'structure',text:tex`\\`}],presentation:{role:'title'}});
  const structures=[tex`\hypersetup{colorlinks=true}`,tex`\setlength{\tabcolsep}{3pt}`,tex`\begingroup\captionsetup{font=small}`,tex`\endgroup`,tex`\footnotesize`].map((s,i)=>mk('layout'+i,'paragraph',s,s));
  const atoms=[
   {id:'soft',kind:'command',text:tex`\soft{}`,displayText:'Soft'},
   {id:'edf',kind:'command',text:tex`\edf{}`,displayText:'EDF'},
   {id:'eq',kind:'math',text:tex`$\PredD\leq 10$`,displayText:tex`$\widehat{D}\leq 10$`},
   {id:'cite',kind:'citation',text:tex`\cite{paperA,paperB}`},
   {id:'ref',kind:'command',text:tex`\eqref{eq:bound}`},
   {id:'comm',kind:'comment',text:'% SECRET_SOURCE_COMMENT'}
  ];
  const para=mk('projected-para','paragraph','Safe original','比较 [[LOCK_soft]] 与 [[LOCK_edf]]，当 [[LOCK_eq]] 时见 [[LOCK_cite]]，由式 [[LOCK_ref]] 可知。[[LOCK_comm]]',{atoms,formulas:[{id:'eq',tex:tex`\PredD\leq 10`,displayTex:tex`\widehat{D}\leq 10`,display:false,editable:true}]});
  const eq=mk('projected-equation','math',tex`\begin{equation}\QueueGrowth=0\end{equation}`,'',{editable:false,status:'readonly',displaySource:tex`\begin{equation}\Delta Q=0\end{equation}`});
  const tab=mk('projected-table','table','Table source','',{editable:false,status:'readonly',tables:[{id:'table-1',caption:tex`\soft{} comparison`,displayCaption:'Soft comparison',style:'booktabs',columns:[{align:'left'},{align:'right'}],rows:[{cells:[{id:'r1c1',tex:tex`\QueueGrowth`,displayTex:tex`\Delta Q`,editable:false,col:0,colspan:1,rowspan:1},{id:'r1c2',tex:'Latency',editable:false,col:1,colspan:1,rowspan:1}]},{cells:[{id:'r2c1',tex:'2.75',editable:true,col:0,colspan:1,rowspan:1},{id:'r2c2',tex:tex`$\PredD+1$`,displayTex:tex`$\widehat{D}+1$`,editable:true,col:1,colspan:1,rowspan:1}]}]}]});
  const algorithm={id:'alg1',caption:'Plan search',lines:[{kind:'require',text:tex`Input $\widehat{D}$`,indent:0},{kind:'control',text:'for each candidate do',indent:0},{kind:'state',text:tex`Choose $\Delta Q=0$`,indent:1,number:1}]};
  const figure=mk('projected-figure','figure','Figure source','',{editable:false,status:'readonly',figures:[{id:'f1',alt:'internal_source_filename.pdf',reasonCode:'missing'}],figureCaption:tex`\soft{} scheduling`,figureDisplayCaption:'Soft scheduling',algorithms:[algorithm]});
  const standalone=mk('projected-algorithm','algorithm','Algorithm source','',{editable:false,status:'readonly',algorithms:[{...algorithm,id:'alg2',caption:'Separate pseudocode'}]});
  const heading=mk('projected-heading','heading',tex`\paragraph{Analysis heading}`,tex`\paragraph{Analysis heading}`);
  const blocks=[title,...structures,heading,para,eq,tab,figure,standalone];
  const references={labels:{'eq:bound':'4'},citations:{paperA:'12',paperB:'17'}};
  await send(page,snap(title,1,{blocks,references,referenceVersion:'v1'}));
  await page.waitForFunction(()=>document.querySelectorAll('#blocks .math[data-copy-text]').length>=7&&Array.from(document.querySelectorAll('#blocks .math[data-copy-text]')).every(x=>x.dataset.mathRendered==='true'&&x.querySelector('svg')));
  assert.equal(await page.locator('[data-block-id="projected-title"] .zh-text br').count(),1);
  for(let i=0;i<structures.length;i++)assert.equal(await page.locator('[data-block-id="layout'+i+'"]').isVisible(),false);
  assert.equal(await page.locator('[data-block-id="projected-heading"] .zh-text').textContent(),'Analysis heading');
  assert.match(await page.locator('[data-block-id="projected-para"] .zh-text').textContent(),/比较 Soft 与 EDF/);
  assert.equal(await page.locator('[data-block-id="projected-para"] .reference-marker').nth(0).textContent(),'[12, 17]');
  assert.equal(await page.locator('[data-block-id="projected-para"] .reference-marker').nth(1).textContent(),'(4)');
  assert.equal(await page.locator('.paper-algorithm').count(),2);
  assert.ok(await page.locator('.algorithm-line').nth(2).evaluate(e=>parseFloat(getComputedStyle(e).paddingInlineStart)>0));
  assert.doesNotMatch(await page.locator('[data-block-id="projected-figure"] .visual-content').textContent(),/internal_source_filename/);
  await page.locator('#document-name').click();
  const copied=await page.evaluate(()=>{
    const r=document.createRange();r.selectNodeContents(document.getElementById('blocks'));const sel=window.getSelection();sel.removeAllRanges();sel.addRange(r);
    const dt=new DataTransfer(),evt=new ClipboardEvent('copy',{clipboardData:dt,bubbles:true,cancelable:true});
    document.dispatchEvent(evt);return {text:dt.getData('text/plain'),prevented:evt.defaultPrevented};
  });
  assert.equal(copied.prevented,true);
  assert.match(copied.text,/研究方法\n调度验证/);
  assert.match(copied.text,/比较 Soft 与 EDF/);
  assert.ok(copied.text.includes(tex`$\widehat{D}\leq 10$`));
  assert.ok(copied.text.includes(tex`$$\Delta Q=0$$`));
  assert.ok(copied.text.includes(tex`$\Delta Q$\tLatency`)||copied.text.includes('$\\Delta Q$\tLatency'));
  assert.ok(copied.text.includes('2.75\t$\\widehat{D}+1$'));
  assert.match(copied.text,/Choose \$\\Delta Q=0\$/);
  assert.match(copied.text,/\[12, 17\]/);
  assert.doesNotMatch(copied.text,/定位英文|重译|SECRET_SOURCE_COMMENT|internal_source_filename|\\hypersetup|\\setlength|\\footnotesize|\\QueueGrowth|\\PredD|\\soft|\[\[LOCK_/);
  // A selected formula is copied atomically, and a selected text substring retains boundaries.
  const partial=await page.evaluate(()=>{
    const node=document.querySelector('[data-block-id="projected-para"] .zh-text').firstChild;const r=document.createRange();r.setStart(node,0);r.setEnd(node,2);const sel=window.getSelection();sel.removeAllRanges();sel.addRange(r);const dt=new DataTransfer();document.dispatchEvent(new ClipboardEvent('copy',{clipboardData:dt,bubbles:true,cancelable:true}));return dt.getData('text/plain');
  });
  assert.equal(partial,'比较');
  const atomic=await page.evaluate(()=>{
    const node=document.querySelector('[data-block-id="projected-para"] .math');const r=document.createRange();r.selectNode(node);const sel=window.getSelection();sel.removeAllRanges();sel.addRange(r);const dt=new DataTransfer();document.dispatchEvent(new ClipboardEvent('copy',{clipboardData:dt,bubbles:true,cancelable:true}));return dt.getData('text/plain');
  });
  assert.equal(atomic,tex`$\widehat{D}\leq 10$`);
  await send(page,snap(title,2,{blocks,referenceVersion:'v2'}));
  assert.equal(await page.locator('[data-block-id="projected-para"] .reference-marker').nth(0).textContent(),'[paperA, paperB]');
  // Opening an editor always restores raw source, not the projected rendering.
  await page.locator('[data-block-id="projected-para"] .editable-formula').dblclick();
  const editor=page.locator('[data-block-id="projected-para"] .formula-editor');
  assert.equal(await editor.inputValue(),tex`\PredD\leq 10`);
  await editor.fill(tex`\PredD\leq 20`);
  await page.waitForFunction(()=>document.querySelector('[data-block-id="projected-para"] .formula-live-preview .math')?.dataset.mathRendered==='true');
  assert.match(await page.locator('[data-block-id="projected-para"] .formula-live-preview .math').getAttribute('data-copy-text'),/widehat/);
  const native=await editor.evaluate(e=>{e.focus();e.select();const dt=new DataTransfer(),evt=new ClipboardEvent('copy',{clipboardData:dt,bubbles:true,cancelable:true});e.dispatchEvent(evt);return evt.defaultPrevented;});
  assert.equal(native,false,'native editor copying is not overridden');
  await page.getByRole('button',{name:'取消公式编辑'}).click();
  await page.locator('[data-block-id="projected-table"] [data-cell-id="r2c2"]').dblclick();
  assert.equal(await page.locator('[data-block-id="projected-table"] .table-editor').inputValue(),tex`$\PredD+1$`);
  assert.deepEqual(outside,[]);
 }finally{await browser.close();await new Promise(resolve=>server.close(resolve));}
});
test('browser: static math aliases render bold Greek, matrix and raw macro editor without external requests',{skip:!available?'Playwright + Chromium/Edge required':false,timeout:45000},async()=>{
 const http=require('node:http');let origin='';const outside=[];
 const server=http.createServer((req,res)=>{
  if(req.url==='/'){res.setHeader('Content-Type','text/html;charset=utf-8');return res.end(html(origin));}
  const rel=decodeURIComponent(req.url.split('?')[0]).replace(/^\//,'');const dest=path.resolve(root,rel);
  if(!rel.startsWith('media/')||!dest.startsWith(root+path.sep)||!fs.existsSync(dest)||!fs.statSync(dest).isFile()){res.statusCode=404;return res.end();}
  res.setHeader('Content-Type',dest.endsWith('.js')?'text/javascript':dest.endsWith('.css')?'text/css':'application/octet-stream');fs.createReadStream(dest).pipe(res);
 });
 await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));origin='http://127.0.0.1:'+server.address().port;
 const browser=await playwright.chromium.launch({executablePath:edge,headless:true,args:['--no-sandbox']});
 try{
  const page=await browser.newPage({viewport:{width:900,height:1000}});
  await page.addInitScript(()=>{window.sent=[];window.webviewState={};window.acquireVsCodeApi=()=>({postMessage:m=>window.sent.push(m),getState:()=>window.webviewState,setState:s=>window.webviewState=s});});
  await page.route('**/*',r=>{if(r.request().url().startsWith(origin))return r.continue();outside.push(r.request().url());return r.abort();});await page.goto(origin);
  const t=String.raw,macros={v:t`{x_{i}}`,boldv:t`{\boldsymbol{\alpha}}`,linked:t`{{\mathbf{X}}}`,mt:t`{\begin{bmatrix}1&0\\0&2\end{bmatrix}}`,bad:t`{\input{hidden}}`};
  const tex=t`\v+\boldv+\linked`,displayTex=t`{x_{i}}+{\boldsymbol{\alpha}}+{{\mathbf{X}}}`;
  const para=block({id:'alias-edit',source:'Example $'+tex+'$.',chinese:'Example [[LOCK_a1]].',displayMacros:macros,atoms:[{id:'a1',kind:'math',text:'$'+tex+'$',displayText:'$'+displayTex+'$'}],formulas:[{id:'a1',tex,displayTex,display:false,editable:true}]});
  const matrix=block({id:'matrix-alias',kind:'math',source:t`\[\mt\]`,displayMacros:macros,chinese:'',atoms:[],editable:false,status:'readonly',formulas:[]});
  const bad=block({id:'bad-alias',kind:'math',source:t`\[\bad\]`,displayMacros:macros,chinese:'',atoms:[],editable:false,status:'readonly',formulas:[]});
  await send(page,snap(para,1,{blocks:[para,matrix,bad]}));
  await page.waitForFunction(()=>document.querySelectorAll('#blocks .math[data-math-rendered]').length===3&&[...document.querySelectorAll('#blocks .math[data-math-rendered]')].every(e=>e.dataset.mathRendered!=='pending'));
  for(const id of ['alias-edit','matrix-alias']){const el=page.locator('[data-block-id="'+id+'"] .math');assert.equal(await el.getAttribute('data-math-rendered'),'true',id);assert.ok(await el.locator('svg').count()>=1);assert.equal(await el.locator('[data-mml-node="merror"],[data-mjx-error]').count(),0);}
  assert.equal(await page.locator('[data-block-id="bad-alias"] .math').getAttribute('data-math-rendered'),'fallback');
  await page.locator('[data-block-id="alias-edit"] [data-formula-id="a1"]').dblclick();
  const editor=page.locator('[data-block-id="alias-edit"] .formula-editor');assert.equal(await editor.inputValue(),tex);
  await editor.fill(t`\v+\boldv+\linked+1`);
  await page.waitForFunction(()=>document.querySelector('.formula-preview-node')?.dataset.mathRendered==='true'&&document.querySelector('.formula-preview-node svg'));
  assert.equal(await editor.inputValue(),t`\v+\boldv+\linked+1`);
  assert.equal((await messagesFor(page,'formulaEdit')).length,0);assert.deepEqual(outside,[]);
 }finally{await browser.close();await new Promise(resolve=>server.close(resolve));}
});
test('browser: declared unary and zero-argument math aliases and literal operators project in raw formula draft without guessing',{skip:!available?'Playwright + Chromium/Edge required':false,timeout:45000},async()=>{
 const http=require('node:http');let origin='';const outside=[];
 const server=http.createServer((req,res)=>{
  if(req.url==='/'){res.setHeader('Content-Type','text/html;charset=utf-8');return res.end(html(origin));}
  const rel=decodeURIComponent(req.url.split('?')[0]).replace(/^\//,'');const dest=path.resolve(root,rel);
  if(!rel.startsWith('media/')||!dest.startsWith(root+path.sep)||!fs.existsSync(dest)||!fs.statSync(dest).isFile()){res.statusCode=404;return res.end();}
  res.setHeader('Content-Type',dest.endsWith('.js')?'text/javascript':dest.endsWith('.css')?'text/css':'application/octet-stream');fs.createReadStream(dest).pipe(res);
 });
 await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));origin='http://127.0.0.1:'+server.address().port;
 const browser=await playwright.chromium.launch({executablePath:edge,headless:true,args:['--no-sandbox']});
 try{
  const page=await browser.newPage({viewport:{width:900,height:1000}});
  await page.addInitScript(()=>{window.sent=[];window.webviewState={};window.acquireVsCodeApi=()=>({postMessage:m=>window.sent.push(m),getState:()=>window.webviewState,setState:s=>window.webviewState=s});});
  await page.route('**/*',r=>{if(r.request().url().startsWith(origin))return r.continue();outside.push(r.request().url());return r.abort();});await page.goto(origin);
  const t=String.raw;
  // Host transports only declared, validated static templates. #1 is a single
  // bounded argument and #0 an explicitly declared, fully projected static math expression.
  const macros={'ve#1':t`{\boldsymbol{#1}}`,'hv#1':t`{\widehat{{\boldsymbol{#1}}}}`,'diag#0':t`{\operatorname{diag}}`,'firstmark#0':t`{\dot{{\boldsymbol{x}}}}`,'secondmark#0':t`{\ddot{{\boldsymbol{x}}}}`,'chainzero#0':t`{\hat{{\bar{{\dot{{\boldsymbol{x}}}}}}}}`,'chainunary#1':t`{\hat{{\bar{{\dot{{\boldsymbol{#1}}}}}}}}`,'toodeep#0':'{'.repeat(14)+'x'+'}'.repeat(14),'toodeepunary#1':'{'.repeat(14)+'#1'+'}'.repeat(14),'deepbare':'{'.repeat(8)+'x'+'}'.repeat(8),'normx#1':t`{\left\lVert{#1}\right\rVert}`,'setx#1':t`{\left\{{#1}\right\}}`,'opstar#0':t`{\operatorname*{arg\,min}}`,'thinmark#0':t`{\,\mathrm{d}}`,'badleft#1':t`{\left({#1}}`,'badhtml#0':t`{<img>}`,'badzero#0':t`{\href{https://example.invalid}{x}}`,'badbrace#0':t`{\dot{x}}}`,'placeholder#0':t`{\boldsymbol{#1}}`,'unknownbody#0':t`{\NonexistentAlias{x}}`,'bad#1':t`{\href{https://example.invalid}{#1}}`,mat:t`{\begin{bmatrix}1&0\\0&2\end{bmatrix}}`};
  const original=t`\firstmark`,projected=t`{\dot{{\boldsymbol{x}}}}`;
  const para=block({id:'parameter-alias',source:'Example $'+original+'$.',chinese:'Example [[LOCK_a1]].',displayMacros:macros,atoms:[{id:'a1',kind:'math',text:'$'+original+'$',displayText:'$'+projected+'$'}],formulas:[{id:'a1',tex:original,displayTex:projected,display:false,editable:true}]});
  await send(page,snap(para,1));
  await page.waitForFunction(()=>document.querySelector('.zh-text .math[data-math-rendered="true"] svg'));
  assert.equal(await page.locator('.zh-text .math').getAttribute('data-copy-text'),'$'+projected+'$');
  await page.locator('[data-formula-id="a1"]').dblclick();
  const editor=page.locator('.formula-editor'),preview=page.locator('.formula-preview-node');assert.equal(await editor.inputValue(),original);
  const valid=[t`\dot{\ve{A}}+\hv{\alpha}+\diag(X)+\ve{\frac{1}{x}}`,t`\begin{cases}\ve{x},&x>0\\\diag(X),&x\leq 0\end{cases}+\mat`,t`\ve y+\ve\beta+\boldsymbol{z}`,t`\firstmark+\secondmark{}+\diag(X)`,t`\ve{\firstmark}+\secondmark`,t`\chainzero+\chainunary{y}`,t`\normx{\ve{x}}+\setx{\ve{y}}+\opstar_z+\thinmark`];
  for(const raw of valid){
   await editor.fill(raw);
   await page.waitForFunction(()=>document.querySelector('.formula-preview-node')?.dataset.mathRendered==='true'&&document.querySelector('.formula-preview-node svg'));
   assert.equal(await editor.inputValue(),raw);
   const shown=await preview.getAttribute('data-copy-text');assert.match(shown,/\\boldsymbol/);assert.doesNotMatch(shown,/\\ve\b|\\hv\b|\\diag\b|\\mat\b|\\firstmark\b|\\secondmark\b|\\chainzero\b|\\chainunary\b|\\normx\b|\\setx\b|\\opstar\b|\\thinmark\b/);
   assert.equal(await preview.locator('[data-mml-node="merror"],[data-mjx-error]').count(),0);
  }
  for(const raw of [t`\ve{`,t`\MissingDeclaredAlias{x}`,t`\bad{x}`,t`\ve{\input{hidden}}`,t`\UnknownZeroArgumentAlias`,t`\badzero`,t`\badbrace`,t`\placeholder`,t`\unknownbody`,t`\toodeep`,t`\toodeepunary{x}`,t`\deepbare`,t`\badleft{x}`,t`\badhtml`]){
   await editor.fill(raw);await page.waitForFunction(()=>document.querySelector('.formula-preview-node')?.dataset.mathRendered==='fallback');
   assert.equal(await editor.inputValue(),raw);assert.equal(await preview.locator('svg').count(),0);
  }
  const final=t`\firstmark+\secondmark{}+\diag(X)`;await editor.fill(final);await page.waitForFunction(()=>document.querySelector('.formula-preview-node')?.dataset.mathRendered==='true'&&document.querySelector('.formula-preview-node svg'));
  assert.equal((await messagesFor(page,'formulaEdit')).length,0);
  await page.getByRole('button',{name:'生成公式修改建议'}).click();
  assert.equal((await messagesFor(page,'formulaEdit')).at(-1).text,final);assert.deepEqual(outside,[]);
 }finally{await browser.close();await new Promise(resolve=>server.close(resolve));}
});
test('browser: accessibility-projected math avoids undefined red SVG and viewport overflow; malformed formulas retain clean fallback',{skip:!available?'Playwright + Chromium/Edge required':false,timeout:45000},async()=>{
 const http=require('node:http');let origin='';const outside=[];
 const server=http.createServer((req,res)=>{
  if(req.url==='/'){res.setHeader('Content-Type','text/html;charset=utf-8');return res.end(html(origin));}
  const rel=decodeURIComponent(req.url.split('?')[0]).replace(/^\//,'');const dest=path.resolve(root,rel);
  if((!rel.startsWith('media/'))||!dest.startsWith(root+path.sep)||!fs.existsSync(dest)||!fs.statSync(dest).isFile()){res.statusCode=404;return res.end();}
  res.setHeader('Content-Type',dest.endsWith('.js')?'text/javascript':dest.endsWith('.css')?'text/css':'application/octet-stream');fs.createReadStream(dest).pipe(res);
 });
 await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));origin='http://127.0.0.1:'+server.address().port;
 const browser=await playwright.chromium.launch({executablePath:edge,headless:true,args:['--no-sandbox']});
 try{
  const page=await browser.newPage({viewport:{width:680,height:900}});
  await page.addInitScript(()=>{window.sent=[];window.webviewState={};window.acquireVsCodeApi=()=>({postMessage:m=>window.sent.push(m),getState:()=>window.webviewState,setState:s=>window.webviewState=s});});
  await page.route('**/*',route=>{if(route.request().url().startsWith(origin))return route.continue();outside.push(route.request().url());return route.abort();});
  await page.goto(origin);
  const tex=String.raw;
  const raw=tex`\BeginAccSupp{method=hex,unicode,ActualText=00440302}\widehat{D}\EndAccSupp{}=3`;
  const clean=tex`\widehat{D}=3`;
  const math=(id,source,displaySource)=>block({id,kind:'math',source,chinese:'',displaySource,editable:false,status:'readonly',atoms:[],formulas:[]});
  const inline=block({id:'acc-inline',source:'An inline formula.',chinese:'公式 [[LOCK_a1]]。',atoms:[{id:'a1',kind:'math',text:'$'+raw+'$',displayText:'$'+clean+'$'}],formulas:[{id:'a1',tex:raw,displayTex:clean,display:false,editable:true}]});
  const tab=block({id:'acc-table',kind:'table',editable:false,status:'readonly',source:'synthetic table',chinese:'',atoms:[],tables:[{id:'t',caption:'$'+raw+'$',displayCaption:'$'+clean+'$',style:'booktabs',columns:[{align:'left'}],rows:[{cells:[{id:'c',tex:'$'+raw+'$',displayTex:'$'+clean+'$',col:0,colspan:1,rowspan:1,editable:true}]}]}]});
  const long=Array.from({length:90},(_,i)=>'x_{'+(i+1)+'}').join('+');
  const blocks=[inline,math('acc-display',tex`\begin{equation}${raw}\end{equation}`,tex`\begin{equation}${clean}\end{equation}`),tab,
   math('unknown',tex`$$\SyntheticUndefinedWidget{x}=3$$`),
   math('syntax',tex`$$\frac{1}{$$`),
   math('malformed-acc',tex`$$\BeginAccSupp{method=hex,unicode,ActualText=00440302}x=2$$`),
   math('valid-red',tex`$$\color{red}{x}=3$$`),
   math('long', '$$'+long+'$$')];
  await send(page,snap(inline,1,{blocks}));
  await page.waitForFunction(()=>document.querySelectorAll('#blocks .math[data-math-rendered]').length>=9&&Array.from(document.querySelectorAll('#blocks .math[data-math-rendered]')).every(x=>x.dataset.mathRendered!=='pending'));
  for(const id of ['acc-inline','acc-display','valid-red','long']){
    assert.equal(await page.locator('[data-block-id="'+id+'"] .zh-text .math').getAttribute('data-math-rendered'),'true',id);
    assert.ok(await page.locator('[data-block-id="'+id+'"] .zh-text .math svg').count()>=1,id);
  }
  assert.equal(await page.locator('[data-block-id="acc-table"] .visual-content .math[data-math-rendered="true"]').count(),2);
  for(const id of ['unknown','syntax','malformed-acc']){
    const bad=page.locator('[data-block-id="'+id+'"] .zh-text .math');
    assert.equal(await bad.getAttribute('data-math-rendered'),'fallback',id);
    assert.equal(await bad.locator('svg').count(),0,id);
    assert.match(await bad.textContent(),/公式预览不可用/);
    assert.doesNotMatch(await bad.getAttribute('aria-label'),/BeginAccSupp|ActualText|SyntheticUndefinedWidget/);
  }
  assert.equal(await page.locator('#blocks [data-mml-node="merror"],#blocks [data-mjx-error],#blocks [data-mml-node="mtext"][fill="red"][stroke="red"]').count(),0);
  const geometry=await page.evaluate(()=>({viewport:innerWidth,document:document.documentElement.scrollWidth,wide:document.querySelector('[data-block-id="long"] .math').scrollWidth,local:document.querySelector('[data-block-id="long"] .math').clientWidth}));
  assert.ok(geometry.document<=geometry.viewport+2,JSON.stringify(geometry));
  assert.ok(geometry.wide>geometry.local,'long formula scrolls locally instead of clipping');
  const copied=await page.evaluate(()=>{const r=document.createRange();r.selectNodeContents(document.getElementById('blocks'));const s=window.getSelection();s.removeAllRanges();s.addRange(r);const dt=new DataTransfer(),e=new ClipboardEvent('copy',{bubbles:true,cancelable:true,clipboardData:dt});document.dispatchEvent(e);return dt.getData('text/plain');});
  assert.ok(copied.includes(tex`$\widehat{D}=3$`));
  assert.doesNotMatch(copied,/BeginAccSupp|EndAccSupp|ActualText|SyntheticUndefinedWidget/);
  await page.locator('#show-source').check();
  assert.match(await page.locator('[data-block-id="malformed-acc"] .source-text').textContent(),/BeginAccSupp/);
  await page.locator('#show-source').uncheck();
  await page.locator('[data-block-id="acc-inline"] .editable-formula').dblclick();
  const editor=page.locator('[data-block-id="acc-inline"] .formula-editor');
  assert.equal(await editor.inputValue(),raw);
  await page.waitForFunction(()=>document.querySelector('[data-block-id="acc-inline"] .formula-live-preview .math')?.dataset.mathRendered==='true');
  await editor.fill(raw.replace('=3','=4'));
  assert.equal(await editor.inputValue(),raw.replace('=3','=4'));
  assert.equal(await page.locator('[data-block-id="acc-inline"] .formula-live-preview .math').getAttribute('data-math-rendered'),'fallback');
  assert.doesNotMatch(await page.locator('[data-block-id="acc-inline"] .formula-live-preview').textContent(),/ActualText|BeginAccSupp/);
  await page.getByRole('button',{name:'取消公式编辑'}).click();
  await page.locator('[data-block-id="acc-table"] .editable-cell').dblclick();
  const cell=page.locator('[data-block-id="acc-table"] .table-editor');
  assert.equal(await cell.inputValue(),'$'+raw+'$');
  await page.waitForFunction(()=>document.querySelector('[data-block-id="acc-table"] .table-live-preview .math')?.dataset.mathRendered==='true');
  await cell.fill('$'+raw.replace('=3','=5')+'$');
  assert.equal(await cell.inputValue(),'$'+raw.replace('=3','=5')+'$');
  assert.equal(await page.locator('[data-block-id="acc-table"] .table-live-preview .math').getAttribute('data-math-rendered'),'fallback');
  assert.doesNotMatch(await page.locator('[data-block-id="acc-table"] .table-live-preview').textContent(),/ActualText|BeginAccSupp/);
  assert.deepEqual(outside,[]);
 }finally{await browser.close();await new Promise(resolve=>server.close(resolve));}
});
test('browser: continuous rich paragraph edits prose and multiple protected values in one explicit transaction, preserves locks and recovery',{skip:!available?'Playwright + Chromium/Edge required':false,timeout:45000},async()=>{
 const http=require('node:http');let origin='';const outside=[];
 const server=http.createServer((req,res)=>{
  if(req.url==='/'){res.setHeader('Content-Type','text/html;charset=utf-8');return res.end(html(origin));}
  const rel=decodeURIComponent(req.url.split('?')[0]).replace(/^\//,'');const dest=path.resolve(root,rel);
  if((!rel.startsWith('media/'))||!dest.startsWith(root+path.sep)||!fs.existsSync(dest)||!fs.statSync(dest).isFile()){res.statusCode=404;return res.end();}
  res.setHeader('Content-Type',dest.endsWith('.js')?'text/javascript':dest.endsWith('.css')?'text/css':'application/octet-stream');fs.createReadStream(dest).pipe(res);
 });
 await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));origin='http://127.0.0.1:'+server.address().port;
 const browser=await playwright.chromium.launch({executablePath:edge,headless:true,args:['--no-sandbox']});
 try{
  const page=await browser.newPage({viewport:{width:850,height:900}});
  await page.addInitScript(()=>{window.sent=[];window.webviewState={};window.acquireVsCodeApi=()=>({postMessage:m=>window.sent.push(m),getState:()=>window.webviewState,setState:s=>window.webviewState=s});});
  await page.route('**/*',route=>{if(route.request().url().startsWith(origin))return route.continue();outside.push(route.request().url());return route.abort();});
  await page.goto(origin);
  const tex=String.raw;
  const canonical='方法[[LOCK_w]]采用[[LOCK_f]]，达标率[[LOCK_n]]。[[LOCK_c]]参见[[LOCK_r]]，[[LOCK_s]]';
  const b=block({id:'rich',source:'Example paper source',chinese:canonical,displayMacros:{PredD:tex`\widehat{D}`},translationReady:true,atoms:[
    {id:'w',kind:'whitespace',text:' '},{id:'f',kind:'math',text:tex`$\PredD=1$`,displayText:tex`$\widehat{D}=1$`},{id:'n',kind:'number',text:tex`74.9\%`},{id:'c',kind:'comment',text:''},{id:'r',kind:'citation',text:tex`\cite{paperA}`},{id:'s',kind:'number',text:'1,234'}
  ],inlineTargets:[{id:'f',kind:'formula',tex:tex`\PredD=1`,displayTex:tex`\widehat{D}=1`},{id:'n',kind:'number',tex:tex`74.9\%`},{id:'r',kind:'reference',tex:'paperA'}],
  formulas:[{id:'f',tex:tex`\PredD=1`,displayTex:tex`\widehat{D}=1`,editable:true,display:false}]});
  const fresh={documentHash:'doc-hash-1',references:{citations:{paperA:'1'}},referenceVersion:'r1'};
  await send(page,snap(b,1,fresh));
  await page.locator('[data-block-id="rich"] .zh-text').hover();
  await page.getByRole('button',{name:'编辑中文'}).click();
  const rich=page.locator('.rich-editor');
  assert.equal(await rich.getAttribute('contenteditable'),'true');
  assert.equal(await rich.locator('textarea').count(),0);
  assert.equal(await rich.locator('.rich-lock-invisible').count(),1,'only the comment is visually zero width');
  assert.equal(await rich.locator('.rich-lock-invisible').textContent(),'');
  assert.doesNotMatch(await rich.textContent(),/空白|注释|结构|LOCK_/);
  await page.waitForFunction(()=>document.querySelector('.rich-editor [data-inline-target="f"] svg'));
  // Native DOM text edit and IME preserve exact hidden and visible lock order.
  await rich.evaluate(e=>{e.focus();const t=e.firstChild;const r=document.createRange();r.setStart(t,t.length);r.collapse(true);const s=window.getSelection();s.removeAllRanges();s.addRange(r);e.dispatchEvent(new CompositionEvent('compositionstart',{bubbles:true,data:'gai'}));t.data='改进方法';e.dispatchEvent(new InputEvent('input',{bubbles:true,isComposing:true}));});
  assert.equal((await getSent(page,'draft')).length,0);
  await rich.evaluate(e=>e.dispatchEvent(new CompositionEvent('compositionend',{bubbles:true,data:'改进方法'})));
  const revised=canonical.replace('方法','改进方法');
  assert.equal((await getSent(page,'draft')).at(-1).text,revised);
  assert.equal((await getSent(page,'draft')).at(-1).baseDocumentHash,'doc-hash-1');
  // Reference-only refresh cannot disturb the caret or replace rich DOM.
  await rich.evaluate(e=>{const r=document.createRange();r.setStart(e.firstChild,2);r.collapse(true);const s=window.getSelection();s.removeAllRanges();s.addRange(r);});
  await send(page,snap(b,2,{...fresh,referenceVersion:'r2',references:{citations:{paperA:'2'}}}));
  assert.equal(await rich.evaluate(e=>window.getSelection().anchorNode===e.firstChild&&window.getSelection().anchorOffset===2),true);
  // Real selection over an atomic protected marker cannot delete it.
  await rich.evaluate(e=>{const r=document.createRange();r.selectNode(e.querySelector('[data-inline-target="f"]'));const s=window.getSelection();s.removeAllRanges();s.addRange(r);});
  const prevented=await rich.evaluate(e=>!e.dispatchEvent(new InputEvent('beforeinput',{inputType:'deleteContentBackward',bubbles:true,cancelable:true})));
  assert.equal(prevented,true);
  // Defensive recovery if renderer/native edit removes a lock anyway.
  await rich.evaluate(e=>{e.querySelector('[data-inline-target="f"]').remove();e.dispatchEvent(new InputEvent('input',{bubbles:true}));});
  assert.equal(await rich.locator('[data-inline-target="f"]').count(),1);
  assert.equal((await getSent(page,'draft')).at(-1).text,revised);
  // Formula double click and numeric natural percent both stage locally.
  await rich.locator('[data-inline-target="f"]').dblclick();
  const panel=page.locator('.inline-atom-editor'),field=panel.locator('.inline-atom-input');
  assert.equal(await field.inputValue(),tex`\PredD=1`);
  await field.fill(tex`\PredD=2`);
  await page.waitForFunction(()=>document.querySelector('.inline-atom-preview .math[data-math-rendered="true"] svg'));
  await panel.getByRole('button',{name:'暂存修改'}).click();
  await rich.locator('[data-inline-target="n"]').click();
  await field.fill('99.0%');
  assert.match(await panel.locator('.inline-atom-preview').textContent(),/99\.0%/);
  await panel.getByRole('button',{name:'暂存修改'}).click();
  await rich.locator('[data-inline-target="r"]').click();await field.fill('paperB');await panel.getByRole('button',{name:'暂存修改'}).click();
  const staged=(await getSent(page,'draft')).at(-1);
  assert.equal(staged.text,revised);
  assert.deepEqual(staged.atomEdits,[{id:'f',text:tex`\PredD=2`},{id:'n',text:tex`99.0\%`},{id:'r',text:'paperB'}]);
  assert.equal(staged.baseDocumentHash,'doc-hash-1');
  await page.waitForTimeout(1000);assert.equal((await getSent(page,'edit')).length,0,'no quota-consuming background mixed revisions while editing');
  await rich.locator('.rich-atom-readonly').dblclick();
  assert.equal((await getSent(page,'revealAtom')).at(-1).atomId,'s');
  await page.getByRole('button',{name:'结束编辑'}).click();
  assert.equal((await getSent(page,'edit')).length,1);
  const submitted=(await getSent(page,'edit'))[0];assert.deepEqual(submitted.atomEdits,staged.atomEdits);assert.equal(submitted.revision,staged.revision);
  assert.equal((await getSent(page,'formulaEdit')).length,0);
  assert.match(await page.locator('.zh-text').textContent(),/99\.0%/);
  const proposed={...b,status:'review',draft:revised,draftKind:'revise',draftAtomEdits:staged.atomEdits,draftBaseDocumentHash:'doc-hash-1',revision:staged.revision,proposal:{operationId:'mixed-op',operationType:'revise',atomEdits:staged.atomEdits,englishBefore:'old',englishAfter:'new',uncertain:true}};
  await send(page,snap(proposed,3,fresh));assert.equal(await page.getByRole('button',{name:'确认写回英文'}).isEnabled(),true);
  await page.getByRole('button',{name:'确认写回英文'}).click();
  const persisted=await page.evaluate(()=>window.webviewState);
  assert.deepEqual(persisted.pendingDrafts[0].atomEdits,staged.atomEdits);
  // New unstaged inline value is retained locally across reload, never put into the prior confirmed transaction.
  await page.locator('[data-block-id="rich"] .zh-text').hover();await page.getByRole('button',{name:'编辑中文'}).click();await rich.locator('[data-inline-target="n"]').click();await field.fill('97%');
  const pending=await page.evaluate(()=>window.webviewState);
  assert.equal(pending.inlinePending[0].text,'97%');
  assert.deepEqual(pending.pendingDrafts[0].atomEdits,staged.atomEdits);
  const reload=await browser.newPage();await boot(reload,pending);await send(reload,snap(proposed,4,fresh));
  await reload.waitForFunction(()=>!document.querySelector('.inline-atom-editor').hidden);
  assert.equal(await reload.locator('.inline-atom-input').inputValue(),'97%');
  // Same block hash but different preamble/document hash: preserve pending value, do not stage it.
  await send(reload,snap(proposed,5,{...fresh,documentHash:'doc-hash-2'}));
  assert.equal(await reload.getByRole('button',{name:'暂存修改'}).isDisabled(),true);
  assert.equal(await reload.locator('.inline-atom-input').inputValue(),'97%');
  // An old acknowledgement must not erase a newer same-text staged draft.
  const newer={...pending,pendingDrafts:[{...pending.pendingDrafts[0],revision:staged.revision+1,atomEdits:[{id:'n',text:'96'}]}]};
  const oldAck=await browser.newPage();await boot(oldAck,newer);await send(oldAck,snap(proposed,5,fresh));
  await send(oldAck,{type:'ack',status:'applied',operationId:'mixed-op',revision:staged.revision,blockId:'rich',documentUri:'file:///test/main.tex'});
  assert.equal((await oldAck.evaluate(()=>window.webviewState)).pendingDrafts[0].revision,staged.revision+1);
  assert.equal((await oldAck.evaluate(()=>window.webviewState)).inlinePending[0].text,'97%');
  // Unstaged value survives a host restart that gives the block a different ID.
  const orphan=await browser.newPage();await boot(orphan,pending);await send(orphan,snap({...b,id:'new-rich'},5,fresh));
  assert.match(await orphan.locator('#orphan-drafts').textContent(),/97%/);
  assert.deepEqual(outside,[]);
 }finally{await browser.close();await new Promise(resolve=>server.close(resolve));}
});
test('browser: research workspace bilingual reading, outline/search/viewport, safe foreign preview and research actions preserve active rich drafts',{skip:!available?'Playwright + Chromium/Edge required':false,timeout:45000},async()=>{
 const http=require('node:http');let origin='';const outside=[];
 const server=http.createServer((req,res)=>{
  if(req.url==='/'){res.setHeader('Content-Type','text/html;charset=utf-8');return res.end(html(origin));}
  const rel=decodeURIComponent(req.url.split('?')[0]).replace(/^\//,'');const dest=path.resolve(root,rel);
  if((!rel.startsWith('media/'))||!dest.startsWith(root+path.sep)||!fs.existsSync(dest)||!fs.statSync(dest).isFile()){res.statusCode=404;return res.end();}
  res.setHeader('Content-Type',dest.endsWith('.js')?'text/javascript':dest.endsWith('.css')?'text/css':'application/octet-stream');fs.createReadStream(dest).pipe(res);
 });
 await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));origin='http://127.0.0.1:'+server.address().port;
 const browser=await playwright.chromium.launch({executablePath:edge,headless:true,args:['--no-sandbox']});
 try{
  const page=await browser.newPage({viewport:{width:1280,height:860}});
  await page.addInitScript(()=>{window.sent=[];window.webviewState={};window.acquireVsCodeApi=()=>({postMessage:m=>window.sent.push(m),getState:()=>window.webviewState,setState:s=>window.webviewState=s});});
  await page.route('**/*',route=>{if(route.request().url().startsWith(origin))return route.continue();outside.push(route.request().url());return route.abort();});
  await page.goto(origin);
  const uri='file:///test/main.tex', foreignUri='file:///test/chapter.tex';
  const make=(id,kind,source,chinese,extra={})=>block({id,kind,source,chinese,atoms:[],baseHash:id,currentHash:id,status:'synced',translationReady:true,...extra});
  const title=make('title','title','Research project','科研示例');
  const h=make('sec1','heading','Methods','方法',{presentation:{role:'heading',headingLevel:1}});
  const body=make('body','paragraph','The scheduler applies a stable memory limit.','调度器采用稳定的显存上限。',{sourceUri:uri});
  const body2=make('body2','paragraph','Experimental details are documented.','实验方案记录完整。');
  const fig=make('fig','figure','Figure source','',{editable:false,status:'readonly',figureCaption:'Synthetic figure caption'});
  const h2=make('sec2','heading','Results','结果',{presentation:{role:'heading',headingLevel:1}});
  const foreign=make('foreign','paragraph','This chapter belongs to a different file.','这是其他文件中的只读内容。',{sourceUri:foreignUri});
  const blocks=[title,h,body,body2,fig,h2,foreign];
  const research={offline:false,annotations:[],glossary:{'memory budget':'显存预算'},projectContinuous:true};
  const extra={research,documentHash:'doc',projectFiles:[{uri,label:'main.tex'},{uri:foreignUri,label:'chapter.tex'}]};
  await send(page,snap(title,1,{...extra,blocks}));
  await page.waitForFunction(()=>window.sent.some(m=>m.type==='viewport'&&m.visibleBlockIds.includes('body')));
  assert.equal(await page.locator('#research-sidebar').isVisible(),false);
  assert.equal(await page.locator('[data-block-id="body"] .english-reading').isVisible(),false);
  await page.locator('#reading-layout').selectOption('side');
  assert.equal(await page.locator('[data-block-id="body"] .english-reading').textContent(),body.source);
  const side=await page.locator('[data-block-id="body"] .bilingual-row').evaluate(e=>({display:getComputedStyle(e).display,cols:getComputedStyle(e).gridTemplateColumns}));
  assert.equal(side.display,'grid');assert.match(side.cols,/px .*px/);
  await page.locator('#open-outline').click();
  assert.equal(await page.locator('#research-sidebar').isVisible(),true);
  assert.match(await page.locator('#outline-list').textContent(),/方法/);assert.match(await page.locator('#outline-list').textContent(),/图 · Synthetic figure caption/);
  // Collapse a chapter then navigate back to its content, without deleting entries.
  await page.locator('[data-outline-id="sec1"] .outline-toggle').click();
  assert.equal(await page.locator('[data-block-id="body"]').isVisible(),false);
  assert.equal(await page.locator('[data-block-id="body"]').count(),1);
  await page.locator('#open-search').click();await page.locator('#reading-search').fill('scheduler');
  await page.waitForTimeout(300);assert.match(await page.locator('#search-summary').textContent(),/1 个匹配/);
  assert.match(await page.locator('#search-results').textContent(),/scheduler/);
  await page.locator('#search-results .search-link').click();
  assert.equal(await page.locator('[data-block-id="body"]').isVisible(),true);
  await page.locator('#reading-layout').selectOption('stack');
  const english=page.locator('[data-block-id="body"] .english-reading');
  await english.evaluate(e=>{const t=e.firstChild,r=document.createRange();const pos=t.data.indexOf('scheduler');r.setStart(t,pos);r.setEnd(t,pos+9);const s=window.getSelection();s.removeAllRanges();s.addRange(r);e.dispatchEvent(new MouseEvent('dblclick',{bubbles:true}));});
  const locate=(await getSent(page,'researchAction')).at(-1);assert.equal(locate.action,'revealText');assert.equal(locate.query,'scheduler');assert.equal(locate.blockId,'body');assert.equal(locate.baseHash,'body');
  await send(page,{type:'focusBlock',documentUri:uri,blockId:'body2',query:'Experimental'});
  assert.equal(await page.locator('[data-block-id="body2"]').evaluate(e=>e.classList.contains('selected')),true);
  // Noncurrent continuous file is explicitly read-only, precise reveal routes to source URI.
  const other=page.locator('[data-block-id="foreign"]');
  assert.equal(await other.getAttribute('data-foreign'),'true');
  assert.match(await other.locator('.foreign-source-label').textContent(),/chapter\.tex · 只读预览/);
  await other.locator('.zh-text').dblclick();
  assert.equal(await other.locator('.rich-editor').isVisible(),false);
  await other.locator('.foreign-source-label').click();
  assert.equal((await getSent(page,'selectFile')).at(-1).uri,foreignUri);
  await other.locator('.english-reading').evaluate(e=>{const t=e.firstChild,r=document.createRange();r.setStart(t,5);r.setEnd(t,12);const s=window.getSelection();s.removeAllRanges();s.addRange(r);e.dispatchEvent(new MouseEvent('dblclick',{bubbles:true}));});
  assert.equal((await getSent(page,'researchAction')).at(-1).documentUri,foreignUri);
  // Local file navigation.
  await page.locator('#next-file').click();assert.equal((await getSent(page,'selectFile')).at(-1).uri,foreignUri);
  // Annotation and project actions use exact current blocks and safe payloads.
  await page.locator('[data-block-id="body2"] .zh-text').click();
  await page.locator('#open-annotations').click();await page.locator('#annotation-text').fill('私人备注：核对实验范围。');await page.locator('#save-annotation').click();
  const ann=(await getSent(page,'researchAction')).at(-1);assert.equal(ann.action,'annotate');assert.equal(ann.blockId,'body2');assert.equal(ann.baseHash,'body2');
  await send(page,{type:'researchResult',action:'annotate',ok:true,message:'已保存批注'});
  assert.equal(await page.locator('#annotation-text').inputValue(),'');
  await send(page,snap(title,2,{...extra,blocks,research:{...research,annotations:[{id:'note1',blockId:'body2',text:'私人备注：核对实验范围。',baseHash:'body2'}]}}));
  assert.match(await page.locator('#annotation-list').textContent(),/私人备注/);
  await page.locator('#annotation-list').getByRole('button',{name:'删除批注'}).click();assert.equal((await getSent(page,'researchAction')).at(-1).id,'note1');
  await page.locator('#open-research-tools').click();
  await page.locator('#toggle-offline').click();assert.equal((await getSent(page,'researchAction')).at(-1).mode,'on');
  await page.locator('[data-research-action="project"][data-mode="continuous"]').click();assert.equal((await getSent(page,'researchAction')).at(-1).action,'project');
  await page.locator('#glossary-key').fill('batch');await page.locator('#glossary-text').fill('批次');await page.locator('#save-glossary').click();
  assert.deepEqual((await getSent(page,'researchAction')).at(-1),{type:'researchAction',action:'glossary',documentUri:uri,key:'batch',text:'批次'});
  await page.locator('[data-research-action="consistency"]').click();
  await send(page,{type:'researchResult',action:'consistency',ok:true,message:'检查完成',items:[{id:'host-issued-result',title:'一致性问题',text:'<img src=x onerror=1>',uri,kind:'issue'}]});
  assert.equal(await page.locator('#research-result-items img').count(),0);
  await page.locator('#research-result-items').getByRole('button',{name:'定位'}).click();
  assert.deepEqual((await getSent(page,'researchAction')).at(-1),{type:'researchAction',action:'navigate',documentUri:uri,id:'host-issued-result'});
  // Rich English source changes stage via explicit local proposal action only.
  await page.locator('[data-block-id="body2"] .zh-text').click();
  await page.locator('[data-block-action="richEdit"]').click();
  assert.equal(await page.locator('#rich-edit-text').inputValue(),body2.source);
  await page.locator('#rich-edit-text').fill('Experimental details are fully documented.');
  await page.locator('#submit-rich-edit').click();
  const richAction=(await getSent(page,'researchAction')).at(-1);assert.equal(richAction.action,'richEdit');assert.equal(richAction.blockId,'body2');assert.equal(richAction.text,'Experimental details are fully documented.');
  assert.equal((await getSent(page,'edit')).length,0);
  await send(page,{type:'researchResult',action:'richEdit',ok:true,message:'本地预览已生成'});
  const kept={...body2,status:'conflict',draft:'raw conflict payload',draftExplicitRichSource:'Retained exact English draft $x+2$.'};
  const foreignKept={...foreign,status:'conflict',draft:'foreign conflict payload',draftExplicitRichSource:'Foreign raw draft must not be exposed'};
  await send(page,snap(title,3,{...extra,blocks:blocks.map(b=>b.id==='body2'?kept:b.id==='foreign'?foreignKept:b)}));
  const retained=page.locator('[data-block-id="body2"] .retained-rich');
  assert.equal(await retained.isVisible(),true);await retained.locator('summary').click();
  assert.equal(await retained.locator('pre').textContent(),'Retained exact English draft $x+2$.');
  assert.equal(await retained.getByRole('button',{name:'复制保留草稿'}).isVisible(),true);
  assert.doesNotMatch(await page.locator('[data-block-id="body2"] .zh-text').textContent(),/raw conflict payload|Retained exact/);
  assert.equal(await page.locator('[data-block-id="foreign"] .retained-rich').isVisible(),false);
  assert.doesNotMatch(await page.locator('[data-block-id="foreign"] .retained-rich').textContent(),/Foreign raw draft/);
  await send(page,snap(title,4,{...extra,blocks}));
  // Mode and outline changes never detach a live Chinese editor or hide its draft.
  await page.locator('[data-block-id="body"] .zh-text').dblclick();
  const editor=page.locator('[data-block-id="body"] .rich-editor');assert.equal(await editor.getAttribute('contenteditable'),'true');
  await editor.evaluate(e=>{e.dataset.testIdentity='same';e.firstChild.data='更新后的中文草稿。';e.dispatchEvent(new InputEvent('input',{bubbles:true}));});
  await page.locator('#reading-layout').selectOption('side');
  assert.equal(await editor.getAttribute('data-test-identity'),'same');assert.match(await editor.textContent(),/更新后的中文草稿/);
  await page.locator('#open-outline').click();await page.locator('[data-outline-id="sec1"] .outline-toggle').click();
  assert.equal(await editor.isVisible(),true,'active draft must not disappear on section collapse');
  assert.equal(await page.locator('[data-block-id="body2"]').isVisible(),false);
  assert.equal((await getSent(page,'edit')).length,0,'view operations must not dispatch AI revisions');
  const persisted=await page.evaluate(()=>window.webviewState);
  assert.equal(persisted.pendingDrafts[0].text,'更新后的中文草稿。');
  assert.equal(persisted.researchUi.layout,'side');
  // Large documents keep all source entries mounted while offscreen English
  // panes remain deferred and viewport priority advances to the visible chapter.
  const many=Array.from({length:140},(_,i)=>make('large-'+i,i%20===0?'heading':'paragraph','English segment '+i,'中文段落 '+i,i%20===0?{presentation:{role:'heading',headingLevel:1}}:{}));
  await send(page,{...snap(many[0],1,{...extra,blocks:many}),documentUri:'file:///test/large.tex',documentHash:'large-doc'});
  await page.waitForFunction(()=>document.querySelectorAll('#blocks .mirror-block').length===140&&window.sent.some(m=>m.type==='viewport'&&m.documentUri==='file:///test/large.tex'&&m.visibleBlockIds.length>0));
  const firstViewport=(await getSent(page,'viewport')).filter(m=>m.documentUri==='file:///test/large.tex'&&m.visibleBlockIds.length>0).at(-1);
  assert.ok(firstViewport.visibleBlockIds.length<140);
  assert.equal(await page.locator('body').getAttribute('data-large-document'),'true');
  const far=page.locator('[data-block-id="large-120"] .english-reading');
  assert.match(await far.textContent(),/即将显示/);
  await page.locator('#open-outline').click();await page.locator('[data-outline-id="large-120"] .outline-link').click();
  await page.waitForFunction(()=>document.querySelector('[data-block-id="large-120"] .english-reading').textContent.includes('English segment 120')&&window.sent.some(m=>m.type==='viewport'&&m.documentUri==='file:///test/large.tex'&&m.visibleBlockIds.includes('large-120')),{},{timeout:5000});
  assert.equal(await page.locator('#blocks .mirror-block').count(),140);
  assert.equal((await page.evaluate(()=>window.webviewState)).pendingDrafts[0].text,'更新后的中文草稿。');
  assert.deepEqual(outside,[]);
 }finally{await browser.close();await new Promise(resolve=>server.close(resolve));}
});

test('browser: damaged source remains visible, escaped and read-only until reparsed',{skip:!available?'Playwright + Chromium/Edge required':false,timeout:30000},async()=>{
  const browser=await playwright.chromium.launch({executablePath:edge,headless:true,args:['--no-sandbox']});
  try{
    const page=await browser.newPage();
    await boot(page);
    const recover=(id,source)=>block({id,source,chinese:source,atoms:[],editable:false,status:'readonly',kind:'recovery',reason:'第 7 行附近：数学定界符未闭合。仅本地只读。'});
    await page.addStyleTag({path:path.join(root,'media','studio.css')});
    const broken=recover('first','Cost $x <img src=x>');
    await send(page,snap(broken,1,{blocks:[broken,recover('tail','Tailword remains.')]}));
    assert.equal(await page.locator('.zh-text:visible').count(),2);
    assert.match(await page.locator('.zh-text').first().textContent(),/第 7 行/);
    assert.match(await page.locator('.zh-text').last().textContent(),/Tailword/);
    assert.equal(await page.locator('.zh-text .fallback-label:visible').count(),1);
    await send(page,snap(broken,2,{blocks:[recover('blank',''),broken,recover('tail','Tailword remains.')]}));
    assert.equal(await page.locator('.zh-text .fallback-label:visible').count(),1);
    assert.match(await page.locator('.zh-text .fallback-label:visible').textContent(),/第 7 行/);
    assert.equal(await page.locator('#blocks img').count(),0);
    assert.equal(await page.locator('#blocks [contenteditable=true]').count(),0);
    await send(page,snap(block(),3));
    assert.equal(await page.locator('[data-recovery=true]').count(),0);
  }finally{await browser.close();}
});

test('browser: old draft is copyable without attaching it to a new formula or offering retry',{skip:!available?'Playwright + Chromium/Edge required':false,timeout:30000},async()=>{
  const browser=await playwright.chromium.launch({executablePath:edge,headless:true,args:['--no-sandbox']});
  try{
    const page=await browser.newPage();
    await boot(page);
    await send(page,snap(block({status:'conflict',unverifiedDraft:true,editable:false,draftKind:'formula',
      draft:'y+1',reason:'草稿缺少可验证的目标',retainedChanges:['same → changed']})));
    assert.equal(await page.locator('.retained-rich:visible').count(),1);
    await page.locator('.retained-rich summary').click();
    assert.equal(await page.locator('.retained-rich-text').textContent(),'y+1\nsame → changed');
    assert.equal(await page.getByRole('button',{name:'重试公式校验'}).count(),0);
    assert.equal(await page.locator('.zh-text').textContent().then(x=>x.includes('y+1')),false);
      assert.equal(await page.locator('.formula-panel').isVisible(),false);
      assert.equal(await page.locator('.table-panel').isVisible(),false);
    assert.equal((await getSent(page,'formulaEdit')).length,0);
  }finally{await browser.close();}
});
test('browser: historical lock mismatch shows current source only, preserves old copy and permits only explicit single historical retranslation',{skip:!available?'Playwright + Chromium/Edge required':false,timeout:45000},async()=>{
 const http=require('node:http');let origin='';const outside=[];
 const server=http.createServer((req,res)=>{
  if(req.url==='/'){res.setHeader('Content-Type','text/html;charset=utf-8');return res.end(html(origin));}
  const rel=decodeURIComponent(req.url.split('?')[0]).replace(/^\//,'');const dest=path.resolve(root,rel);
  if(!rel.startsWith('media/')||!dest.startsWith(root+path.sep)||!fs.existsSync(dest)||!fs.statSync(dest).isFile()){res.statusCode=404;return res.end();}
  res.setHeader('Content-Type',dest.endsWith('.js')?'text/javascript':dest.endsWith('.css')?'text/css':'application/octet-stream');fs.createReadStream(dest).pipe(res);
 });
 await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));origin='http://127.0.0.1:'+server.address().port;
 const browser=await playwright.chromium.launch({executablePath:edge,headless:true,args:['--no-sandbox']});
 try{
  const page=await browser.newPage({viewport:{width:900,height:950}});await page.addInitScript(()=>{window.sent=[];window.webviewState={};window.acquireVsCodeApi=()=>({postMessage:m=>window.sent.push(m),getState:()=>window.webviewState,setState:s=>window.webviewState=s});});
  await page.route('**/*',r=>{if(r.request().url().startsWith(origin))return r.continue();outside.push(r.request().url());return r.abort();});await page.goto(origin);
  const source='\nA \\href{https://example.invalid}{\\emph{word}} followed by $x$ then $y$ then $k$.\n';
  const atomData=[['whitespace','\n'],['whitespace',' '],['structure','\\href{https://example.invalid}{'],['structure','\\emph{'],['structure','}'],['structure','}'],['whitespace',' '],['whitespace',' '],['math','$x$'],['whitespace',' '],['whitespace',' '],['math','$y$'],['whitespace',' '],['whitespace',' '],['math','$k$'],['whitespace','\n']];
  const atoms=atomData.map(([kind,text],i)=>({id:'a'+(i+1),kind,text}));
  const formulas=[{id:'a9',tex:'x',display:false,editable:true},{id:'a12',tex:'y',display:false,editable:true},{id:'a15',tex:'k',display:false,editable:true}];
  const prior='[[LOCK_a1]]甲[[LOCK_a2]][[LOCK_a3]][[LOCK_a4]]随后[[LOCK_a5]][[LOCK_a6]][[LOCK_a7]]再[[LOCK_a8]][[LOCK_a9]][[LOCK_a10]]再[[LOCK_a11]][[LOCK_a12]]。[[LOCK_a13]]<img src=x onerror=1>';
  const matching='[[LOCK_a1]]甲[[LOCK_a2]][[LOCK_a3]][[LOCK_a4]]词语[[LOCK_a5]][[LOCK_a6]][[LOCK_a7]]随后[[LOCK_a8]][[LOCK_a9]][[LOCK_a10]]再[[LOCK_a11]][[LOCK_a12]][[LOCK_a13]]再[[LOCK_a14]][[LOCK_a15]]。[[LOCK_a16]]';
  const b=block({id:'historical',source,displaySource:source,chinese:prior,atoms,formulas,baseHash:'same',currentHash:'same',status:'synced',translationReady:true,editable:true,canInsert:true,canDelete:true});
  const rootPanel=page.locator('[data-block-id="historical"]');
  await send(page,snap(b,1));
  await page.waitForFunction(()=>document.querySelectorAll('.zh-text .math[data-math-rendered="true"] svg').length>=3);
  assert.equal(await rootPanel.getAttribute('data-status'),'conflict');
  assert.equal(await rootPanel.locator('.zh-text .fallback-label').isVisible(),true);
  assert.deepEqual(await rootPanel.locator('.zh-text .math').evaluateAll(es=>es.map(e=>e.dataset.copyText)),['$x$','$y$','$k$']);
  assert.equal(await rootPanel.locator('.zh-text [data-formula-id]').count(),0);
  assert.equal(await rootPanel.locator('.zh-text').textContent().then(s=>s.includes('甲')),false);
  await rootPanel.locator('.retained-rich summary').click();assert.equal(await rootPanel.locator('.retained-rich-text').textContent(),prior);assert.equal(await rootPanel.locator('img').count(),0);
  assert.equal(await rootPanel.getByRole('button',{name:'编辑中文',exact:true}).count(),0);
  assert.equal(await rootPanel.getByRole('button',{name:'仅重译本段'}).count(),0);
  // A verified current mapping is not mistreated as a conflict.
  await send(page,snap({...b,chinese:matching},2));
  await page.waitForFunction(()=>document.querySelectorAll('.zh-text [data-formula-id]').length===3&&document.querySelectorAll('.zh-text .math[data-math-rendered="true"] svg').length>=3);
  assert.equal(await rootPanel.getAttribute('data-status'),'synced');assert.equal(await rootPanel.locator('.retained-rich').isVisible(),false);
  // Host explicitly identifies a historical committed record; present old raw text only in copy panel.
  const historical={...b,chinese:'',editable:false,translationReady:false,historicalAuthorConflict:true,retainedAuthorText:prior,status:'conflict',reason:'历史保护映射不兼容'};
  await send(page,snap(historical,3));
  assert.equal(await rootPanel.locator('.retained-rich').isVisible(),true);
  assert.equal(await rootPanel.locator('.retained-rich-text').textContent(),prior);
  await rootPanel.getByRole('button',{name:'仅重译本段',exact:true}).click();
  assert.deepEqual((await getSent(page,'retranslateHistorical')).at(-1),{type:'retranslateHistorical',documentUri:'file:///test/main.tex',blockId:'historical',baseHash:'same'});
  assert.equal((await getSent(page,'retranslateBlocks')).length,0);assert.equal((await getSent(page,'edit')).length,0);
  await send(page,snap({...historical,status:'translating'},4));assert.equal(await rootPanel.getByRole('button',{name:'仅重译本段',exact:true}).isDisabled(),true);assert.equal(await rootPanel.locator('.retained-rich').isVisible(),true);
  await send(page,snap({...b,chinese:matching},5));assert.equal(await rootPanel.locator('.retained-rich').isVisible(),false);
  // Old formula/table draft must not open an empty, unsafe editor.
  for(const [i,kind] of ['formula','table'].entries()){
   const oldDraft={...b,kind:kind==='table'?'table':'paragraph',editable:false,status:'conflict',translationReady:false,unverifiedDraft:true,draftKind:kind,draft:'old value <img src=x>',retainedChanges:['old → new'],reason:'旧目标未核实'};
   await send(page,snap(oldDraft,6+i));assert.equal(await rootPanel.locator('.formula-panel').isVisible(),false);assert.equal(await rootPanel.locator('.table-panel').isVisible(),false);assert.equal(await rootPanel.locator('.retained-rich').isVisible(),true);assert.equal(await rootPanel.locator('.retained-rich-text').textContent(),'old value <img src=x>\nold → new');assert.equal(await rootPanel.locator('img').count(),0);
  }
  assert.equal((await getSent(page,'retry')).length,0);assert.equal((await getSent(page,'formulaEdit')).length,0);assert.equal((await getSent(page,'tableCellEdit')).length,0);assert.deepEqual(outside,[]);
 }finally{await browser.close();await new Promise(resolve=>server.close(resolve));}
});
test('browser: source-backed macro manager requires explicit checked confirmation, renders local previews and stages bounded target edits',{skip:!available?'Playwright + Chromium/Edge required':false,timeout:45000},async()=>{
 const http=require('node:http');let origin='';const outside=[];
 const server=http.createServer((req,res)=>{
  if(req.url==='/'){res.setHeader('Content-Type','text/html;charset=utf-8');return res.end(html(origin));}
  const rel=decodeURIComponent(req.url.split('?')[0]).replace(/^\//,'');const dest=path.resolve(root,rel);
  if(!rel.startsWith('media/')||!dest.startsWith(root+path.sep)||!fs.existsSync(dest)||!fs.statSync(dest).isFile()){res.statusCode=404;return res.end();}
  res.setHeader('Content-Type',dest.endsWith('.js')?'text/javascript':dest.endsWith('.css')?'text/css':'application/octet-stream');fs.createReadStream(dest).pipe(res);
 });
 await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));origin='http://127.0.0.1:'+server.address().port;
 const browser=await playwright.chromium.launch({executablePath:edge,headless:true,args:['--no-sandbox']});
 try{
  const page=await browser.newPage({viewport:{width:1100,height:900}});page.setDefaultTimeout(6000);
  await page.addInitScript(()=>{window.sent=[];window.webviewState={};window.acquireVsCodeApi=()=>({postMessage:m=>window.sent.push(m),getState:()=>window.webviewState,setState:s=>window.webviewState=s});});
  await page.route('**/*',r=>{if(r.request().url().startsWith(origin))return r.continue();outside.push(r.request().url());return r.abort();});await page.goto(origin);
  const t=String.raw,doc='file:///test/main.tex',fingerprint='f'.repeat(64),f2='e'.repeat(64);
  const candidate={id:'candidate-1',name:'genericmath',fingerprint,defined:true,ambiguous:false,requiredArgs:1,occurrenceCount:1,declaration:t`\newcommand{\genericmath}[1]{\mathbf{#1}} <img src=x onerror=alert(1)>`,suggestedCategory:'math',suggestedMathTemplate:t`\mathbf{#1}`,suggestedPreview:{kind:'math',text:t`{\mathbf{x}}`}};
  const unknown={id:'candidate-2',name:'undetermined',fingerprint:f2,defined:false,ambiguous:false,requiredArgs:0,occurrenceCount:1};
  const state=(revision,candidates,extra={})=>({documentUri:doc,documentHash:'h1',sessionEpoch:42,revision,candidates,count:candidates.length,...extra});
  const source=t`\genericmath{x}`,original=block({kind:'readonly',source,chinese:source,atoms:[],editable:false,status:'readonly',translationReady:false});
  const snapMacro=(blocks,revision,candidates,extra={})=>snap(blocks[0],revision+1,{blocks,documentHash:'h1',sessionEpoch:42,macroCompatibility:state(revision,candidates,extra)});
  await send(page,snapMacro([original],0,[candidate,unknown]));
  await page.locator('#open-macro-compatibility').click();assert.equal(await page.locator('#macro-compatibility-dialog').evaluate(d=>d.open),true);
  assert.match(await page.locator('#macro-candidate-detail').textContent(),/<img src=x/);assert.equal(await page.locator('#macro-candidate-detail img').count(),0);
  assert.equal(await page.locator('#macro-rule-kind').inputValue(),'math');
  await page.waitForFunction(()=>document.querySelector('.macro-suggested-preview .math[data-math-rendered="true"] svg'));assert.equal(await page.locator('#blocks .macro-view').count(),0);assert.equal((await getSent(page,'macroCompatibilityAction')).length,0);
  await page.locator('#macro-rule-prepare').click();assert.equal((await getSent(page,'macroCompatibilityAction')).length,0);
  await page.locator('#macro-rule-confirm').click();let m=(await getSent(page,'macroCompatibilityAction')).at(-1);
  assert.deepEqual(m,{type:'macroCompatibilityAction',action:'confirm',documentUri:doc,documentHash:'h1',sessionEpoch:42,revision:0,candidateId:candidate.id,fingerprint,spec:{category:'math',requiredArgs:1,mathTemplate:t`\mathbf{#1}`}});
  await send(page,{type:'macroCompatibilityResult',action:'confirm',ok:true,message:'Saved',documentUri:doc});
  const active={...candidate,rule:{state:'active',enabled:true,category:'math',requiredArgs:1,mathTemplate:t`\mathbf{#1}`}};
  const preview={id:'occ1',candidateId:candidate.id,name:candidate.name,fingerprint,kind:'math',text:t`{\mathbf{x}}`,source,targets:[{id:'target-1',kind:'math',argument:1,value:'x'}]};
  const rendered={...original,macroPreviews:[preview]};
  await send(page,snapMacro([rendered],1,[active,unknown]));
  await page.locator('#close-macro-compatibility').click();
  await page.waitForFunction(()=>document.querySelector('.macro-view .math[data-math-rendered="true"] svg'));
  assert.equal(await page.locator('.macro-view [data-mml-node="merror"]').count(),0);
  assert.equal(await page.locator('#blocks .macro-view').count(),1);
  await page.locator('[data-macro-target="target-1"]').click();
  assert.equal(await page.locator('#macro-target-value').inputValue(),'x');
  assert.equal(await page.locator('#macro-target-mode option').count(),1);
  await page.locator('#macro-target-value').fill('y');
  await page.locator('#macro-target-preview').click();m=(await getSent(page,'macroCompatibilityAction')).at(-1);
  assert.equal(m.action,'editPreview');assert.equal(m.targetId,'target-1');assert.equal(m.occurrenceId,'occ1');assert.equal(m.value,'y');assert.equal(m.mode,'raw');assert.equal(await page.locator('#macro-target-apply').count(),0);
  await send(page,{type:'macroCompatibilityResult',action:'editPreview',ok:true,message:'Validated',documentUri:doc});
  const proposed={...rendered,macroPreviews:[{...preview,targets:[{...preview.targets[0],draft:{value:'y',mode:'raw'},proposal:{id:'proposal1',before:'x',after:'y'}}]}]};
  await send(page,snapMacro([proposed],1,[active,unknown]));
  await page.locator('#macro-target-apply').click();m=(await getSent(page,'macroCompatibilityAction')).at(-1);assert.equal(m.action,'applyEdit');assert.equal(m.proposalId,'proposal1');assert.equal(m.targetId,'target-1');
  await send(page,{type:'macroCompatibilityResult',action:'applyEdit',ok:true,message:'Applied',documentUri:doc});
  await page.locator('[data-candidate-id="candidate-2"]').click();assert.equal(await page.locator('#macro-rule-kind').inputValue(),'');
  await page.locator('#macro-rule-prepare').click();assert.equal(await page.locator('#macro-rule-confirm').isVisible(),false);
  await page.locator('#macro-rule-kind').selectOption('math');await page.locator('#macro-rule-required').fill('0');await page.locator('#macro-rule-template').fill(t`\input{bad}`);
  await page.locator('#macro-rule-prepare').click();assert.equal(await page.locator('#macro-rule-confirm').isVisible(),false);
  await page.locator('#macro-rule-template').fill(t`\alpha`);await page.locator('#macro-rule-prepare').click();assert.equal(await page.locator('#macro-rule-confirm').isVisible(),true);
  const stale={...active,rule:{...active.rule,state:'stale'}};
  await send(page,snapMacro([original],2,[stale,unknown],{retainedDrafts:[{id:'draft-1',name:'genericmath',argument:1,value:'<img src=x>',mode:'raw',reason:'stale'}]}));
  assert.equal(await page.locator('#macro-rule-confirm').isVisible(),false);
  const retainedHost=page.locator('#macro-retained-drafts details').filter({hasText:'stale'});await retainedHost.locator('summary').click();assert.equal(await retainedHost.locator('textarea').inputValue(),'<img src=x>');assert.equal(await page.locator('#macro-retained-drafts img').count(),0);
  await page.locator('[data-candidate-id="candidate-1"]').click();
  await page.locator('#macro-rule-prepare').click();await page.locator('#macro-rule-confirm').click();m=(await getSent(page,'macroCompatibilityAction')).at(-1);assert.equal(m.action,'confirm');assert.equal(m.revision,2);
  assert.equal((await getSent(page,'edit')).length,0);assert.equal((await getSent(page,'formulaEdit')).length,0);assert.deepEqual(outside,[]);
 }finally{await browser.close();await new Promise(resolve=>server.close(resolve));}
});
test('browser: macro text preview only translates explicitly; layout hiding, raw structures and rule lifecycle stay separate',{skip:!available?'Playwright + Chromium/Edge required':false,timeout:30000},async()=>{
 const browser=await playwright.chromium.launch({executablePath:edge,headless:true,args:['--no-sandbox']});
 try{
  const page=await browser.newPage();page.setDefaultTimeout(5000);await boot(page);
  const doc='file:///test/main.tex',fp='a'.repeat(64);
  const c=(id,name,category,args,extra={})=>({id,name,fingerprint:fp,defined:true,ambiguous:false,requiredArgs:args,occurrenceCount:1,rule:{category,requiredArgs:args,state:'active',enabled:true,...extra}});
  const a=c('text','customText','text',1,{textArgs:[1]}),l=c('layout','customLayout','layout',0),r=c('structure','customStruct','structure',1,{label:'Test'});
  const p=(candidate,id,kind,text,source,extra={})=>({candidateId:candidate.id,id,name:candidate.name,fingerprint:fp,kind,text,source,coversBlock:true,...extra});
  const b=(id,preview)=>block({id,kind:'readonly',source:preview.source,chinese:preview.source,atoms:[],editable:false,status:'readonly',macroPreviews:[preview]});
  const literal={id:'literal',name:'literalMacro',fingerprint:fp,defined:true,ambiguous:false,requiredArgs:0,occurrenceCount:1,suggestedCategory:'text',suggestedLabel:'Literal text'};
  const text=p(a,'text-occ','text','Original example',String.raw`\customText{Original example}`,{canTranslate:true,targets:[{id:'argtext',kind:'text',argument:1,value:'Original example'}]});
  const layout=p(l,'layout-occ','hidden','',String.raw`\customLayout`);
  const structure=p(r,'structure-occ','structure','<img src=x>',String.raw`\customStruct{<img src=x>}`);
  const ss=(revision,candidates,previews)=>snap(previews[0],revision+1,{blocks:previews,sessionEpoch:51,documentHash:'doc',macroCompatibility:{documentUri:doc,documentHash:'doc',sessionEpoch:51,revision,candidates,count:candidates.length}});
  await send(page,ss(0,[a,l,r,literal],[b('text-block',text),b('layout-block',layout),b('struct-block',structure)]));
  assert.equal((await getSent(page,'macroCompatibilityAction')).length,0);
  assert.equal(await page.locator('.macro-view[data-occurrence-id="layout-occ"]').isVisible(),false);
  assert.equal(await page.locator('.macro-view[data-occurrence-id="structure-occ"]').isVisible(),true);
  assert.equal(await page.locator('[data-occurrence-id="structure-occ"] img').count(),0);
  await page.locator('.macro-view[data-occurrence-id="text-occ"] button').first().click();
  let m=(await getSent(page,'macroCompatibilityAction')).at(-1);assert.equal(m.action,'translatePreview');assert.equal(m.occurrenceId,'text-occ');
  await send(page,{type:'macroCompatibilityResult',action:'translatePreview',ok:true,message:'OK',documentUri:doc});
  await send(page,ss(0,[a,l,r,literal],[b('text-block',{...text,translatedText:'示例'}),b('layout-block',layout),b('struct-block',structure)]));
  assert.match(await page.locator('[data-occurrence-id="text-occ"]').textContent(),/示例/);
  await page.locator('[data-macro-target="argtext"]').click();await page.locator('#macro-target-mode').selectOption('chinese');await page.locator('#macro-target-value').fill('修改文字');
  await page.locator('#macro-target-preview').click();m=(await getSent(page,'macroCompatibilityAction')).at(-1);assert.equal(m.action,'editPreview');assert.equal(m.mode,'chinese');assert.equal(m.value,'修改文字');
  await send(page,{type:'macroCompatibilityResult',action:'editPreview',ok:false,message:'Draft retained',documentUri:doc});
  await send(page,ss(0,[a,l,r,literal],[b('text-block',{...text,targets:[{...text.targets[0],draft:{value:'修改文字',mode:'chinese',reason:'failed'}}]}),b('layout-block',layout),b('struct-block',structure)]));
  assert.equal(await page.locator('#macro-target-value').inputValue(),'修改文字');
  assert.equal(await page.locator('#macro-target-apply').count(),0);await page.locator('#macro-target-back').click();
  await page.locator('#macro-rule-disable').click();assert.equal((await getSent(page,'macroCompatibilityAction')).at(-1).action,'disable');
  await send(page,{type:'macroCompatibilityResult',action:'disable',ok:true,message:'OK',documentUri:doc});
  const disabled={...a,rule:{...a.rule,state:'disabled',enabled:false}};
  await send(page,ss(1,[disabled,l,r,literal],[block({id:'text-block',kind:'readonly',source:text.source,chinese:text.source,editable:false,atoms:[],status:'readonly'}),b('layout-block',layout),b('struct-block',structure)]));
  assert.equal(await page.locator('#macro-rule-enable').isVisible(),true);await page.locator('#macro-rule-undo').click();assert.equal((await getSent(page,'macroCompatibilityAction')).at(-1).action,'undo');
  await send(page,{type:'macroCompatibilityResult',action:'undo',ok:true,message:'OK',documentUri:doc});
  await page.locator('[data-candidate-id=literal]').click();assert.equal(await page.locator('#macro-rule-label').inputValue(),'Literal text');assert.equal(await page.locator('#macro-rule-argument').isVisible(),false);
  await page.locator('#macro-rule-prepare').click();await page.locator('#macro-rule-confirm').click();const last=(await getSent(page,'macroCompatibilityAction')).at(-1);assert.deepEqual(last.spec,{category:'text',requiredArgs:0,label:'Literal text'});
  await send(page,{type:'macroCompatibilityResult',action:'confirm',ok:true,message:'OK',documentUri:doc});await page.keyboard.press('Escape');assert.equal(await page.locator('#macro-compatibility-dialog').evaluate(d=>d.open),false);
  assert.equal((await getSent(page,'formulaEdit')).length,0);assert.equal((await getSent(page,'edit')).length,0);
 }finally{await browser.close();}
});
test('browser: macro Chinese editor prefills exact argument translation, keeps mode drafts, and hydrates cache without API actions',{skip:!available?'Playwright + Chromium/Edge required':false,timeout:30000},async()=>{
 const browser=await playwright.chromium.launch({executablePath:edge,headless:true,args:['--no-sandbox']});
 try{
  const page=await browser.newPage();page.setDefaultTimeout(5000);await boot(page);
  const doc='file:///test/main.tex',fp='a'.repeat(64),c={id:'candidate',name:'wordPair',fingerprint:fp,defined:true,ambiguous:false,requiredArgs:2,occurrenceCount:1,rule:{category:'text',requiredArgs:2,textArgs:[1,2],state:'active',enabled:true}};
  const source=String.raw`\wordPair{Repeated}{Repeated}`;
  const p={candidateId:c.id,id:'occurrence-1',name:c.name,fingerprint:fp,kind:'text',text:'Repeated Repeated',source,coversBlock:true,canTranslate:true};
  const t1={id:'target-1',kind:'text',argument:1,value:'Repeated'},t2={id:'target-2',kind:'text',argument:2,value:'Repeated'};
  const ss=(v,targets,translatedText,hash='h1')=>snap(block({id:'macro',kind:'readonly',source,chinese:source,atoms:[],editable:false,status:'readonly',macroPreviews:[{...p,targets,translatedText}]}),v,{documentHash:hash,sessionEpoch:94,macroCompatibility:{documentUri:doc,documentHash:hash,sessionEpoch:94,revision:7,candidates:[c],count:1}});
  const open=async id=>page.locator('[data-macro-target="'+id+'"]').click();const close=()=>page.locator('#close-macro-compatibility').click();
  const mode=page.locator('#macro-target-mode'),value=page.locator('#macro-target-value'),hint=page.locator('.macro-target-value-hint');
  await send(page,ss(1,[{...t1,translatedValue:'当前参数一'}, {...t2,translatedValue:'当前参数二'}],'当前参数一 · 当前参数二'));
  await open('target-2');assert.equal(await mode.inputValue(),'chinese');assert.equal(await value.inputValue(),'当前参数二');
  await mode.selectOption('raw');assert.equal(await value.inputValue(),'Repeated');await value.fill('Edited raw');
  await mode.selectOption('chinese');assert.equal(await value.inputValue(),'当前参数二');await value.fill('第二参数的未提交修改');
  await mode.selectOption('raw');assert.equal(await value.inputValue(),'Edited raw');await mode.selectOption('chinese');assert.equal(await value.inputValue(),'第二参数的未提交修改');
  // A late cache-only update to this exact target may refresh the baseline,
  // never overwrite either authored mode scratch or infer from the joined text.
  await send(page,ss(2,[{...t1,translatedValue:'当前参数一'}, {...t2,translatedValue:'参数二缓存刷新'}],'当前参数一 · 参数二缓存刷新'));
  assert.equal(await value.inputValue(),'第二参数的未提交修改');assert.equal(await page.locator('#macro-target-preview').isEnabled(),true);
  await close();await open('target-1');assert.equal(await value.inputValue(),'当前参数一');await close();
  await send(page,ss(3,[t1,t2],'不得把旧聚合译文拆分'));
  await open('target-1');assert.equal(await value.inputValue(),'');assert.match(await hint.textContent(),/暂无可验证/);
  // No user input: a same-target, verified cache arrival may fill the open
  // Chinese editor, without submitting any message (including translate).
  await send(page,ss(4,[{...t1,translatedValue:'已恢复缓存'},t2],'已恢复缓存 · 其他参数'));
  assert.equal(await value.inputValue(),'已恢复缓存');assert.match(await hint.textContent(),/无额外翻译请求/);
  await send(page,ss(5,[t1,t2],undefined));assert.equal(await value.inputValue(),'');
  assert.equal((await getSent(page,'macroCompatibilityAction')).length,0);
  await close();
  const rawDraft={...t1,translatedValue:'当前参数一',draft:{mode:'raw',value:'Raw draft'},proposal:{id:'prop',before:'Repeated',after:'Raw draft'}};
  await send(page,ss(6,[rawDraft,t2]));await open('target-1');assert.equal(await mode.inputValue(),'raw');assert.equal(await value.inputValue(),'Raw draft');assert.equal(await page.locator('#macro-target-apply').isEnabled(),true);
  await mode.selectOption('chinese');assert.equal(await value.inputValue(),'当前参数一');assert.equal(await page.locator('#macro-target-apply').isEnabled(),false);
  await mode.selectOption('raw');assert.equal(await value.inputValue(),'Raw draft');assert.equal(await page.locator('#macro-target-apply').isEnabled(),true);
  await value.fill('Other raw');assert.equal(await page.locator('#macro-target-apply').isEnabled(),false);await close();
  const zhDraft={...t1,translatedValue:'已验证译文',draft:{mode:'chinese',value:'保留中文草稿',reason:'failed'}};
  await send(page,ss(7,[zhDraft,t2]));await open('target-1');assert.equal(await mode.inputValue(),'chinese');assert.equal(await value.inputValue(),'保留中文草稿');
  await mode.selectOption('raw');assert.equal(await value.inputValue(),'Repeated');await mode.selectOption('chinese');assert.equal(await value.inputValue(),'保留中文草稿');
  // Exact binding changed: old target/draft/cache cannot be migrated into
  // a new occurrence based only on duplicate English text.
  await value.fill('尚未提交');await send(page,ss(8,[{...t1,id:'new-target'},t2],undefined,'h2'));
  assert.equal(await page.locator('#macro-target-preview').isEnabled(),false);await close();await open('new-target');assert.equal(await mode.inputValue(),'chinese');assert.equal(await value.inputValue(),'');
  assert.equal((await getSent(page,'macroCompatibilityAction')).length,0);
 }finally{await browser.close();}
});
test('browser: explicit bidirectional direction, source/target columns, correction vs source revision, stale mirror policy and old replies',{skip:!available?'Playwright + Chromium/Edge required':false,timeout:35000},async()=>{
 const browser=await playwright.chromium.launch({executablePath:edge,headless:true,args:['--no-sandbox']});
 try{
  const page=await browser.newPage();page.setDefaultTimeout(5000);await boot(page);
  const doc='file:///test/main.tex';
  const src=String.raw`这是中文源文 $x=1$。`,a={id:'a1',kind:'math',text:'$x=1$'};
  const initial=block({id:'old-en-id',source:src,chinese:src,atoms:[a],translationReady:false,status:'idle'});
  const ss=(b,v,direction,epoch,extra={})=>snap(b,v,{direction,sessionEpoch:epoch,documentHash:'doc-hash',...extra});
  await send(page,ss(initial,1,'en-to-zh','epoch-1',{directionRequiresChoice:true,directionCacheOnly:true}));
  assert.equal(await page.locator('#translation-direction').inputValue(),'');
  assert.equal(await page.locator('#refresh').isEnabled(),false);
  assert.equal((await getSent(page,'translationDirection')).length,0);
  await page.locator('#translation-direction').selectOption('zh-to-en');
  assert.deepEqual((await getSent(page,'translationDirection')).at(-1),{type:'translationDirection',direction:'zh-to-en',documentUri:doc,documentHash:'doc-hash',sessionEpoch:'epoch-1'});
  await send(page,{type:'translationDirectionResult',ok:true,direction:'zh-to-en',documentUri:doc,sessionEpoch:'epoch-2',message:'Direction selected'});
  const pending=block({id:'new-en-id',source:src,chinese:src,atoms:[a],translationReady:false,status:'idle',direction:'zh-to-en'});
  await send(page,ss(pending,1,'zh-to-en','epoch-2',{directionRequiresChoice:false,directionCacheOnly:true}));
  assert.equal(await page.locator('#translation-direction').inputValue(),'zh-to-en');
  assert.match(await page.locator('#direction-status').textContent(),/精确缓存/);
  assert.match(await page.locator('.zh-text [data-source-fallback=true]').textContent(),/这是中文源文/);
  assert.equal(await page.locator('.zh-text .local-source-note').textContent(),'原文保留');assert.match(await page.locator('.zh-text .local-source-note').getAttribute('title'),/非译文/);
  assert.match(await page.locator('.zh-text').textContent(),/英文译文尚未生成/);
  await page.locator('#reading-layout').selectOption('side');
  assert.deepEqual(await page.locator('.bilingual-row').evaluate(r=>[...r.children].map(c=>c.dataset.language)),['zh','en']);
  assert.match(await page.locator('.source-reading').textContent(),/这是中文源文/);
  await page.getByRole('button',{name:'定位中文源'}).click();
  assert.equal((await getSent(page,'reveal')).at(-1).blockId,pending.id);
  await page.locator('#refresh').click();
  assert.equal((await getSent(page,'refresh')).at(-1).direction,'zh-to-en');
  const ready={...pending,chinese:'This is the English mirror [[LOCK_a1]].',translationReady:true,status:'synced',canInsert:true};
  await send(page,ss(ready,2,'zh-to-en','epoch-2'));
  assert.match(await page.locator('.zh-text').textContent(),/English mirror/);
  await page.getByRole('button',{name:'新增段落',exact:true}).click();assert.match(await page.locator('.insertion-panel .proposal-summary').textContent(),/输入拟新增的英文，生成独立中文段落建议/);await page.getByRole('button',{name:'关闭新增草稿'}).click();
  await page.getByRole('button',{name:'编辑英文'}).click();
  await page.getByRole('button',{name:'查看锁定标记'}).click();
  await page.locator('.raw-editor').fill('Manually corrected English [[LOCK_a1]].');
  await page.locator('#translation-direction').selectOption('en-to-zh');
  assert.equal(await page.locator('#translation-direction').inputValue(),'zh-to-en');
  assert.equal((await getSent(page,'translationDirection')).length,1);
  assert.match(await page.locator('#direction-status').textContent(),/草稿/);
  await page.getByRole('button',{name:'仅保存译文',exact:true}).click();
  const correction=(await getSent(page,'saveTranslationCorrection')).at(-1);
  assert.equal(correction.direction,'zh-to-en');assert.equal(correction.text,'Manually corrected English [[LOCK_a1]].');assert.equal((await getSent(page,'edit')).length,0);
  await send(page,{type:'translationCorrectionResult',ok:true,documentUri:doc,blockId:pending.id,revision:correction.revision,direction:'en-to-zh',sessionEpoch:'epoch-1'});
  assert.equal((await page.evaluate(()=>window.webviewState)).pendingDrafts.length,1);
  await send(page,{type:'translationCorrectionResult',ok:true,documentUri:doc,blockId:pending.id,revision:correction.revision,direction:'zh-to-en',sessionEpoch:'epoch-2',message:'Saved'});
  assert.equal((await page.evaluate(()=>window.webviewState)).pendingDrafts.length,0);
  const corrected={...ready,chinese:correction.text,manualCorrection:true};
  await send(page,ss(corrected,3,'zh-to-en','epoch-2',{sourceEditPolicy:'sync'}));
  assert.match(await page.locator('.translation-badge').textContent(),/人工校正/);
  await page.locator('#source-edit-policy').selectOption('keep');
  const policy=(await getSent(page,'sourceEditPolicy')).at(-1);assert.equal(policy.policy,'keep');assert.equal(policy.direction,'zh-to-en');
  await send(page,{type:'sourceEditPolicyResult',ok:true,policy:'keep',documentUri:doc,direction:'zh-to-en',sessionEpoch:'epoch-2',message:'Kept'});
  const stale={...corrected,source:'更新中文源 $x=1$。',currentHash:'changed',baseHash:'changed',translationReady:false,translationStale:true,retainedMirrorCompatible:true,retainedMirrorText:'Manually corrected English x=1.'};
  await send(page,ss(stale,4,'zh-to-en','epoch-2',{sourceEditPolicy:'keep'}));
  assert.equal(await page.locator('#source-edit-policy').inputValue(),'keep');
  assert.match(await page.locator('.translation-badge.stale').textContent(),/未同步/);
  assert.match(await page.locator('.retained-mirror-display').textContent(),/Manually corrected English/);
  await page.locator('.sync-stale-translation').click();const sync=(await getSent(page,'syncStaleTranslation')).at(-1);assert.equal(sync.direction,'zh-to-en');assert.equal(sync.baseHash,'changed');
  const incompatible={...stale,retainedMirrorCompatible:false,retainedMirrorText:'Historical English [[LOCK_a1]].'};
  await send(page,ss(incompatible,5,'zh-to-en','epoch-2'));
  assert.equal(await page.locator('.retained-mirror-display').count(),0);assert.match(await page.locator('.retained-mirror-text pre').textContent(),/Historical English/);
  await send(page,ss({...ready,chinese:'New English [[LOCK_a1]].'},6,'zh-to-en','epoch-2'));
  await page.getByRole('button',{name:'编辑英文'}).click();await page.getByRole('button',{name:'查看锁定标记'}).click();
  await page.locator('.raw-editor').fill('Change English meaning [[LOCK_a1]].');
  await page.getByRole('button',{name:'同步原稿',exact:true}).click();const edit=(await getSent(page,'edit')).at(-1);assert.equal(edit.direction,'zh-to-en');assert.equal(edit.text,'Change English meaning [[LOCK_a1]].');
  await send(page,ss({...ready,draft:edit.text,status:'review',revision:edit.revision,proposal:{operationId:'zh-change',englishBefore:src,englishAfter:'变更后的中文源 $x=1$。',summary:'Confirm'}},7,'zh-to-en','epoch-2'));
  await page.getByRole('button',{name:'确认写回中文'}).click();assert.equal((await getSent(page,'confirm')).at(-1).direction,'zh-to-en');
  await send(page,ss(initial,99,'en-to-zh','epoch-1',{directionRequiresChoice:false}));
  assert.equal(await page.locator('#translation-direction').inputValue(),'zh-to-en');assert.equal(await page.locator('[data-block-id="old-en-id"]').count(),0);
 }finally{await browser.close();}
});
test('browser: forward local correction and reverse macro correction are explicit, direction-bound and never model requests',{skip:!available?'Playwright + Chromium/Edge required':false,timeout:30000},async()=>{
 const browser=await playwright.chromium.launch({executablePath:edge,headless:true,args:['--no-sandbox']});
 try{
  const page=await browser.newPage();page.setDefaultTimeout(5000);await boot(page);
  const doc='file:///test/main.tex',fp='b'.repeat(64);
  const b=block({id:'forward',source:'English source.',chinese:'中文译文。',atoms:[],translationReady:true,direction:'en-to-zh'});
  await send(page,snap(b,1,{direction:'en-to-zh',sessionEpoch:1,documentHash:'hash1',directionRequiresChoice:true}));
  await page.locator('#translation-direction').selectOption('en-to-zh');
  assert.equal((await getSent(page,'translationDirection')).at(-1).direction,'en-to-zh');
  await send(page,{type:'translationDirectionResult',ok:true,direction:'en-to-zh',documentUri:doc,sessionEpoch:2});
  await send(page,snap(b,1,{direction:'en-to-zh',sessionEpoch:2,documentHash:'hash1'}));
  await page.getByRole('button',{name:'编辑中文'}).click();await page.locator('.rich-editor').fill('中文校正。');
  await page.getByRole('button',{name:'仅保存译文',exact:true}).click();const local=(await getSent(page,'saveTranslationCorrection')).at(-1);
  assert.equal(local.direction,'en-to-zh');assert.equal(local.text,'中文校正。');assert.equal((await getSent(page,'edit')).length,0);
  await send(page,{type:'translationCorrectionResult',ok:true,documentUri:doc,blockId:b.id,revision:local.revision,direction:'en-to-zh',sessionEpoch:2});
  await send(page,snap({...b,chinese:local.text,manualCorrection:true},2,{direction:'en-to-zh',sessionEpoch:2,documentHash:'hash1',retainedTranslationCorrections:[{id:'retained',direction:'en-to-zh',source:'old source',text:'旧校正译文',reason:'not unique'}]}));
  await page.locator('.retained-translation-corrections summary').first().click();assert.match(await page.locator('.retained-translation-corrections').textContent(),/旧校正译文/);
  await page.locator('#translation-direction').selectOption('zh-to-en');
  await send(page,{type:'translationDirectionResult',ok:true,direction:'zh-to-en',documentUri:doc,sessionEpoch:3});
  const c={id:'cand',name:'word',fingerprint:fp,defined:true,ambiguous:false,requiredArgs:1,occurrenceCount:1,rule:{category:'text',requiredArgs:1,textArgs:[1],state:'active',enabled:true}};
  const target={id:'target',kind:'text',argument:1,value:'中文参数',translatedValue:'English argument',translationOrigin:'model'};
  const occurrence={id:'occ',name:c.name,candidateId:c.id,fingerprint:fp,kind:'text',text:'中文参数',source:String.raw`\word{中文参数}`,translatedText:'English argument',coversBlock:true,canTranslate:true};
  const revSnap=(v,t,correctionRevision=8)=>snap(block({id:'new',source:occurrence.source,chinese:occurrence.source,atoms:[],kind:'readonly',editable:false,status:'readonly',macroPreviews:[{...occurrence,targets:[t],translatedText:t.translatedValue}]}),v,{direction:'zh-to-en',sessionEpoch:3,documentHash:'hash2',macroCompatibility:{documentUri:doc,documentHash:'hash2',sessionEpoch:3,direction:'zh-to-en',revision:1,correctionRevision,candidates:[c],count:1}});
  await send(page,revSnap(1,target));await page.locator('[data-macro-target="target"]').click();assert.equal(await page.locator('#macro-target-mode').inputValue(),'chinese');assert.match(await page.locator('#macro-target-mode option[value=chinese]').textContent(),/英文修订/);assert.equal(await page.locator('#macro-target-value').inputValue(),'English argument');
  await page.locator('#macro-target-value').fill('Human corrected argument');
  await page.locator('#macro-target-correction').click();
  const m=(await getSent(page,'macroCompatibilityAction')).at(-1);assert.equal(m.action,'saveTranslationCorrection');assert.equal(m.direction,'zh-to-en');assert.equal(m.correctionRevision,8);assert.equal(m.value,'Human corrected argument');
  assert.equal((await getSent(page,'macroCompatibilityAction')).filter(m=>['editPreview','translatePreview','applyEdit'].includes(m.action)).length,0);
  await send(page,{type:'macroCompatibilityResult',action:'saveTranslationCorrection',ok:true,documentUri:doc,direction:'zh-to-en',candidateId:c.id,occurrenceId:'occ'});
  await send(page,revSnap(2,{...target,translatedValue:'Human corrected argument',translationOrigin:'author'},9));
  assert.equal(await page.locator('#macro-target-value').inputValue(),'Human corrected argument');assert.match(await page.locator('.macro-target-value-hint').textContent(),/人工校正/);
  await page.locator('#macro-target-value').fill('New human correction');await page.locator('#macro-target-correction').click();
  assert.equal((await getSent(page,'macroCompatibilityAction')).at(-1).correctionRevision,9);
 }finally{await browser.close();}
});
test('browser: an exact recovered host prose draft may be saved locally without retyping, stale/unverified drafts cannot',{skip:!available?'Playwright + Chromium/Edge required':false,timeout:20000},async()=>{
 const browser=await playwright.chromium.launch({executablePath:edge,headless:true,args:['--no-sandbox']});
 try{
  const page=await browser.newPage();page.setDefaultTimeout(4000);await boot(page);
  const doc='file:///test/main.tex',hash='a'.repeat(64),base='b'.repeat(64);
  const b=block({id:'restored',kind:'paragraph',direction:'zh-to-en',source:'中文源文。',chinese:'Original mirror.',draft:'Recovered draft.',draftKind:'revise',draftBaseDocumentHash:hash,currentHash:base,baseHash:base,revision:31,draftAtomEdits:[],translationReady:true,atoms:[],status:'draft'});
  const ss=(b,v)=>snap(b,v,{direction:'zh-to-en',sessionEpoch:'restore-epoch',documentHash:hash});
  await send(page,ss(b,1));
  assert.equal((await page.evaluate(()=>window.webviewState.pendingDrafts||[])).length,0);
  await page.getByRole('button',{name:'编辑英文'}).click();assert.equal(await page.locator('.rich-editor').textContent(),'Recovered draft.');
  await page.getByRole('button',{name:'仅保存译文',exact:true}).click();
  assert.deepEqual((await getSent(page,'saveTranslationCorrection')).at(-1),{type:'saveTranslationCorrection',documentUri:doc,blockId:b.id,direction:'zh-to-en',baseHash:base,baseDocumentHash:hash,text:b.draft,revision:31,atomEdits:[],sessionEpoch:'restore-epoch'});
  assert.equal((await getSent(page,'edit')).length,0);assert.equal((await getSent(page,'draft')).length,0);
  await send(page,{type:'translationCorrectionResult',ok:true,documentUri:doc,blockId:b.id,revision:31,direction:'zh-to-en',sessionEpoch:'restore-epoch'});
  assert.equal((await page.evaluate(()=>window.webviewState.pendingDrafts)).length,0);
  const stale={...b,id:'stale-host',revision:32,draftBaseDocumentHash:'c'.repeat(64)};
  await send(page,ss(stale,2));await page.getByRole('button',{name:'编辑英文'}).click();await page.getByRole('button',{name:'仅保存译文',exact:true}).click();
  assert.equal((await getSent(page,'saveTranslationCorrection')).length,1);
  const wrong={...b,id:'wrong-direction-host',direction:'en-to-zh',revision:33};
  await send(page,ss(wrong,3));await page.getByRole('button',{name:'编辑中文'}).click();await page.getByRole('button',{name:'仅保存译文',exact:true}).click();
  assert.equal((await getSent(page,'saveTranslationCorrection')).length,1);
 }finally{await browser.close();}
});
test('browser: unsent macro scratch is isolated by exact occurrence, target and draft binding across modal navigation and reload',{skip:!available?'Playwright + Chromium/Edge required':false,timeout:30000},async()=>{
 const browser=await playwright.chromium.launch({executablePath:edge,headless:true,args:['--no-sandbox']});
 try{
  let page=await browser.newPage();page.setDefaultTimeout(5000);await boot(page);
  const doc='file:///test/main.tex',fp='c'.repeat(64),candidate={id:'cand',name:'word',fingerprint:fp,defined:true,ambiguous:false,requiredArgs:1,occurrenceCount:2,rule:{category:'text',state:'active',enabled:true,requiredArgs:1,textArgs:[1]}};
  const t1={id:'uncached-target',kind:'text',argument:1,value:'untranslated phrase'},t2={id:'cached-target',kind:'text',argument:1,value:'gentle phrase',translatedValue:'温和短语'};
  const mk=(id,target)=>{const source=String.raw`\word{`+target.value+'}';return block({id,source,chinese:source,kind:'readonly',editable:false,atoms:[],status:'readonly',macroPreviews:[{id:'occ-'+id,candidateId:candidate.id,name:candidate.name,fingerprint:fp,kind:'text',text:target.value,source,coversBlock:true,canTranslate:true,translatedText:target.translatedValue,targets:[target]}]});};
  const ss=(v,a=t1,b=t2,hash='hash')=>snap(mk('one',a),v,{blocks:[mk('one',a),mk('two',b)],direction:'en-to-zh',sessionEpoch:7,documentHash:hash,macroCompatibility:{documentUri:doc,direction:'en-to-zh',documentHash:hash,sessionEpoch:7,revision:4,correctionRevision:2,candidates:[candidate],count:1}});
  const open=async id=>page.locator('[data-macro-target="'+id+'"]').click(),close=()=>page.locator('#close-macro-compatibility').click();
  const val=()=>page.locator('#macro-target-value'),mode=()=>page.locator('#macro-target-mode');
  await send(page,ss(1));await open(t1.id);assert.equal(await val().inputValue(),'');await val().fill('unsent Chinese');
  await mode().selectOption('raw');await val().fill('unsent Raw');await mode().selectOption('chinese');await close();
  // Exact bug observed in installed VS Code: clicking another occurrence must
  // actually open it, not silently keep the previous target's editor.
  await open(t2.id);assert.equal(await val().inputValue(),'温和短语');assert.match(await page.locator('#macro-candidate-detail .macro-excerpt').first().textContent(),/gentle phrase/);
  await page.locator('#macro-retained-drafts details').first().locator('summary').click();
  assert.deepEqual(await page.locator('#macro-retained-drafts textarea').evaluateAll(ts=>ts.map(t=>t.value)),['unsent Raw','unsent Chinese']);await close();
  await open(t1.id);assert.equal(await val().inputValue(),'unsent Chinese');await mode().selectOption('raw');assert.equal(await val().inputValue(),'unsent Raw');await close();
  const persisted=await page.evaluate(()=>window.webviewState);assert.equal(persisted.macroLocalScratch.length,1);
  assert.equal((await getSent(page,'macroCompatibilityAction')).length,0);
  await page.close();page=await browser.newPage();page.setDefaultTimeout(5000);await boot(page,persisted);await send(page,ss(1));
  await open(t2.id);assert.equal(await val().inputValue(),'温和短语');await close();
  await open(t1.id);assert.equal(await val().inputValue(),'unsent Raw');await mode().selectOption('chinese');assert.equal(await val().inputValue(),'unsent Chinese');await close();
  // A newly recovered host-bound draft takes priority; the older local scratch
  // stays copy-only, never migrates into a different draft binding.
  await send(page,ss(2,{...t1,draft:{mode:'chinese',value:'当前已保存草稿'}}));await open(t1.id);assert.equal(await val().inputValue(),'当前已保存草稿');await close();
  await send(page,ss(3,t1,t2,'changed-hash'));await open(t1.id);assert.equal(await val().inputValue(),'');
  assert.match(await page.locator('#macro-retained-drafts').textContent(),/按原位置隔离/);
  assert.equal((await getSent(page,'macroCompatibilityAction')).length,0);
 }finally{await browser.close();}
});
test('browser: explicit discard acknowledgement closes only the matching editor and releases direction guard',{skip:!available?'Playwright + Chromium/Edge required':false,timeout:20000},async()=>{
 const browser=await playwright.chromium.launch({executablePath:edge,headless:true,args:['--no-sandbox']});
 try{
  const page=await browser.newPage();page.setDefaultTimeout(5000);await boot(page);
  const doc='file:///test/main.tex',b=block({id:'edit-id',source:'English source.',chinese:'中文译文。',atoms:[],translationReady:true,direction:'en-to-zh'});
  const ss=v=>snap(b,v,{direction:'en-to-zh',sessionEpoch:44,documentHash:'hash'});
  await send(page,ss(1));await page.getByRole('button',{name:'编辑中文'}).click();await page.locator('.rich-editor').fill('第一份草稿');
  await page.getByRole('button',{name:'放弃草稿',exact:true}).first().click();
  await page.locator('.rich-editor').fill('放弃请求后的新输入');
  await send(page,{type:'ack',status:'discarded',documentUri:doc,blockId:b.id,direction:'en-to-zh',sessionEpoch:44});
  assert.equal(await page.locator('.rich-editor').isVisible(),true);assert.equal(await page.locator('.rich-editor').textContent(),'放弃请求后的新输入');
  await page.getByRole('button',{name:'放弃草稿',exact:true}).first().click();
  await send(page,{type:'ack',status:'discarded',documentUri:doc,blockId:b.id,direction:'en-to-zh',sessionEpoch:44});
  await send(page,ss(2));assert.equal(await page.locator('.rich-editor').isVisible(),false);
  await page.locator('#translation-direction').selectOption('zh-to-en');assert.equal((await getSent(page,'translationDirection')).at(-1).direction,'zh-to-en');
 }finally{await browser.close();}
});
test('browser: safe automatic inline macros display in place without configuration; mixed math and exact translated gaps survive explicit safe adoption',{skip:!available?'Playwright + Chromium/Edge required':false,timeout:45000},async()=>{
 const http=require('node:http');let origin='';const outside=[];
 const server=http.createServer((req,res)=>{
  if(req.url==='/'){res.setHeader('Content-Type','text/html;charset=utf-8');return res.end(html(origin));}
  const rel=decodeURIComponent(req.url.split('?')[0]).replace(/^\//,'');const dest=path.resolve(root,rel);
  if(!rel.startsWith('media/')||!dest.startsWith(root+path.sep)||!fs.existsSync(dest)||!fs.statSync(dest).isFile()){res.statusCode=404;return res.end();}
  res.setHeader('Content-Type',dest.endsWith('.js')?'text/javascript':dest.endsWith('.css')?'text/css':'application/octet-stream');fs.createReadStream(dest).pipe(res);
 });
 await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));origin='http://127.0.0.1:'+server.address().port;
 const browser=await playwright.chromium.launch({executablePath:edge,headless:true,args:['--no-sandbox']});
 try{
  const page=await browser.newPage({viewport:{width:1000,height:900}});page.setDefaultTimeout(5000);
  await page.addInitScript(()=>{window.sent=[];window.webviewState={};window.acquireVsCodeApi=()=>({postMessage:m=>window.sent.push(m),getState:()=>window.webviewState,setState:s=>window.webviewState=s});});
  await page.route('**/*',r=>{if(r.request().url().startsWith(origin))return r.continue();outside.push(r.request().url());return r.abort();});await page.goto(origin);
  const t=String.raw,doc='file:///test/main.tex',fp='d'.repeat(64);
  const cand=(id,name,n,extra={})=>({id,name,fingerprint:fp,defined:true,ambiguous:false,requiredArgs:n,occurrenceCount:1,...extra});
  const system=cand('system','systemname',0,{suggestedCategory:'text',suggestedLabel:'Example system'}),term=cand('term','termx',1,{suggestedCategory:'text-format',suggestedTextArgs:[1]}),mixed=cand('mixed','mixed',2),opaque=cand('opaque','opaque',1,{ambiguous:true});
  const candidates=[system,term,mixed,opaque],specs=[{category:'text',requiredArgs:0,label:'Example system'},{category:'text-format',requiredArgs:1,textArgs:[1]},{category:'structure',requiredArgs:2,label:'Mixed'}];
  const recommendation=(c,i)=>({candidateId:c.id,name:c.name,fingerprint:c.fingerprint,spec:specs[i],preview:'Verified',previewKind:'text'});
  const recs=[system,term,mixed].map(recommendation);
  const raw1=t`\systemname{}`,raw2=t`\termx{semantic recovery}`,raw3=t`\mixed{bounded error}{\epsilon<0.1}`,raw4=t`\opaque{human-readable evidence}`;
  const rawMath=t`$\norm{y}$`,source='Use '+raw1+' for '+raw2+' and '+raw3+', then '+raw4+'. Ordinary '+rawMath+'.';
  const seg=(kind,text,extra={})=>({kind,text,...extra});
  const occ=(c,id,raw,segments,other={})=>({id,candidateId:c.id,name:c.name,fingerprint:c.fingerprint,mode:'automatic',source:raw,sourceStart:source.indexOf(raw),sourceEnd:source.indexOf(raw)+raw.length,sourceSegments:segments,...other});
  const projections=[occ(system,'s1',raw1,[seg('text','Example system')]),occ(term,'t1',raw2,[seg('text','semantic recovery',{format:'italic',argumentIndex:1})]),occ(mixed,'m1',raw3,[seg('text','bounded error'),seg('literal',' ('),seg('math',t`\epsilon<0.1`),seg('literal',')')]),occ(opaque,'o1',raw4,[seg('unsupported',raw4)],{mode:'unsupported'})];
  const base=block({id:'source-block',source,chinese:source,kind:'readonly',editable:false,atoms:[],translationReady:false,status:'readonly',presentation:{role:'localPreview',text:source},inlineMacroProjections:projections,sourceMathProjections:[{sourceStart:source.indexOf(rawMath),sourceEnd:source.indexOf(rawMath)+rawMath.length,source:rawMath,displayText:t`$\left\lVert y\right\rVert$`}]});
  const state=(v,blocks,cs=candidates,recommendations=recs,extra={})=>snap(blocks[0],v,{blocks,direction:'en-to-zh',sessionEpoch:4,documentHash:'hash',macroCompatibility:{documentUri:doc,direction:'en-to-zh',sessionEpoch:4,documentHash:'hash',revision:v-1,candidates:cs,count:cs.length,recommendations,recommendedCount:recommendations.length,...extra}});
  await send(page,state(1,[base],candidates,recs,{previewOnly:true}));
  await page.waitForFunction(()=>document.querySelector('[data-occurrence-id=m1] .math[data-math-rendered=true] svg'));
  const preview=page.locator('.zh-text');
  assert.match(await preview.textContent(),/Use Example system for semantic recovery and bounded error/);
  assert.match(await preview.textContent(),/human-readable evidence/);assert.doesNotMatch(await preview.textContent(),/\\systemname|\\termx|\\mixed/);
  assert.equal(await page.locator('.inline-macro[data-macro-mode=automatic]').count(),3);assert.equal(await page.locator('.inline-macro[data-macro-mode=unsupported]').count(),1);await page.locator('[data-occurrence-id=o1] .macro-raw-toggle').click();assert.equal(await page.locator('[data-occurrence-id=o1] .macro-inline-raw-full').textContent(),raw4);await page.waitForFunction(()=>Array.from(document.querySelectorAll('.macro-source-projection .math[data-math-rendered=true]')).filter(e=>e.querySelector('svg')).length===2);assert.equal(await page.locator('.macro-view').count(),0);
  assert.equal(await page.locator('[data-macro-target]').count(),0);assert.equal((await getSent(page,'macroCompatibilityAction')).length,0);
  await page.locator('#open-macro-compatibility').click();assert.equal(await page.locator('#macro-confirm-safe-batch').isEnabled(),false);
  await send(page,state(2,[base]));
  assert.equal(await page.locator('#macro-advanced-rule').evaluate(d=>d.open),false);
  await page.locator('#macro-confirm-recommended').click();let request=(await getSent(page,'macroCompatibilityAction')).at(-1);
  assert.equal(request.action,'confirmRecommended');assert.equal(request.candidateId,'system');assert.equal(request.fingerprint,fp);assert.equal(request.spec,undefined);
  await send(page,{type:'macroCompatibilityResult',action:'confirmRecommended',ok:true,documentUri:doc,direction:'en-to-zh',candidateId:'system'});
  const systemActive={...system,rule:{state:'active',enabled:true,...specs[0]}};
  await send(page,state(3,[{...base,inlineMacroProjections:projections.map(p=>p.id==='s1'?{...p,mode:'confirmed'}:p)}],[systemActive,term,mixed,opaque],recs.slice(1)));
  await page.locator('#macro-confirm-safe-batch').click();request=(await getSent(page,'macroCompatibilityAction')).at(-1);assert.equal(request.action,'confirmSafeBatch');assert.deepEqual(request.candidateIds,['term','mixed']);
  await send(page,{type:'macroCompatibilityResult',action:'confirmSafeBatch',ok:true,documentUri:doc,direction:'en-to-zh'});
  const active=[systemActive,{...term,rule:{state:'active',enabled:true,...specs[1]}},{...mixed,rule:{state:'active',enabled:true,...specs[2]}},opaque];
  const atoms=[{id:'a1',kind:'symbol',text:raw1},{id:'a2',kind:'structure',text:t`\termx{`},{id:'a3',kind:'structure',text:'}'},{id:'a4',kind:'structure',text:t`\mixed{`},{id:'a5',kind:'structure',text:'}{'},{id:'a6',kind:'math',text:t`\epsilon<0.1`},{id:'a7',kind:'structure',text:'}'},{id:'a8',kind:'structure',text:t`\opaque{`},{id:'a9',kind:'structure',text:'}'}];
  const targetProjections=[{...projections[0],mode:'confirmed',atomIds:['a1'],targetSegments:[seg('text','Example system')]},{...projections[1],mode:'confirmed',lockIds:['a2','a3'],mirrorParts:[{kind:'gap',beforeAtomId:'a2',afterAtomId:'a3',format:'italic'}]},{...projections[2],mode:'confirmed',lockIds:['a4','a5','a6','a7'],mirrorParts:[{kind:'gap',beforeAtomId:'a4',afterAtomId:'a5'},seg('literal',' ('),seg('math',t`\epsilon<0.1`),seg('literal',')')]},projections[3]];
  const previews=[{...projections[1],kind:'text',text:'semantic recovery',canTranslate:true,targets:[{id:'target-term-1',kind:'text',argument:1,value:'semantic recovery',translatedValue:'语义恢复'}]},{...projections[2],kind:'mixed',text:'bounded error',canTranslate:true,targets:[{id:'target-math-2',kind:'math',argument:2,value:t`\epsilon<0.1`}]}];
  const target=block({id:'target-block',source,chinese:'使用 [[LOCK_a1]] 进行 [[LOCK_a2]]语义恢复[[LOCK_a3]] 和 [[LOCK_a4]]有界误差[[LOCK_a5]][[LOCK_a6]][[LOCK_a7]]，随后 [[LOCK_a8]]证据[[LOCK_a9]]。',editable:true,translationReady:true,atoms,status:'synced',inlineMacroProjections:targetProjections,macroPreviews:previews});
  await send(page,state(4,[target],active,[]));await page.locator('#close-macro-compatibility').click();
  await page.waitForFunction(()=>document.querySelector('[data-occurrence-id=m1] .math[data-math-rendered=true] svg'));
  assert.match(await preview.textContent(),/使用 Example system 进行 语义恢复/);assert.match(await preview.textContent(),/有界误差/);
  assert.equal(await page.locator('.macro-view[data-occurrence-id=t1]').count(),0);assert.equal(await page.locator('.macro-view[data-occurrence-id=m1]').count(),0);
  assert.equal(await page.locator('.inline-macro[data-occurrence-id=t1] .macro-inline-text[data-format=italic]').textContent(),'语义恢复');
  await page.locator('.inline-macro[data-occurrence-id=t1]').hover();await page.locator('[data-macro-target=target-term-1]').click();
  assert.equal(await page.locator('#macro-target-value').inputValue(),'语义恢复');await page.locator('#close-macro-compatibility').click();
  await page.locator('#open-macro-compatibility').click();await page.locator('[data-candidate-id=term]').click();await page.locator('#macro-rule-disable').click();
  assert.equal((await getSent(page,'macroCompatibilityAction')).at(-1).action,'disable');await send(page,{type:'macroCompatibilityResult',action:'disable',ok:true,documentUri:doc,direction:'en-to-zh',candidateId:'term'});
  const disabled={...active[1],rule:{...active[1].rule,enabled:false,state:'disabled'}};
  await send(page,state(5,[{...target,inlineMacroProjections:targetProjections.map(p=>p.id==='t1'?{...p,mode:'automatic'}:p),macroPreviews:previews.filter(p=>p.id!=='t1')}],[active[0],disabled,active[2],opaque],[]));
  await page.locator('#close-macro-compatibility').click();assert.equal(await page.locator('[data-macro-target=target-term-1]').count(),0);
  assert.equal((await getSent(page,'macroCompatibilityAction')).filter(m=>['translatePreview','editPreview','applyEdit'].includes(m.action)).length,0);
  assert.deepEqual(outside,[]);assert.equal(await page.locator('#blocks [data-mml-node=merror],[data-mjx-error]').count(),0);
 }finally{await browser.close();await new Promise(resolve=>server.close(resolve));}
});

test('browser: known structural blocks cannot become reading prose through stale inline macro projections',{skip:!available?'Playwright + Chromium/Edge required':false,timeout:30000},async()=>{
 const browser=await playwright.chromium.launch({executablePath:edge,headless:true,args:['--no-sandbox']});
 try{
  const page=await browser.newPage({viewport:{width:1000,height:900}});await boot(page);await page.addStyleTag({path:path.join(root,'media/studio.css')});
  const t=String.raw;
  const projected=(id,raw,other={})=>block({id,source:raw,chinese:raw,editable:false,atoms:[],kind:'readonly',status:'readonly',translationReady:false,inlineMacroProjections:[{id:id+'-occ',candidateId:'candidate',name:'sample',fingerprint:'proof',source:raw,sourceStart:0,sourceEnd:raw.length,sourceSegments:[{kind:'text',text:'STALE PROJECTION'}],mode:'automatic'}],macroPreviews:[{id:id+'-occ',candidateId:'candidate',name:'sample',fingerprint:'proof',source:raw,kind:'text',text:'STALE PROJECTION',coversBlock:true}],...other});
  const hidden=[
   projected('preamble',t`\documentclass{article}\usepackage{amsmath}`,{presentation:{role:'structure',hidden:true}}),
   projected('preamble-legacy',t`\hypersetup{colorlinks=true}`),
   projected('command',t`\setlength{\tabcolsep}{3pt}`,{kind:'paragraph',presentation:{role:'structure',hidden:true}}),
   projected('metadata',t`\email{example@invalid.test}`,{presentation:{role:'author',hidden:true}}),
   projected('blank',t`\title{}`,{presentation:{role:'title',hidden:true}}),
  ];
  const visible=[
   projected('body',t`\readablemacro{Sample}`,{kind:'readonly',presentation:{role:'localPreview'}}),
   block({id:'author',kind:'author',source:t`\author{Sample Author}`,chinese:'Sample Author',editable:false,atoms:[],status:'readonly',presentation:{role:'author',text:'Sample Author'}}),
   block({id:'title',kind:'title',source:'Sample title',chinese:'Sample title',atoms:[],status:'synced',presentation:{role:'title'}}),
   projected('conflict',t`\setlength{\x}{2pt}`,{kind:'structure',presentation:{role:'structure',hidden:true},status:'conflict',reason:'Retained draft conflict',draft:'Retained draft'}),
  ];
  await send(page,snap(hidden[0],1,{blocks:[...hidden,...visible]}));
  const loc=id=>page.locator('[data-block-id="'+id+'"]');
  for(const layout of ['zh','side','stack']){
   await page.locator('#reading-layout').selectOption(layout);
   for(const b of hidden){assert.equal(await loc(b.id).isVisible(),false,b.id);assert.equal(await loc(b.id).evaluate(e=>e.getBoundingClientRect().height),0,b.id);assert.equal(await loc(b.id).locator('.inline-macro,.macro-view,.macro-source-fallback').count(),0,b.id);}
   for(const b of visible)assert.equal(await loc(b.id).isVisible(),true,b.id);
   assert.equal(await loc('body').locator('.inline-macro').count()>=1,true);
   assert.match(await loc('conflict').locator('.block-reason').textContent(),/Retained draft conflict/);
  }
  await page.locator('#show-diagnostics').check();
  for(const b of hidden.filter(b=>b.id!=='blank')){assert.equal(await loc(b.id).isVisible(),true,b.id);assert.match(await loc(b.id).locator('.zh-text').textContent(),/\\/);assert.equal(await loc(b.id).locator('.fallback-label,.inline-macro,.macro-view').count(),0);}
  await page.locator('#show-diagnostics').uncheck();await page.locator('#show-source').check();
  for(const b of hidden.filter(b=>b.id!=='blank'))assert.equal(await loc(b.id).locator('.source-text').isVisible(),true,b.id);
  await page.locator('#show-source').uncheck();for(const b of hidden)assert.equal(await loc(b.id).isVisible(),false,b.id);
  assert.equal((await getSent(page,'macroCompatibilityAction')).length,0);
 }finally{await browser.close();}
});

test('browser: protected visual macro argument is raw-local only and legacy translation draft stays copyable',{skip:!available?'Playwright + Chromium/Edge required':false,timeout:30000},async()=>{
 const browser=await playwright.chromium.launch({executablePath:edge,headless:true,args:['--no-sandbox']});
 try{
  const page=await browser.newPage();await boot(page);
  const doc='file:///test/main.tex',fp='a'.repeat(64),c={id:'candidate',name:'captionTerm',fingerprint:fp,defined:true,ambiguous:false,requiredArgs:1,occurrenceCount:1,rule:{category:'text',requiredArgs:1,textArgs:[1],state:'active',enabled:true}};
  const source=String.raw`\captionTerm{Example}`,p={id:'occurrence',candidateId:c.id,fingerprint:fp,name:c.name,source,kind:'text',text:'Example',coversBlock:true,canTranslate:false};
  const t={id:'target',kind:'text',argument:1,value:'Example',localOnly:true,draft:{mode:'chinese',value:'Retained old translation'},proposal:{id:'old',before:'Example',after:'Other'}};
  const state=(v,target)=>snap(block({id:'macro',kind:'readonly',source,chinese:source,atoms:[],editable:false,status:'readonly',macroPreviews:[{...p,targets:[target]}]}),v,{direction:'en-to-zh',sessionEpoch:94,documentHash:'h',macroCompatibility:{documentUri:doc,direction:'en-to-zh',documentHash:'h',sessionEpoch:94,revision:7,candidates:[c],count:1}});
  await send(page,state(1,t));await page.locator('[data-macro-target=target]').click();
  const mode=page.locator('#macro-target-mode'),value=page.locator('#macro-target-value');
  assert.deepEqual(await mode.locator('option').evaluateAll(opts=>opts.map(o=>o.value)),['raw']);
  assert.equal(await value.inputValue(),'Example');assert.equal(await page.locator('#macro-target-apply,#macro-target-correction,#macro-target-discard-correction').count(),0);
  assert.equal(await page.locator('textarea[aria-label="保留的旧译文草稿"]').inputValue(),'Retained old translation');
  await value.fill('New local value');await page.locator('#macro-target-preview').click();
  assert.deepEqual((await getSent(page,'macroCompatibilityAction')).map(m=>[m.action,m.mode,m.value]),[['editPreview','raw','New local value']]);
 }finally{await browser.close();}
});

test('browser: smart compatibility is explicit opt-in with context-bound consent and local literal verb display',{skip:!available?'Playwright + Chromium/Edge required':false,timeout:30000},async()=>{
 const browser=await playwright.chromium.launch({executablePath:edge,headless:true,args:['--no-sandbox']});
 try{
  const page=await browser.newPage();await boot(page);
  const raw=String.raw`\verb|\ve|`,raw2=String.raw`\verb*+\dot+`;
  const b=block({source:'Literal '+raw+' then '+raw2,chinese:'Literal [[LOCK_a1]] then [[LOCK_a2]]',atoms:[{id:'a1',kind:'structure',text:raw},{id:'a2',kind:'structure',text:raw2}],translationReady:true});
  const state=(v,smart)=>snap(b,v,{documentHash:'h',sessionEpoch:3,direction:'en-to-zh',smartCompatibility:{available:true,enabled:false,phase:'off',pending:0,accepted:0,unknown:2,service:'Mock',consentToken:'token',...smart}});
  await send(page,state(1,{}));assert.deepEqual(await page.locator('.literal-verb').allTextContents(),[String.raw`\ve`,String.raw`\dot`]);
  assert.equal((await getSent(page,'smartCompatibilityAction')).length,0);await page.locator('#smart-compatibility-toggle').click();
  assert.equal((await getSent(page,'smartCompatibilityAction')).length,0);await page.locator('#smart-enable').click();
  assert.deepEqual((await getSent(page,'smartCompatibilityAction')).at(-1),{type:'smartCompatibilityAction',action:'enable',documentUri:'file:///test/main.tex',documentHash:'h',sessionEpoch:3,consentToken:'token',confirmed:true});
  await send(page,state(2,{enabled:true,phase:'running',pending:2}));await page.locator('#smart-pause').click();
  assert.equal((await getSent(page,'smartCompatibilityAction')).at(-1).action,'pause');
  await send(page,state(3,{enabled:true,phase:'paused',pending:1,accepted:1}));await page.locator('#smart-resume').click();
  assert.equal((await getSent(page,'smartCompatibilityAction')).at(-1).action,'resume');
  await send(page,state(4,{enabled:true,phase:'idle',accepted:1}));await page.locator('#smart-undo').click();
  assert.equal((await getSent(page,'smartCompatibilityAction')).at(-1).action,'undo');
  await send(page,state(5,{consentToken:'new',available:false}));assert.equal(await page.locator('#smart-compatibility-dialog').isVisible(),false);
  await page.locator('#smart-compatibility-toggle').click();assert.equal(await page.locator('#smart-enable').isEnabled(),false);
 }finally{await browser.close();}
});

test('browser: native typography, inert links, declarative figure and table styles remain local in all layouts and directions',{skip:!available?'Playwright + Chromium/Edge required':false,timeout:45000},async()=>{
 const http=require('node:http');let origin='';const outside=[];
 const server=http.createServer((req,res)=>{
  if(req.url==='/'){res.setHeader('Content-Type','text/html;charset=utf-8');return res.end(html(origin));}
  const rel=decodeURIComponent(req.url.split('?')[0]).replace(/^\//,'');const dest=path.resolve(root,rel);
  if(!rel.startsWith('media/')||!dest.startsWith(root+path.sep)||!fs.existsSync(dest)||!fs.statSync(dest).isFile()){res.statusCode=404;return res.end();}
  res.setHeader('Content-Type',dest.endsWith('.js')?'text/javascript':dest.endsWith('.css')?'text/css':'application/octet-stream');fs.createReadStream(dest).pipe(res);
 });
 await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));origin='http://127.0.0.1:'+server.address().port;
 const browser=await playwright.chromium.launch({executablePath:edge,headless:true,args:['--no-sandbox']});
 try{
  const page=await browser.newPage({viewport:{width:1000,height:900}});page.setDefaultTimeout(5000);
  await page.addInitScript(()=>{window.sent=[];window.webviewState={};window.acquireVsCodeApi=()=>({postMessage:m=>window.sent.push(m),getState:()=>window.webviewState,setState:s=>window.webviewState=s});});
  await page.route('**/*',r=>{if(r.request().url().startsWith(origin))return r.continue();outside.push(r.request().url());return r.abort();});await page.goto(origin);
  const t=String.raw;
  const atoms=[{id:'a1',kind:'structure',text:t`\LaTeX{}`},{id:'a2',kind:'structure',text:t`\url{https://example.invalid/demo}`},{id:'a3',kind:'structure',text:t`\href{javascript:alert(1)}{Friendly link}`}];
  const paragraph=block({id:'native',source:'Use '+atoms.map(a=>a.text).join(' ')+' for samples.',chinese:'Use [[LOCK_a1]] [[LOCK_a2]] [[LOCK_a3]].',atoms,translationReady:true});
  const figure=block({id:'fig',kind:'figure',source:'figure',editable:false,atoms:[],status:'readonly',figures:[],figureEmbedded:[{kind:'box',text:t`A boxed value $\cancelto{0}{x}$`},{kind:'diagram',nodes:[{id:'one',label:'Input'},{id:'two',label:'Output'}],edges:[{from:'one',to:'two'},{from:'javascript:bad',to:'two'}]}]});
  const titleSource=t`\title{Paper \customName{}}`,titleMacro=t`\customName{}`;
  const projectedTitle=block({id:'projected-title',kind:'title',source:titleSource,chinese:'',atoms:[],editable:true,status:'idle',translationReady:false,presentation:{role:'title'},inlineMacroProjections:[{id:'title-occ',candidateId:'custom',name:'customName',fingerprint:'fp',source:titleMacro,sourceStart:titleSource.indexOf(titleMacro),sourceEnd:titleSource.indexOf(titleMacro)+titleMacro.length,mode:'automatic',sourceSegments:[{kind:'text',text:'Sample'}]}]});
  const codeText=t`\notAMacro{literal} $x$ <img src=x> % retained`;
  const codeBlock=block({id:'literal-block',kind:'readonly',source:'Literal code',chinese:'',atoms:[],editable:false,status:'readonly',presentation:{role:'localPreview',literalCode:true,text:codeText}});
  const boxTitle=block({id:"box-title",kind:"readonly",source:String.raw`\begin{samplebox}[Example title]`,chinese:"",atoms:[],editable:false,status:"readonly",presentation:{role:"localPreview",localTitle:true,text:"Example title"}});
  const table=block({id:'tab',kind:'table',source:'table',editable:false,atoms:[],status:'readonly',tables:[{id:'T',style:'booktabs',columns:[{align:'center'},{align:'left'}],rows:[{background:'#ffccee',cells:[{id:'C1',tex:t`$y=2$`,displayTex:t`$y=2$`,editable:false},{id:'C2',tex:'Cell text',editable:false,background:'#0000ff'}]},{cells:[{id:'C3',tex:'Inert',background:'url(https://example.invalid/property)',editable:false}]}]}]});
  for(const [v,direction] of [[1,'en-to-zh'],[2,'zh-to-en']]){
   const p={...paragraph,id:'native'+v,direction};
   await send(page,snap(p,v,{direction,sessionEpoch:v,blocks:[p,{...projectedTitle,direction},{...boxTitle,direction},{...codeBlock,direction},{...figure,direction},{...table,direction}]}));
   for(const layout of ['zh','side','stack']){
    await page.locator('#reading-layout').selectOption(layout);
    const mirror=page.locator('[data-block-id="native'+v+'"] .zh-text');
    assert.equal(await page.locator('[data-block-id=box-title] .zh-text .local-environment-title').textContent(),'Example title');
    assert.equal(await page.locator('[data-block-id=box-title] .fallback-label').count(),0);
    assert.match(await page.locator('[data-block-id=projected-title] .zh-text').textContent(),/Paper Sample/);assert.doesNotMatch(await page.locator('[data-block-id=projected-title] .zh-text').textContent(),/\\title/);
    assert.equal(await page.locator('[data-block-id=literal-block] .zh-text .literal-code-block').textContent(),codeText);assert.equal(await page.locator('[data-block-id=literal-block] img,[data-block-id=literal-block] svg').count(),0);
    assert.equal(await mirror.locator('.native-text-logo').textContent(),'LaTeX');
    assert.equal(await mirror.locator('.native-text-url').textContent(),'https://example.invalid/demo');
    assert.equal(await mirror.locator('.native-text-label').textContent(),'Friendly link');
    assert.equal(await mirror.locator('a').count(),0);
    if(layout!=='zh'){const pane=page.locator('[data-block-id="native'+v+'"] .source-reading');assert.equal(await pane.locator('.native-text-logo').textContent(),'LaTeX');assert.equal(await pane.locator('.native-text-label').textContent(),'Friendly link');assert.equal(await pane.locator('a').count(),0);}
    assert.equal(await page.locator('.figure-embedded-box').count(),1);assert.equal(await page.locator('.figure-diagram-node').count(),2);assert.equal(await page.locator('.figure-diagram-edge').textContent(),'Input → Output');
    assert.equal(await page.locator('.paper-cell').nth(0).evaluate(e=>getComputedStyle(e).backgroundColor),'rgb(255, 204, 238)');
    assert.equal(await page.locator('.paper-cell').nth(1).evaluate(e=>getComputedStyle(e).backgroundColor),'rgb(0, 0, 255)');
    assert.equal(await page.locator('.paper-cell').nth(2).evaluate(e=>e.style.backgroundColor),'');
    await page.waitForFunction(()=>Array.from(document.querySelectorAll('.visual-content .math[data-math-rendered=true]')).filter(e=>e.querySelector('svg')).length===2);
    assert.equal(await page.locator('[data-mml-node=merror],[data-mjx-error]').count(),0);
   }
  }
  assert.deepEqual(outside,[]);
 }finally{await browser.close();await new Promise(resolve=>server.close(resolve));}
});

test('browser: actual projected title and native symbols override only undeclared exact builtins; typed references resolve inertly',{skip:!available?'Playwright + Chromium/Edge required':false,timeout:30000},async()=>{
 const browser=await playwright.chromium.launch({executablePath:edge,headless:true,args:['--no-sandbox']});
 try{
  const page=await browser.newPage();await boot(page);
  const t=String.raw,fp='f'.repeat(64),doc='file:///test/main.tex';
  const raw=t`\LaTeX{}`,symbol=t`\textbackslash`,ref=t`\refz{eq:sample}`;
  const titleSource=t`\title{Notebook and \LaTeX{} compatibility}`,bodySource='CASED. Reference '+ref+'; symbol '+symbol+'.';
  const candidate=(id,name,defined=false)=>({id,name,fingerprint:fp,defined,ambiguous:false,requiredArgs:0,occurrenceCount:1});
  const projection=(id,name,source,full,kind='unsupported',segments=[{kind:'unsupported',text:source}])=>({id:id+'-occurrence',candidateId:id,name,fingerprint:fp,mode:kind,source,sourceStart:full.indexOf(source),sourceEnd:full.indexOf(source)+source.length,sourceSegments:segments});
  const title=block({id:'title',kind:'title',source:titleSource,chinese:'',translationReady:false,atoms:[],status:'idle',presentation:{role:'title'},inlineMacroProjections:[projection('latex','LaTeX',String.raw`\LaTeX`,titleSource)]});
  const body=block({id:'body',kind:'paragraph',source:bodySource,chinese:'',translationReady:false,atoms:[],status:'idle',inlineMacroProjections:[projection('ref','refz',ref,bodySource,'automatic',[{kind:'literal',text:'Equation '},{kind:'reference',text:t`\ref{eq:sample}`}]),projection('symbol','textbackslash',symbol,bodySource)]});
  const state=(v,latexDefined=false)=>snap(title,v,{blocks:[title,body],references:{labels:{'eq:sample':'7'}},macroCompatibility:{documentUri:doc,documentHash:'hash',sessionEpoch:1,revision:v,candidates:[candidate('latex','LaTeX',latexDefined),candidate('ref','refz',true),candidate('symbol','textbackslash')],count:3}});
  await send(page,state(1));assert.equal(await page.locator('[data-block-id=title] .native-text-logo').textContent(),'LaTeX');
  assert.doesNotMatch(await page.locator('[data-block-id=title] .zh-text').textContent(),/\\title|\\LaTeX|LaTeX\{\}/);
  assert.equal(await page.locator('[data-block-id=body] .native-text-symbol').textContent(),'\\');
  assert.equal(await page.locator('[data-block-id=body] .reference-marker').textContent(),'7');
  assert.equal(await page.locator('#blocks a').count(),0);
  await send(page,state(2,true));assert.equal(await page.locator('[data-block-id=title] .native-text-logo').count(),0);assert.match(await page.locator('[data-block-id=title] .zh-text').textContent(),/\\LaTeX\{\}/);
 }finally{await browser.close();}
});

test('browser: math-only source projections survive explicit cache-only direction switches without a model request',{skip:!available?'Playwright + Chromium/Edge required':false,timeout:30000},async()=>{
 const http=require('node:http');let origin='';const outside=[];
 const server=http.createServer((req,res)=>{
  if(req.url==='/'){res.setHeader('Content-Type','text/html;charset=utf-8');return res.end(html(origin));}
  const rel=decodeURIComponent(req.url.split('?')[0]).replace(/^\//,'');const dest=path.resolve(root,rel);
  if(!rel.startsWith('media/')||!dest.startsWith(root+path.sep)||!fs.existsSync(dest)||!fs.statSync(dest).isFile()){res.statusCode=404;return res.end();}
  res.setHeader('Content-Type',dest.endsWith('.js')?'text/javascript':dest.endsWith('.css')?'text/css':'application/octet-stream');fs.createReadStream(dest).pipe(res);
 });
 await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));origin='http://127.0.0.1:'+server.address().port;
 const browser=await playwright.chromium.launch({executablePath:edge,headless:true,args:['--no-sandbox']});
 try{
  const page=await browser.newPage();await page.addInitScript(()=>{window.sent=[];window.webviewState={};window.acquireVsCodeApi=()=>({postMessage:m=>window.sent.push(m),getState:()=>window.webviewState,setState:s=>window.webviewState=s});});await page.route('**/*',r=>{if(r.request().url().startsWith(origin))return r.continue();outside.push(r.request().url());return r.abort();});await page.goto(origin);
  const t=String.raw,raw=[t`$\fieldx$`,t`$\aliasz{x}$`,t`$\seqz{a}$`],rendered=[t`$\mathbb{R}$`,t`$\mathbf{x}$`,t`$(a_n)_{n\geq1}$`],source='CASEA. Fields '+raw.join(', ')+'.';
  const b=block({id:'math-only',source,chinese:'',atoms:[],editable:true,translationReady:false,status:'idle',sourceMathProjections:raw.map((r,i)=>({source:r,sourceStart:source.indexOf(r),sourceEnd:source.indexOf(r)+r.length,displayText:rendered[i]})),inlineMacroProjections:[]});
  for(const [epoch,direction] of [[1,'en-to-zh'],[2,'zh-to-en']]){
   const p={...b,id:'math-only-'+epoch,direction};await send(page,snap(p,1,{direction,sessionEpoch:epoch,documentHash:'hash',directionCacheOnly:true}));
   for(const mode of ['zh','side','stack']){
    await page.locator('#reading-layout').selectOption(mode);
    const target=page.locator('.zh-text');
    assert.match(await target.textContent(),/CASEA/);
    assert.equal(await target.locator('.local-source-note').textContent(),'本地预览 · 未译');assert.match(await target.locator('.local-source-note').getAttribute('title'),/非整段译文/);
    await page.waitForFunction(()=>Array.from(document.querySelectorAll('.zh-text .math[data-math-rendered=true] svg')).length===3);
    assert.equal(await target.locator('[data-mml-node=merror],[data-mjx-error]').count(),0);
    assert.equal(await target.locator('.math[data-math-rendered=true]').count(),3);
   }
  }
  assert.equal((await getSent(page,'refresh')).length,0);assert.equal((await getSent(page,'edit')).length,0);assert.deepEqual(outside,[]);
 }finally{await browser.close();await new Promise(resolve=>server.close(resolve));}
});

test('browser: source-proven empty native logo terminator atoms are invisible without changing canonical lock serialization',{skip:!available?'Playwright + Chromium/Edge required':false,timeout:30000},async()=>{
 const browser=await playwright.chromium.launch({executablePath:edge,headless:true,args:['--no-sandbox']});
 try{
  const page=await browser.newPage();await boot(page);
  const t=String.raw;
  const innerAtoms=[{id:'a1',kind:'command',text:t`\LaTeX`,start:10,end:16},{id:'a2',kind:'group',text:'{}',nativeTerminator:'LaTeX',start:16,end:18},{id:'a3',kind:'command',text:t`\TeX`},{id:'a4',kind:'group',text:'{kept}'},{id:'a5',kind:'group',text:'{}'}];
  const inner='Example [[LOCK_a1]][[LOCK_a2]] / [[LOCK_a3]][[LOCK_a4]] literal [[LOCK_a5]]';
  const title=block({id:'title-native',kind:'title',source:t`\title{Example \LaTeX{} / \TeX{kept} literal {}}`,chinese:'[[LOCK_start]]'+inner+'[[LOCK_end]]',atoms:[{id:'start',kind:'structure',text:t`\title{`},...innerAtoms,{id:'end',kind:'structure',text:'}'}],translationReady:true});
  const body=block({id:'body-native',source:t`Example \LaTeX{} / \TeX{kept} literal {}`,chinese:inner,atoms:innerAtoms,translationReady:true});
  await send(page,snap(title,1,{blocks:[title,body]}));
  for(const id of ['title-native','body-native']){
   const preview=page.locator('[data-block-id="'+id+'"] .zh-text');assert.match(await preview.textContent(),/LaTeX \/ TeX\{kept\} literal \{\}/);assert.doesNotMatch(await preview.textContent(),/LaTeX\{\}/);
  }
  await page.locator('[data-block-id=body-native] .zh-text').dblclick();
  const hidden=page.locator('[data-block-id=body-native] [data-lock-token="[[LOCK_a2]]"]');
  assert.equal(await hidden.count(),1);assert.equal(await hidden.getAttribute('aria-hidden'),'true');assert.equal(await hidden.textContent(),'');
  assert.equal(await page.locator('[data-block-id=body-native] [data-lock-token="[[LOCK_a5]]"]').textContent(),'{}');
  assert.equal((await getSent(page,'edit')).length,0);
 }finally{await browser.close();}
});

test('browser: translated prose and exact protected macro island stay readable and locked through both directions, layouts and draft editing',{skip:!available?'Playwright + Chromium/Edge required':false,timeout:45000},async()=>{
 const http=require('node:http');let origin='';const outside=[];
 const server=http.createServer((req,res)=>{
  if(req.url==='/'){res.setHeader('Content-Type','text/html;charset=utf-8');return res.end(html(origin));}
  const rel=decodeURIComponent(req.url.split('?')[0]).replace(/^\//,'');const dest=path.resolve(root,rel);
  if(!rel.startsWith('media/')||!dest.startsWith(root+path.sep)||!fs.existsSync(dest)||!fs.statSync(dest).isFile()){res.statusCode=404;return res.end();}
  res.setHeader('Content-Type',dest.endsWith('.js')?'text/javascript':dest.endsWith('.css')?'text/css':'application/octet-stream');fs.createReadStream(dest).pipe(res);
 });
 await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));origin='http://127.0.0.1:'+server.address().port;
 const browser=await playwright.chromium.launch({executablePath:edge,headless:true,args:['--no-sandbox']});
 try{
  const page=await browser.newPage({viewport:{width:1000,height:900}});page.setDefaultTimeout(5000);
  await page.addInitScript(()=>{window.sent=[];window.webviewState={};window.acquireVsCodeApi=()=>({postMessage:m=>window.sent.push(m),getState:()=>window.webviewState,setState:s=>window.webviewState=s});});await page.route('**/*',r=>{if(r.request().url().startsWith(origin))return r.continue();outside.push(r.request().url());return r.abort();});await page.goto(origin);
  const t=String.raw,raw=t`\opaqueformat{locked phrase}{$\alpha$}`,source='Translated surroundings '+raw+' and editable ending.';
  const fp='a'.repeat(64),atom={id:'a1',kind:'command',text:raw,start:30,end:30+raw.length};
  const segments=[{kind:'text',format:'italic',text:'locked phrase'},{kind:'literal',text:' ('},{kind:'math',text:t`\alpha`},{kind:'literal',text:')'}];
  const p={id:'island-occ',candidateId:'c',fingerprint:fp,name:'opaqueformat',source:raw,start:30,end:30+raw.length,sourceStart:source.indexOf(raw),sourceEnd:source.indexOf(raw)+raw.length,mode:'automatic',sourceSegments:segments,targetSegments:segments,atomIds:['a1'],lockIds:[],mirrorParts:[]};
  const candidate={id:'c',name:'opaqueformat',fingerprint:fp,defined:true,ambiguous:false,requiredArgs:2,occurrenceCount:1};
  const state=(epoch,direction,extra={})=>{const mirror=direction==='en-to-zh'?'译文前缀 [[LOCK_a1]] 可编辑结尾。':'Target beginning [[LOCK_a1]] editable ending.';const b=block({id:'island-'+epoch,source,chinese:mirror,atoms:[atom],editable:true,status:'synced',translationReady:true,direction,inlineMacroProjections:[p],macroPreviews:[{...p,kind:'text',text:'locked phrase'}],...extra});return snap(b,1,{direction,sessionEpoch:epoch,documentHash:'hash',macroCompatibility:{documentUri:'file:///test/main.tex',direction,sessionEpoch:epoch,documentHash:'hash',revision:epoch,count:1,candidates:[candidate]}});};
  for(const [epoch,direction] of [[1,'en-to-zh'],[2,'zh-to-en']]){
   await send(page,state(epoch,direction));
   for(const mode of ['zh','side','stack']){
    await page.locator('#reading-layout').selectOption(mode);const visible=page.locator('.zh-text');
    assert.match(await visible.textContent(),direction==='en-to-zh'?/译文前缀/:/Target beginning/);
    assert.equal(await visible.locator('[data-protected-island=true]').count(),1);assert.equal(await visible.locator('.macro-inline-text[data-format=italic]').textContent(),'locked phrase');assert.equal(await visible.locator('.island-source-note').count(),1);
    assert.doesNotMatch(await visible.textContent(),/\\opaqueformat/);assert.equal(await visible.locator('.macro-view').count(),0);
    await page.waitForFunction(()=>!!document.querySelector('.zh-text .inline-macro .math[data-math-rendered=true] svg'));
    assert.equal(await visible.locator('[data-mml-node=merror],[data-mjx-error]').count(),0);
   }
  }
  await page.locator('#reading-layout').selectOption('zh');await page.locator('.zh-text').dblclick();
  const rich=page.locator('.rich-editor'),lock=rich.locator('[data-lock-token="[[LOCK_a1]]"]');
  assert.equal(await lock.getAttribute('contenteditable'),'false');assert.equal(await lock.locator('.macro-inline-text[data-format=italic]').textContent(),'locked phrase');assert.equal(await lock.locator('[data-protected-island=true]').count(),1);assert.equal(await lock.locator('[data-macro-target]').count(),0);
  await page.waitForFunction(()=>!!document.querySelector('.rich-editor .inline-macro .math[data-math-rendered=true] svg'));
  assert.equal((await getSent(page,'edit')).length,0);
  await rich.evaluate(el=>{el.firstChild.data='Changed target prose ';el.dispatchEvent(new InputEvent('input',{bubbles:true}));});
  const saved=(await getSent(page,'draft')).at(-1);assert.ok(saved.text.includes('[[LOCK_a1]]'));assert.equal((saved.text.match(/\[\[LOCK_a1\]\]/g)||[]).length,1);assert.ok(saved.text.startsWith('Changed target prose'));
  assert.equal((await getSent(page,'edit')).length,0);
  assert.deepEqual(outside,[]);
 }finally{await browser.close();await new Promise(resolve=>server.close(resolve));}
});

test('browser: optional defaults and separators in canonical macro gap projections keep explicit translated slots and exact locks',{skip:!available?'Playwright + Chromium/Edge required':false,timeout:30000},async()=>{
 const browser=await playwright.chromium.launch({executablePath:edge,headless:true,args:['--no-sandbox']});
 try{
  const page=await browser.newPage();await boot(page);
  const t=String.raw,source=t`CASEC. \starz{Ordinary phrase}. \starz*{Bold phrase}. \optz{Bare note}. \optz[New note]{Other note}[Final note]. \parz(Parenthetical note){Main note}.`;
  const fp='f'.repeat(64),specs=[
   {id:'ordinary',raw:t`\starz{Ordinary phrase}`,parts:['\\starz{','}'],gaps:['Ordinary phrase'],formats:['italic'],prefix:[],infix:[],suffix:[]},
   {id:'bold',raw:t`\starz*{Bold phrase}`,parts:['\\starz*{','}'],gaps:['Bold phrase'],formats:['bold'],prefix:[],infix:[],suffix:[]},
   {id:'default',raw:t`\optz{Bare note}`,parts:['\\optz{','}'],gaps:['Bare note'],formats:['normal'],prefix:[{kind:'text',text:'Default note',format:'bold'},{kind:'literal',text:': '}],infix:[],suffix:[]},
   {id:'optional',raw:t`\optz[New note]{Other note}[Final note]`,parts:['\\optz[',']{','}[',']'],gaps:['New note','Other note','Final note'],formats:['bold','normal','normal'],prefix:[],infix:[': ',' ('],suffix:[{kind:'literal',text:')'}]},
   {id:'delimited',raw:t`\parz(Parenthetical note){Main note}`,parts:['\\parz(','){','}'],gaps:['Parenthetical note','Main note'],formats:['italic','normal'],prefix:[],infix:[': '],suffix:[]},
  ];
  const atoms=[],projections=[],translate=['普通短语','粗体短语','默认正文','新注释','其他注释','末尾注释','括号注释','主体注释'];
  const chunks=[];let slot=0,index=0;
  for(const spec of specs){const ids=spec.parts.map(raw=>{const id='a'+(++index);atoms.push({id,kind:'structure',text:raw});return id;});
   const parts=[...spec.prefix],chunk=[];for(let i=0;i<spec.gaps.length;i++){if(i)parts.push({kind:'literal',text:spec.infix[i-1]});parts.push({kind:'gap',beforeAtomId:ids[i],afterAtomId:ids[i+1],argument:i+1,format:spec.formats[i]});chunk.push('[[LOCK_'+ids[i]+']]');chunk.push(translate[slot++]);}chunk.push('[[LOCK_'+ids.at(-1)+']]');parts.push(...spec.suffix);chunks.push(chunk.join(''));
   projections.push({id:spec.id,candidateId:spec.id,fingerprint:fp,name:spec.id,source:spec.raw,sourceStart:source.indexOf(spec.raw),sourceEnd:source.indexOf(spec.raw)+spec.raw.length,mode:'automatic',sourceSegments:[{kind:'text',text:spec.gaps.join(' ')}],targetSegments:[{kind:'text',text:spec.gaps.join(' ')}],lockIds:ids,atomIds:[],mirrorParts:parts});
  }
  const mirror='译文 CASEC. '+chunks.join('. ')+'.',b=block({id:'special-args',source,chinese:mirror,atoms,translationReady:true,editable:true,status:'synced',inlineMacroProjections:projections});
  await send(page,snap(b,1,{direction:'en-to-zh',sessionEpoch:1,documentHash:'h'}));
  const visible=page.locator('.zh-text');
  assert.equal(await visible.textContent(),'译文 CASEC. 普通短语. 粗体短语. Default note: 默认正文. 新注释: 其他注释 (末尾注释). 括号注释: 主体注释.');
  assert.equal(await visible.locator('[data-occurrence-id=default] [data-format=bold]').textContent(),'Default note');
  assert.equal(await visible.locator('[data-occurrence-id=optional] [data-format=bold]').textContent(),'新注释');
  assert.equal(await visible.locator('[data-occurrence-id=delimited] [data-format=italic]').textContent(),'括号注释');
  assert.equal(await visible.locator('.macro-view').count(),0);
  await visible.dblclick();const rich=page.locator('.rich-editor');
  assert.equal(await rich.locator('[data-lock-token]').count(),atoms.length);
  assert.equal(await rich.locator('[data-lock-token][contenteditable=false]').count(),atoms.length);
  await rich.evaluate(el=>{el.firstChild.data='修改译文 CASEC. ';el.dispatchEvent(new InputEvent('input',{bubbles:true}));});
  const draft=(await getSent(page,'draft')).at(-1);assert.deepEqual(draft.text.match(/\[\[LOCK_[^\]]+\]\]/g),mirror.match(/\[\[LOCK_[^\]]+\]\]/g));assert.equal((await getSent(page,'edit')).length,0);
 }finally{await browser.close();}
});

test('browser: verified bilingual journal metadata groups authors and shows each actual language once with diagnostic anchors',{skip:!available?'Playwright + Chromium/Edge required':false,timeout:30000},async()=>{
 const browser=await playwright.chromium.launch({executablePath:edge,headless:true,args:['--no-sandbox']});
 try{
  const page=await browser.newPage({viewport:{width:1000,height:900}});await boot(page);await page.addStyleTag({path:path.join(root,'media/studio.css')});
  const t=String.raw;
  const mk=(id,kind,source,role,metadata,hidden=false,extra={})=>block({id,kind,source,chinese:source,atoms:[],editable:false,status:'readonly',translationReady:false,presentation:{role,metadata,hidden},...extra});
  const title={family:'title',group:'title-pair',zh:'中文题目',en:'English Title',paired:true,sourceLanguage:'zh'};
  const authors1={family:'authors',group:'authors-group',zh:'甲作者',en:'Author A',paired:true},authors2={family:'authors',group:'authors-group',zh:'乙作者',en:'Author B',paired:true};
  const abstract={family:'abstract',group:'abstract-pair',zh:'中文摘要正文',en:'English abstract body',paired:true};
  const keywords={family:'keywords',group:'keywords-pair',zh:'测试；样本',en:'Test; Sample',paired:true};
  const rows=[
   mk('title-zh','title',t`\cntitle{中文题目}`,'title',title),
   mk('title-en','readonly',t`\entitle{English Title}`,'structure',{...title,sourceLanguage:'en',continuation:true},true,{inlineMacroProjections:[{id:'stale',candidateId:'x',fingerprint:'f',source:t`\entitle{English Title}`,sourceStart:0,sourceEnd:22,mode:'unsupported',sourceSegments:[{kind:'unsupported',text:'STALE'}]}]}),
   mk('author1','author',t`\cnauthor{甲作者}{Author A}{}`,'author',authors1),
   mk('author2','author',t`\cnauthor{乙作者}{Author B}{}`,'author',authors2),
   mk('aff','affiliation',t`\affiliation{Shared Institute}`,'affiliation',{family:'affiliations',group:'affiliations-group',shared:'Shared Institute',paired:false}),
   mk('abstract-zh','paragraph',t`\cnabstract{中文摘要正文}`,'abstract',abstract),
   mk('abstract-en','readonly',t`\enabstract{English abstract body}`,'structure',{...abstract,continuation:true},true),
   mk('keywords','paragraph',t`\cnkeywords{测试；样本}`,'keywords',keywords),
   mk('mark','structure',t`\AuthorMark{hidden}`,'structure',null,true),
   block({id:'body',source:'Body source',chinese:'正文译文',atoms:[],translationReady:true}),
  ];
  const loc=id=>page.locator('[data-block-id="'+id+'"]');
  for(const [epoch,direction] of [[1,'en-to-zh'],[2,'zh-to-en']]){
   await send(page,snap(rows[0],1,{direction,sessionEpoch:epoch,documentHash:'h',blocks:rows.map(b=>({...b,direction}))}));
   for(const mode of ['zh','side','stack']){
    await page.locator('#reading-layout').selectOption(mode);
    assert.equal(await loc('title-zh').locator('.zh-text').textContent(),direction==='en-to-zh'?'中文题目':'English Title');
    assert.equal(await loc('author1').locator('.zh-text').textContent(),direction==='en-to-zh'?'甲作者 · 乙作者':'Author A · Author B');
    assert.equal(await loc('abstract-zh').locator('.zh-text').textContent(),direction==='en-to-zh'?'中文摘要正文':'English abstract body');
    assert.equal(await loc('keywords').locator('.zh-text').textContent(),direction==='en-to-zh'?'测试；样本':'Test; Sample');
    for(const id of ['title-en','author2','abstract-en','mark']){assert.equal(await loc(id).isVisible(),false,id);assert.equal(await loc(id).evaluate(e=>e.getBoundingClientRect().height),0,id);}
    assert.equal(await loc('aff').locator('.zh-text').textContent(),'Shared Institute');assert.equal(await loc('aff').locator('.source-reading').isVisible(),false);
    if(mode!=='zh'){assert.equal(await loc('title-zh').locator('.source-reading').textContent(),direction==='en-to-zh'?'English Title':'中文题目');assert.equal(await loc('author1').locator('.source-reading').textContent(),direction==='en-to-zh'?'Author A · Author B':'甲作者 · 乙作者');await loc('title-zh').locator('.source-reading .semantic-metadata-part').dblclick();assert.equal((await getSent(page,'reveal')).at(-1).blockId,direction==='en-to-zh'?'title-en':'title-zh');}
    assert.equal(await loc('title-zh').locator('.fallback-label,.macro-view').count(),0);
   }
   await page.locator('#show-source').check();for(const id of ['title-en','author2','abstract-en','mark'])assert.equal(await loc(id).locator('.source-text').isVisible(),true,id);for(const id of ['title-en','author2','abstract-en'])assert.equal(await loc(id).locator('.bilingual-row').isVisible(),false,id);
   assert.match(await loc('title-en').locator('.source-text').textContent(),/\\entitle/);await page.locator('#show-source').uncheck();
   assert.equal(await loc('title-en').isVisible(),false);
  }
  // A hidden counterpart with independently retained conflict must not disappear.
  const changed=rows.map(b=>b.id==='title-en'?{...b,unverifiedDraft:true,status:'conflict',reason:'Retained conflict',draft:'Retained text'}:b);
  await send(page,snap(changed[0],2,{direction:'zh-to-en',sessionEpoch:2,documentHash:'h',blocks:changed.map(b=>({...b,direction:'zh-to-en'}))}));
  assert.equal(await loc('title-en').isVisible(),true);assert.equal(await loc('title-en').locator('.retained-rich').isVisible(),true);
  assert.equal((await getSent(page,'edit')).length,0);assert.equal((await getSent(page,'macroCompatibilityAction')).length,0);
 }finally{await browser.close();}
});
