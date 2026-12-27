'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),vm=require('node:vm'),http=require('node:http');
const root=path.resolve(__dirname,'..');
const {playwright,executable,available}=require('./browser-test-runtime.cjs').browserRuntime();
function html(base){
 const original=fs.readFileSync(path.join(root,'src','webview.ts'),'utf8');
 const js=require('node:module').stripTypeScriptTypes(original).replace("import * as vscode from 'vscode';","const vscode=require('vscode');").replace("import { randomBytes } from 'node:crypto';","const {randomBytes}=require('node:crypto');").replace("export function getStudioHtml","function getStudioHtml")+'\nmodule.exports={getStudioHtml};';
 const mod={exports:{}};vm.runInNewContext(js,{module:mod,exports:mod.exports,require:n=>n==='vscode'?{Uri:{joinPath:(b,...parts)=>[b,...parts].join('/')}}:require(n)});
 return mod.exports.getStudioHtml({cspSource:"'self'",asWebviewUri:x=>({toString:()=>x})},base);
}
test('actual official pinned enclose/braket/cancel load locally and render valid SVG under real Webview CSP',{skip:!available?'Playwright + Chromium/Edge required':false,timeout:30000},async()=>{
 let origin='',outside=[],loaded=[],failed=[];
 const server=http.createServer((req,res)=>{
  if(req.url==='/'){res.setHeader('Content-Type','text/html;charset=utf-8');return res.end(html(origin));}
  const rel=decodeURIComponent(req.url.split('?')[0]).replace(/^\//,'');const dest=path.resolve(root,rel);
  if(!rel.startsWith('media/')||!dest.startsWith(root+path.sep)||!fs.existsSync(dest)||!fs.statSync(dest).isFile()){res.statusCode=404;return res.end();}
  loaded.push(rel);res.setHeader('Content-Type',dest.endsWith('.js')?'text/javascript':dest.endsWith('.css')?'text/css':'application/octet-stream');fs.createReadStream(dest).pipe(res);
 });
 await new Promise(r=>server.listen(0,'127.0.0.1',r));origin='http://127.0.0.1:'+server.address().port;
 const browser=await playwright.chromium.launch({executablePath:executable,headless:true,args:['--no-sandbox']});
 try{
  const page=await browser.newPage();page.on('pageerror',e=>failed.push(String(e)));
  await page.route('**/*',route=>{if(route.request().url().startsWith(origin+'/'))return route.continue();outside.push(route.request().url());return route.abort();});
  await page.addInitScript(()=>{window.acquireVsCodeApi=()=>({postMessage(){},getState:()=>({}),setState(){}});});
  await page.goto(origin);await page.waitForFunction(()=>window.MathJax&&window.MathJax.startup&&window.MathJax.tex2svgPromise);
  const rendered=await page.evaluate(async equations=>{
   await window.MathJax.startup.promise;
   const result=[];
   for(const tex of equations){const node=await window.MathJax.tex2svgPromise(tex,{display:true});const svg=node.querySelector('svg');result.push({valid:!!svg&&!node.querySelector('[data-mml-node="merror"],[data-mjx-error],merror'),paths:svg?.querySelectorAll('path,use,rect,line').length??0});}
   return result;
  },[String.raw`\enclose{box}{x+1}`,String.raw`\braket{x|y}`,String.raw`\bra{x}\ket{y}`,String.raw`\boldsymbol{x}+\color{blue}{y}`,String.raw`\cancelto{0}{x+1}`,String.raw`\cancel{x}+\bcancel{y}+\xcancel{z}`]);
  assert.ok(rendered.every(x=>x.valid&&x.paths>0),JSON.stringify(rendered));assert.deepEqual(outside,[]);assert.deepEqual(failed,[]);
  for(const extension of ['enclose','braket','cancel'])assert.ok(loaded.some(p=>p.endsWith('/'+extension+'.js')));
 }finally{await browser.close();await new Promise(r=>server.close(r));}
});
