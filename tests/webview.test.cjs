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
