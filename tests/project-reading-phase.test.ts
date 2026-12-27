import test from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
import {fileURLToPath} from 'node:url';
import {loadProject} from '../src/core/project';
import {modelText} from '../src/core/sourcemap';
const name=(uri:string)=>path.basename(fileURLToPath(uri));
test('literal preamble-only graph is separate from body order; dual-use and nested body files survive',async()=>{
 const root=await fs.mkdtemp(path.join(os.tmpdir(),'bls-project-phases-'));
 try{
  const write=(filename:string,text:string)=>fs.writeFile(path.join(root,filename),text);
  await write('main.tex',String.raw`\documentclass{article}
\input{only}
\input{dual}
\title{Visible root title}
\begin{document}
Visible root body before.

\input{dual}

\input{body}

Visible root body after.
\end{document}
\input{post}`);
  await write('only.tex',String.raw`\newcommand{\namedexample}{\mathbf{X}}
\title{Recognized preamble title}
\author{Sample Author}

Arbitrary preamble prose.

\input{nestedonly}`);
  await write('nestedonly.tex','Nested preamble prose.');
  await write('dual.tex',String.raw`Dual use prose.

\input{dualnested}`);
  await write('dualnested.tex','Nested dual use body.');
  await write('body.tex',String.raw`Body child prose.

\input{bodychild}`);
  await write('bodychild.tex','Body grandchild.');
  await write('post.tex','Nonreading postamble include.');
  const p=await loadProject(path.join(root,'main.tex'),root),only=(p.preambleOnly??[]).map(name).sort();
  assert.deepEqual(only,['nestedonly.tex','only.tex']);
  assert.ok(p.preambleDependencies?.map(name).includes('dual.tex'));
  assert.ok(p.preambleDependencies?.map(name).includes('dualnested.tex'));
  assert.ok(!p.files.some(f=>f.label==='post.tex'));
  assert.equal(p.files.filter(f=>f.label==='dual.tex').length,1);
  assert.ok(p.files.find(f=>f.label==='only.tex')?.blocks.some(b=>b.presentation?.role==='title'));
  assert.ok(p.files.find(f=>f.label==='only.tex')?.blocks.some(b=>b.presentation?.role==='author'));
  const reading=p.order.filter(o=>o.block.editable).map(o=>[name(o.uri),modelText(o.block)]);
  const before=reading.findIndex(([,t])=>t.includes('Visible root body before')),dual=reading.findIndex(([f])=>f==='dual.tex'),nested=reading.findIndex(([f])=>f==='dualnested.tex'),body=reading.findIndex(([f])=>f==='body.tex'),after=reading.findIndex(([,t])=>t.includes('Visible root body after'));
  assert.ok(before>=0&&before<dual&&dual<nested&&nested<body&&body<after,JSON.stringify(reading));
  assert.equal(reading.filter(([f])=>f==='dual.tex').length,1);
  assert.ok(reading.some(([f])=>f==='bodychild.tex'));
 }finally{await fs.rm(root,{recursive:true,force:true});}
});
test('explicit fragment root without document environment keeps body inclusion semantics',async()=>{
 const root=await fs.mkdtemp(path.join(os.tmpdir(),'bls-project-fragment-'));
 try{
  await fs.writeFile(path.join(root,'main.tex'),String.raw`Fragment body.

\input{child}`);
  await fs.writeFile(path.join(root,'child.tex'),'Child body.');
  const p=await loadProject(path.join(root,'main.tex'),root);
  assert.deepEqual(p.preambleOnly,[]);
  assert.ok(p.order.some(o=>name(o.uri)==='child.tex'&&o.block.editable));
 }finally{await fs.rm(root,{recursive:true,force:true});}
});
