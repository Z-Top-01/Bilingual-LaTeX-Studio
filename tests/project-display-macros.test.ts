import test from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
import {loadProject} from '../src/core/project';
import {projectDisplayMacros} from '../src/core/macros';
import {parseSource} from '../src/core/sourcemap';
import {sourceMapHash} from '../src/host/draftIdentity';

test('explicit project preview inherits only safe preamble aliases, preserving canonical child map',async()=>{
 const root=await fs.mkdtemp(path.join(os.tmpdir(),'bls-display-'));try{
 const main=path.join(root,'main.tex'),child=path.join(root,'child.tex'),defs=path.join(root,'defs.tex');
 await fs.writeFile(main,String.raw`\documentclass{article}
\input{defs}
\begin{document}
\input{child}
\end{document}`);
 await fs.writeFile(defs,String.raw`\newcommand{\mathalias}{\mathbf{A}}
\newcommand{\vectalias}[1]{\mathbf{#1}}`);
 const source=String.raw`An example $\mathalias+\vectalias{x}$ remains unchanged.`;
 await fs.writeFile(child,source);
 const project=await loadProject(main,root),file=project.files.find(f=>f.path===child)!;
 assert.ok(file);const inherited=project.displayMacrosByUri?.[file.uri];
 assert.ok(inherited?.mathalias);assert.equal(projectDisplayMacros(String.raw`\mathalias`,inherited,true),String.raw`{\mathbf{A}}`);
 assert.equal(projectDisplayMacros(String.raw`\vectalias{x}`,inherited,true),String.raw`{\mathbf{x}}`);
 assert.deepEqual(file.blocks.map(sourceMapHash),parseSource(source,file.uri).map(sourceMapHash));
 assert.deepEqual(file.blocks.map(b=>b.displayMacros),parseSource(source,file.uri).map(b=>b.displayMacros));
 assert.ok(project.preambleDependencies?.length);
 const refreshed=await loadProject(main,root,{readBuffer:p=>p===defs?String.raw`\newcommand{\mathalias}{\mathbf{B}}`:undefined});
 assert.equal(projectDisplayMacros(String.raw`\mathalias`,refreshed.displayMacrosByUri?.[file.uri],true),String.raw`{\mathbf{B}}`);
 await fs.writeFile(child,source+'\n'+String.raw`\renewcommand{\mathalias}{\mathbf{C}}`);
 const conflicting=await loadProject(main,root);
 assert.equal(conflicting.displayMacrosByUri?.[file.uri]?.mathalias,undefined);
 }finally{await fs.rm(root,{recursive:true,force:true});}
});
test('missing, outside, dynamic and cyclic preamble inputs do not inherit aliases',async()=>{
 const root=await fs.mkdtemp(path.join(os.tmpdir(),'bls-display-'));try{
 const main=path.join(root,'main.tex');
 await fs.writeFile(path.join(root,'child.tex'),String.raw`Example $\mathalias$.`);
 await fs.writeFile(path.join(root,'cycle.tex'),String.raw`\input{cycle}`);
 for(const input of [String.raw`\input{missing}`,String.raw`\input{../outside}`,String.raw`\input\dynamic`,String.raw`\input{cycle}`]){
 await fs.writeFile(main,String.raw`\documentclass{article}
\newcommand{\mathalias}{\mathbf{A}}
`+input+String.raw`
\begin{document}
\input{child}
\end{document}`);
 const project=await loadProject(main,root);
 assert.equal(Object.keys(project.displayMacrosByUri??{}).length,0);
 }
 }finally{await fs.rm(root,{recursive:true,force:true});}
});
