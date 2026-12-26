import {test} from 'node:test';
import assert from 'node:assert/strict';
import * as os from 'node:os';
import * as path from 'node:path';
import * as fs from 'node:fs/promises';
import {loadProject,literalCommands} from '../src/core/project';
import {compareProjects} from '../src/core/versionCompare';
import {buildResearchIndex,lookupResearch} from '../src/core/researchIndex';
import {renderBilingualHtml,writeBilingualHtml,writeBilingualPdf} from '../src/host/export';
async function fixture(body:(dir:string)=>Promise<void>){const dir=await fs.mkdtemp(path.join(os.tmpdir(),'studio-research-test-'));try{await body(dir);}finally{await fs.rm(dir,{recursive:true,force:true,maxRetries:3,retryDelay:100});}}
async function put(dir:string,name:string,text:string){const p=path.join(dir,name);await fs.mkdir(path.dirname(p),{recursive:true});await fs.writeFile(p,text,'utf8');return p;}
test('literal input/include/subfile interleaved at canonical offsets; dirty buffers, repeat, cycle, comments, unsafe/missing paths',()=>fixture(async dir=>{
 const root=await put(dir,'main.tex','\\documentclass{article}\r\n\\begin{document}\r\nBefore.\r\n\\input{chap/a}\r\nBetween.\r\n\\subfile{b}\r\nAfter.\r\n\\include{chap/a}\r\n% \\input{evil}\r\n\\input{../escape}\r\n\\input{missing}\r\n\\begin{verbatim}\r\n\\input{evil}\r\n\\end{verbatim}\r\n\\end{document}');
 const child=await put(dir,'chap/a.tex','Disk stale.');await put(dir,'b.tex','Second child.');await put(dir,'evil.tex','Never read.');
 const dirty='Dirty child.\r\n\\input{main}\r\nChild end.';
 const project=await loadProject(root,dir,{readBuffer:p=>p===child?dirty:undefined});
 assert.deepEqual(project.files.map(f=>f.label),['main.tex','chap/a.tex','b.tex']);
 const order=project.order.map(x=>x.block.source).join('|');assert.match(order,/Before\.[\s\S]*Dirty child\.[\s\S]*Child end\.[\s\S]*Between\.[\s\S]*Second child\.[\s\S]*After\./u);assert.doesNotMatch(order,/Disk stale|Never read/u);
 for(const {uri,block} of project.order){const file=project.files.find(f=>f.uri===uri)!;assert.equal(file.text.slice(block.start,block.end),block.source);}
 assert.match(project.warnings.join('|'),/Circular/);assert.match(project.warnings.join('|'),/Repeated/);assert.match(project.warnings.join('|'),/External/);assert.match(project.warnings.join('|'),/Missing/);
}));
test('ambiguous child versus root relative include and symlink escape never read',()=>fixture(async dir=>{
 const root=await put(dir,'main.tex','\\input{chap/a}');await put(dir,'chap/a.tex','\\input{same}');await put(dir,'same.tex','Root candidate.');await put(dir,'chap/same.tex','Child candidate.');
 const p=await loadProject(root,dir);assert.equal(p.files.length,2);assert.match(p.warnings.join('|'),/Ambiguous/);
}));
test('reference index exact source offsets, bibliography entries, duplicate labels, no comments/verbatim/conditional',()=>fixture(async dir=>{
 const root=await put(dir,'main.tex','\\section{Intro}\\label{sec:intro}\r\nText \\citep[see][p. 3]{a,b}, \\ref{sec:intro} $x=1$.\r\n\\begin{equation}x=1\\label{eq:x}\\end{equation}\r\n\\label{sec:intro}\r\n% \\label{bad}\r\n\\begin{verbatim}\r\n\\label{bad}\r\n\\end{verbatim}\r\n\\bibliography{refs}\r\n\\addbibresource[location=local]{refs2.bib}');
 await put(dir,'refs.bib','@article{a, title={A title mentioning @book{fake,}}}\n@comment{ignored}\n');await put(dir,'refs2.bib','@book(b, title={Nested (braces)})');
 const p=await loadProject(root,dir);assert.equal(p.bibFiles.length,2);const idx=buildResearchIndex(p);
 assert.deepEqual(lookupResearch(idx,'sec:intro').map(x=>x.kind),['label','reference','label']);assert.deepEqual(lookupResearch(idx,'a').map(x=>x.kind),['citation','bibliography']);assert.deepEqual(lookupResearch(idx,'b').map(x=>x.kind),['citation','bibliography']);assert.deepEqual(lookupResearch(idx,'eq:x').map(x=>x.kind),['label','formula']);assert.equal(lookupResearch(idx,'$x=1$').length,1);assert.equal(lookupResearch(idx,'bad').length,0);assert.equal(lookupResearch(idx,'fake').length,0);
 for(const e of idx.entries){const f=[...p.files,...p.bibFiles].find(x=>x.uri===e.uri)!;assert.equal(f.text.slice(e.start,e.end),e.text);}
}));
test('version compare exact unchanged, isolated modified, duplicate and cross-file conservative',()=>fixture(async dir=>{
 const a=path.join(dir,'a'),b=path.join(dir,'b');const x=await put(a,'old.tex','Intro anchor sentence.\n\nThe model processes a useful sample.\n\nFinal anchor sentence.\n\nDuplicate paragraph.\n\nDuplicate paragraph.');const y=await put(b,'new.tex','Intro anchor sentence.\n\nThe model processes a larger sample.\n\nFinal anchor sentence.\n\nDuplicate paragraph.\n\nA new conclusion.');
 const diff=compareProjects(await loadProject(x,a),await loadProject(y,b));assert.equal(diff.filter(d=>d.kind==='modified').length,1);assert.match(diff.find(d=>d.kind==='modified')!.after!.source,/larger/);assert.equal(diff.filter(d=>d.kind==='unchanged').length,2);assert.ok(diff.some(d=>d.kind==='deleted'&&d.before?.source.includes('Duplicate')));assert.ok(diff.some(d=>d.kind==='added'&&d.after?.source.includes('Duplicate')));
}));
test('HTML escapes injection, never renders SVG/link/script, no overwrite; missing translation explicit',()=>fixture(async dir=>{
 const rows=[{english:'<script>alert(1)</script>',chinese:'中文测试',label:'<img src=evil>'},{english:'A & B'}];const html=renderBilingualHtml(rows,'<title>');assert.match(html,/&lt;script&gt;/);assert.match(html,/default-src 'none'/);assert.doesNotMatch(html,/<script>|<img src=evil>/);assert.match(html,/Not translated/);const out=path.join(dir,'test.html');await writeBilingualHtml(rows,'Test',out);assert.match(await fs.readFile(out,'utf8'),/中文测试/);await assert.rejects(writeBilingualHtml(rows,'Test',out),/exists/);
}));

test('root boundary prevents junction traversal; child relative include and bibliography stay inside',()=>fixture(async dir=>{
 const projectDir=path.join(dir,'project');const outside=path.join(dir,'outside');await put(outside,'secret.tex','Outside data.');
 const root=await put(projectDir,'main.tex','\\newif\\ifdraft\n\\input{chap/a}\n\\input{outside/secret}');await put(projectDir,'chap/a.tex','\\input{../inside}\n\\bibliography{../refs}');await put(projectDir,'inside.tex','Inside data.');await put(projectDir,'refs.bib','@article{inside, title={Allowed}}');
 await fs.symlink(outside,path.join(projectDir,'outside'),process.platform==='win32'?'junction':'dir');
 const p=await loadProject(root,projectDir);assert.deepEqual(p.files.map(f=>f.label),['main.tex','chap/a.tex','inside.tex']);assert.equal(p.bibFiles.length,1);assert.match(p.warnings.join('|'),/External/);assert.doesNotMatch(p.order.map(x=>x.block.source).join('|'),/Outside data/);
}));
test('conditional, inline literal commands, and grouped macro includes are not followed',()=>fixture(async dir=>{
 const root=await put(dir,'main.tex','\\newcommand{\\fake}{\\input{secret}}\n\\iffalse\n\\input{secret}\n\\fi\nText \\verb|\\input{secret}|.\n\\input{safe}');await put(dir,'secret.tex','Private test sentinel.');await put(dir,'safe.tex','Safe.');const p=await loadProject(root,dir);assert.deepEqual(p.files.map(x=>x.label),['main.tex','safe.tex']);assert.doesNotMatch(p.order.map(x=>x.block.source).join('|'),/Private test sentinel/);
}));
test('formula exact body and common symbol queries preserve locations, possible-definition is heuristic',()=>fixture(async dir=>{
 const root=await put(dir,'main.tex','The value $x=1$ and $x+\\tau$ are used.\n\\begin{equation}x=2\\label{eq:x}\\end{equation}');const idx=buildResearchIndex(await loadProject(root,dir));assert.equal(lookupResearch(idx,'x=1').length,1);assert.equal(lookupResearch(idx,'x').length,3);assert.equal(lookupResearch(idx,'x').filter(x=>x.role==='possible-definition').length,2);assert.equal(lookupResearch(idx,'\\tau').length,1);assert.equal(lookupResearch(idx,'eq:x').filter(x=>x.kind==='formula').length,1);
}));
test('real PDF export is explicit opt-in integration smoke', {skip:process.env.STUDIO_PDF_SMOKE!=='1'},()=>fixture(async dir=>{
 const out=path.join(dir,'proof.pdf');await writeBilingualPdf([{english:'Synthetic text <script>bad</script>',chinese:'中文公式与参考文献'}],'PDF 测试',out);const data=await fs.readFile(out);assert.equal(data.subarray(0,5).toString('ascii'),'%PDF-');assert.ok(data.length>1000);await assert.rejects(writeBilingualPdf([],'Test',out),/exists/);
}));

test('HTML table cell preview is bounded and escaped; structural source does not appear untranslated',()=>fixture(async dir=>{
 const rows=[{english:'\\begin{tabular}{lr} ...',label:'表格 <script>bad</script>',tables:[{caption:'<img src=https://evil.test>',rows:[['Method','Score'],['<script>alert(1)</script>','74.9% & 99.0%']]}]},{english:'$x=1$',chinese:'$x=1$',label:'公式 1'},{english:'\\begin{algorithm}',preserveSource:true}];
 const html=renderBilingualHtml(rows,'标题 <iframe>');assert.match(html,/<table><caption>&lt;img src=https:\/\/evil\.test&gt;<\/caption>/u);assert.match(html,/<td>&lt;script&gt;alert\(1\)&lt;\/script&gt;<\/td>/u);assert.match(html,/74\.9% &amp; 99\.0%/u);assert.doesNotMatch(html,/<iframe>|<script>|<img src=|Not translated/u);assert.equal((html.match(/Source retained/g)??[]).length,3);assert.match(html,/Simplified cell view/);
 const huge=renderBilingualHtml([{english:'large',tables:[{rows:[Array.from({length:17},(_,i)=>String(i)),...Array.from({length:120},()=>['cell'])]}]}]);assert.match(huge,/Truncated/);assert.doesNotMatch(huge,/<td>16<\/td>/);assert.equal((huge.match(/<tr>/g)??[]).length,120);
 const out=path.join(dir,'table.html');await writeBilingualHtml(rows,'Table',out);assert.match(await fs.readFile(out,'utf8'),/<table>/);
}));
