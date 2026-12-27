'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),vm=require('node:vm'),http=require('node:http');
const root=path.resolve(__dirname,'..');
require('tsx/cjs');
const {documentMacros,projectDisplayMacros}=require('../src/core/macros.ts');
const {playwright,executable,available}=require('./browser-test-runtime.cjs').browserRuntime();
function html(base){
 const original=fs.readFileSync(path.join(root,'src','webview.ts'),'utf8');
 const js=require('node:module').stripTypeScriptTypes(original).replace("import * as vscode from 'vscode';","const vscode=require('vscode');").replace("import { randomBytes } from 'node:crypto';","const {randomBytes}=require('node:crypto');").replace("export function getStudioHtml","function getStudioHtml")+'\nmodule.exports={getStudioHtml};';
 const mod={exports:{}};vm.runInNewContext(js,{module:mod,exports:mod.exports,require:n=>n==='vscode'?{Uri:{joinPath:(b,...parts)=>[b,...parts].join('/')}}:require(n)});
 return mod.exports.getStudioHtml({cspSource:"'self'",asWebviewUri:x=>({toString:()=>x})},base);
}
test('advanced static macro projections render valid local SVG without error nodes',{skip:!available?'Playwright + Chromium/Edge required':false,timeout:30000},async()=>{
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
  const pre=String.raw`% Comment before exact advanced declarations
\newcommand{\RR}{\mathbb{R}}
\DeclareMathOperator*{\argmin}{arg\,min}
\newcommand{\opaque}[1]{#1}
\newcommand{\fmt}[1]{\boldsymbol{#1}}
\newcommand{\normx}[2][2]{\left\lVert #2\right\rVert_{#1}}
\newcommand{\nested}[1]{\normx[\infty]{\fmt{#1}}}
\newcommand{\triple}[3]{\frac{#1+#2}{#3}}
\newcommand{\unitx}[2]{#1\,\mathrm{#2}}
\newcommand{\eqtagx}[1]{\tag{#1}}
\newcommand{\highlight}[1]{\colorbox{yellow!25}{$\displaystyle #1$}}
\NewDocumentCommand{\seq}{s O{n} m}{\IfBooleanTF{#1}{\left(#3_{#2}\right)_{#2\geq 1}}{(#3_{#2})_{#2\geq 1}}}
\NewDocumentCommand{\given}{m m}{#1\,\mid\,#2}
\DeclarePairedDelimiter{\absx}{\lvert}{\rvert}
\def\rawvec#1{\boldsymbol{#1}}
\let\aliasvec\rawvec
\def\delimited#1/#2;{\frac{#1}{#2}}`;
  const registry=documentMacros(pre+'\n\\begin{document}\n$x$\n\\end{document}');
  const calls=[String.raw`\normx{x}`,String.raw`\nested{x}`,String.raw`\triple{a}{b}{c}`,String.raw`\seq{x}`,String.raw`\seq*[i]{x}`,String.raw`\given{a}{b}`,String.raw`\absx[\big]{x}`,String.raw`\absx*{x}`,String.raw`\aliasvec{x}`,String.raw`\delimited a/b;`,String.raw`\unitx{3}{ms}`,String.raw`x=1\eqtagx{A1}`,String.raw`\highlight{x+1}`,String.raw`\highlight{\argmin_{x\in\RR^n} f(x)}`,String.raw`\opaque{x_i+\alpha}`];
  const projected=calls.map(x=>projectDisplayMacros(x,registry,true));
  projected.forEach((x,i)=>assert.notEqual(x,calls[i],calls[i]));
  const rendered=await page.evaluate(async equations=>{
   await window.MathJax.startup.promise;
   const result=[];
   for(const tex of equations){const node=await window.MathJax.tex2svgPromise(tex,{display:true});const svg=node.querySelector('svg');result.push({valid:!!svg&&!node.querySelector('[data-mml-node="merror"],[data-mjx-error],merror'),paths:svg?.querySelectorAll('path,use,rect,line').length??0});}
   return result;
  },projected);
  assert.ok(rendered.every(x=>x.valid&&x.paths>0),JSON.stringify(rendered));assert.deepEqual(outside,[]);assert.deepEqual(failed,[]);

 }finally{await browser.close();await new Promise(r=>server.close(r));}
});
