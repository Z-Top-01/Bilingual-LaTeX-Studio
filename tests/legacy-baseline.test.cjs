"use strict";
const {test} = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const crypto = require("node:crypto");
const Module = require("node:module");
const root = path.resolve(__dirname, "../legacy");
const core = require(path.join(root, "core/index.cjs"));
const read = rel => fs.readFileSync(path.join(root, rel), "utf8");
const opts = {providerId:"mock",model:"mock", targetLanguage:"zh-CN",glossary:{}};
const fixture = String.raw`\section{Memory}\label{s:m}
We optimize memory. \cite{sample} The value is $x+2$.

Second paragraph.
`;
const m = JSON.parse(read("recovered/manifest.json"));
test("recovered fragments reproduce the original bundle bytes and individual checksums", () => {
  const chunks=m.fragments.map(f=>{
    const data=fs.readFileSync(path.join(root,f.path));
    assert.equal(crypto.createHash("sha256").update(data).digest("hex"), f.sha256);
    return data;
  });
  assert.equal(crypto.createHash("sha256").update(Buffer.concat(chunks)).digest("hex"),m.bundleSha256);
});
test("LaTeX and Markdown parser retain established shape, source navigation and math markers", () => {
  let blocks=core.parseTexToBlocks(fixture);
  assert.equal(blocks.length,3);
  assert.equal(blocks[0].source,"Memory");
  assert.equal(blocks[0].type,"heading");
  assert.ok(fixture.slice(blocks[0].range.start,blocks[0].range.end).includes("\\label{s:m}"));
  assert.deepEqual(blocks[1].placeholders.map(x=>x.value), ["$x+2$","\\cite{sample}"]);
  assert.equal(core.modelSourceFromProtectedSource(blocks[1].protectedSource,blocks[1].placeholders),"We optimize memory. The value is <INLINE_MATH_0>.");
  const markdown=core.parseMarkdownToBlocks("# Heading\n\n**Memory** and $x$.");
  assert.equal(markdown[0].source,"Heading");
  assert.equal(markdown[1].source,"**Memory** and $x$.");
  const html=core.renderPreviewHtml(markdown);
  assert.match(html,/Heading/);
  assert.match(html,/Memory/);
  assert.match(html,/\$x\$/);
  assert.match(html,/data-source-start/);
});
test("protect and restore returns exact formula/reference text", () => {
  const prose = String.raw`We compare $E=mc^2$ and \cite{key}.`;
  const p=core.protectPlaceholders(prose);
  assert.equal(core.restorePlaceholders(p.protectedSource,p.placeholders),prose);
  assert.equal(core.missingPlaceholderTokens("We compare",p.placeholders).length, 1);
});
test("mock provider: all blocks initially, exact cache hits on repeat, only changed block requested on new document",async ()=>{
  const cache=new core.MemoryTranslationCache(), requests=[];
  const provider={async translate(req){requests.push(req);return {blocks:req.blocks.map(b=>({id:b.id,translation:"中文译文 "+b.source}))}}};
  const blocks=core.parseTexToBlocks(fixture);
  const initial=await core.translateChangedBlocks(blocks,cache,provider,opts);
  assert.equal(initial.requestedBlockIds.length,3);
  assert.equal(initial.fallbackBlockIds.length,0);
  assert.match(initial.translations[blocks[1].id],/<INLINE_MATH_0>/);
  const repeated=await core.translateChangedBlocks(blocks,cache,provider,opts);
  assert.equal(repeated.requestedBlockIds.length,0);
  assert.equal(repeated.cacheHitBlockIds.length,3);
  assert.equal(requests.length,1);
  const changed=core.parseTexToBlocks(fixture.replace("Second paragraph.","Revised paragraph."));
  const result=await core.translateChangedBlocks(changed,cache,provider,opts);
  assert.equal(result.cacheHitBlockIds.length,2);
  assert.deepEqual(result.requestedBlockIds,[changed[2].id]);
  assert.equal(requests[1].blocks.length,1);
});
test("missing math placeholder, thrown API failure, and pre-aborted request preserve source fallback", async()=>{
  const blocks=core.parseTexToBlocks("We optimize $x^2$.");
  const missing=await core.translateChangedBlocks(blocks,new core.MemoryTranslationCache(),{async translate(req){return {blocks:req.blocks.map(b=>({id:b.id,translation:"中文但缺少公式"}))}}},opts);
  assert.deepEqual(missing.fallbackBlockIds,[blocks[0].id]);
  assert.match(missing.translations[blocks[0].id],/\$x\^2\$/);
  const failure=await core.translateChangedBlocks(blocks,new core.MemoryTranslationCache(),{async translate(){throw Error("mock failure")}},opts);
  assert.deepEqual(failure.fallbackBlockIds,[blocks[0].id]);
  assert.match(failure.warnings.join(" "),/mock failure/);
  let requests=0;
  const ac=new AbortController(); ac.abort();
  const aborted=await core.translateChangedBlocks(blocks,new core.MemoryTranslationCache(),{async translate(){requests++;return {blocks:[]}}},{...opts,signal:ac.signal});
  assert.equal(requests,0);
  assert.deepEqual(aborted.fallbackBlockIds,[blocks[0].id]);
});
test("built preview renders change markers and escapes untrusted HTML", () => {
  const old=core.parseTexToBlocks(fixture);
  const current=core.parseTexToBlocks(fixture.replace("Second paragraph.","Revised paragraph."));
  const delta=core.diffBlocks(old,current);
  assert.equal(delta.changes["paragraph-3"].kind,"modified");
  const html=core.renderPreviewHtml(current,{"paragraph-3":"<script>alert(1)</script>"},{changes:delta.changes});
  assert.doesNotMatch(html,/<script>/);
  assert.match(html,/&lt;script&gt;/);
});
test("legacy manifest namespaced independently; bundled assets and package metadata preserved", () => {
  const manifest=JSON.parse(read("contributions.json"));
  assert.equal(manifest.contributes.commands.length,9);
  assert.ok(manifest.contributes.commands.every(c=>c.command.startsWith("bilingualStudio.legacy.")));
  assert.ok(manifest.contributes.configuration.every(c=>Object.keys(c.properties).every(k=>k.startsWith("bilingualStudio.legacy."))));
  assert.ok(fs.existsSync(path.join(root,"media/vendor/mathjax/tex-svg-nofont.js")));
  assert.equal(JSON.parse(read("media/vendor/mathjax/package.json")).version,"4.1.2");
  assert.equal(JSON.parse(read("media/vendor/mathjax-newcm-font/package.json")).version,"4.1.2");
});
test("actual reconstructed extension activates against a VS Code API stand-in and opens isolated settings resources", async()=>{
  const commands = new Map(), panelCalls=[], listeners=[], posted=[], uriRequests=[];
  const disposable=()=>({dispose(){}});
  const event=fn=>{listeners.push(fn); return disposable()};
  const vscode = {
    Uri:{joinPath:(base,...s)=>[base,...s].join("/")},
    ViewColumn:{Active:1,Beside:2},
    window:{
      createOutputChannel(){return{...disposable(),appendLine(){},show(){}}},
      onDidChangeTextEditorSelection:event,onDidChangeActiveTextEditor:event,
      createWebviewPanel(viewType,title,column,options){
        let receive;
        const view={html:"",cspSource:"mock:",postMessage:async x=>{posted.push(x);return true},asWebviewUri:uri=>{uriRequests.push(uri);return {toString:()=>uri}},onDidReceiveMessage(fn){receive=fn;return disposable()}};
        const panel={viewType, title,options,webview:view,dispose(){},reveal(){},onDidDispose:disposable};
        panelCalls.push(panel);return panel;
      }
    },
    commands:{registerCommand(id,fn){commands.set(id,fn);return disposable()},executeCommand:async()=>{}},
    workspace:{onDidSaveTextDocument:event,onDidChangeTextDocument:event,onDidChangeConfiguration:event}
  };
  const originalLoad=Module._load; let legacy;
  try{
    Module._load=function(id,...args){return id==="vscode"?vscode:originalLoad.call(this,id,...args)};
    legacy=require(path.join(root,"dist/extension.js"));
    const context={subscriptions:[],extensionUri:"extRoot",extensionPath:"extRoot",extension:{id:"studio.test",packageJSON:{version:"0.0.1"}},globalStorageUri:"testStore"};
    await legacy.activate(context);
    const expected=JSON.parse(read("contributions.json")).contributes.commands.map(c=>c.command);
    assert.deepEqual([...commands.keys()].sort(),expected.sort());
    await commands.get("bilingualStudio.legacy.openSettings")();
    assert.equal(panelCalls[0].viewType,"bilingualStudio.legacy.settings");
    assert.deepEqual(panelCalls[0].options.localResourceRoots,["extRoot/legacy/media"]);
    assert.ok(uriRequests.every(x=>x.startsWith("extRoot/legacy/media/")));
    assert.match(panelCalls[0].webview.html,/extRoot\/legacy\/media\/settings.js/);
  } finally {
    legacy?.deactivate();
    Module._load=originalLoad;
  }
});
