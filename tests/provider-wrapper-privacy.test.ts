import test from 'node:test';
import assert from 'node:assert/strict';
import {parseSource,modelText} from '../src/core/sourcemap';
import {createProvider,type ProviderConfig} from '../src/core/provider';
import {cacheKey} from '../src/core/cache';
const cfg:ProviderConfig={mode:'openai',baseUrl:'https://example.invalid/v1',model:'synthetic',apiKey:'synthetic',timeoutMs:1000};

test('safe prose wrapper ordinary semantic request masks raw math, citation, and wrapper shell',async()=>{
 const src=String.raw`\documentclass{article}
\newcommand{\sampleword}[1]{\textbf{#1}}
\begin{document}
The \sampleword{gentle example} with $x+7$ and \cite{private-citation-key} remains neutral.
\end{document}`;
 const block=parseSource(src,'file:///synthetic/neutral.tex').find(b=>b.editable&&b.source.includes('gentle example'))!;
 assert.ok(block);assert.ok(block.slots.some(s=>s.text==='gentle example'));
 const input={text:modelText(block),blockId:'synthetic',lockKinds:block.atoms.map(a=>a.kind)};
 assert.ok(input.text.includes('gentle example'));assert.doesNotMatch(input.text,/sampleword|textbf|x\+7|private-citation-key/);
 let calls=0;
 const provider=createProvider(cfg,async(_u,init)=>{
  calls++;const request=JSON.parse(String(init?.body)),wire=JSON.parse(request.messages[1].content);
  assert.doesNotMatch(JSON.stringify(wire),/sampleword|textbf|x\+7|private-citation-key/);
  assert.ok(wire.text.includes('gentle example'));
  const translate=(text:string)=>text.split(/(\[\[LOCK_[A-Za-z0-9_-]+\]\])/g).map(p=>/\[\[LOCK_/.test(p)||!/[A-Za-z]/.test(p)?p:'中性示例').join('');
  const answer=wire.regions?{regions:wire.regions.map((r:any)=>[r.id,translate(r.text)])}:wire.gaps?{segments:wire.gaps.map((g:any)=>[g.id,translate(g.text)])}:{translation:translate(wire.text)};
  return new Response(JSON.stringify({choices:[{message:{content:JSON.stringify(answer)},finish_reason:'stop'}]}));
 });
 const value=await provider.translate(input,new AbortController().signal,{protocol:'single'});
 assert.equal(calls,1);assert.deepEqual(value.match(/\[\[LOCK_[A-Za-z0-9_-]+\]\]/g),input.text.match(/\[\[LOCK_[A-Za-z0-9_-]+\]\]/g));
 assert.equal(cacheKey(cfg,input,input.lockKinds),cacheKey(cfg,{...input,direction:'en-to-zh'},input.lockKinds));
});
