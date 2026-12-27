import test from 'node:test';
import assert from 'node:assert/strict';
import {scanMacroCompatibility,deriveMacroEditTargets,occurrenceAt,validateMacroRule} from '../src/core/macroCompatibility';
import {buildSmartMacroSignature,supportsSmartMacroDecision,verifySmartMacroDecision,validateSmartMacroItems,validateSmartMacroDecisions,type SmartMacroDecision} from '../src/core/smartMacro';
import {createProvider,type ProviderConfig,ProviderError} from '../src/core/provider';
const source=String.raw`\documentclass{article}
\newcommand{\privateAlias}[1]{\textbf{\textit{#1}}}
\begin{document}
\privateAlias{Private invocation prose}
\end{document}`;
const scan=scanMacroCompatibility(source),candidate=scan.candidates.find(c=>c.name==='privateAlias')!,signature=buildSmartMacroSignature(candidate)!,items=[{id:'m0',signature}];
const decision:SmartMacroDecision={id:'m0',category:'text-format',arguments:[{index:1,role:'text',format:'bold'}],confidence:'high'};
const cfg:ProviderConfig={mode:'openai',baseUrl:'https://example.invalid/v1',model:'synthetic',apiKey:'synthetic-key',timeoutMs:1000,glossary:{Secret:'private glossary'},styleRules:['private style']};
const signal=()=>new AbortController().signal;
const envelope=(answer:unknown)=>new Response(JSON.stringify({choices:[{message:{content:JSON.stringify(answer)},finish_reason:'stop'}]}));
test('strict structural signature excludes names, fingerprint, invocation, literal and numeric content; non-auto nested typography locally proven',()=>{
 assert.ok(candidate.defined&&!candidate.ambiguous);assert.ok(!candidate.suggestedCategory);assert.ok(signature);assert.ok(supportsSmartMacroDecision(candidate,signature));
 assert.deepEqual(signature,{version:1,requiredArgs:1,optional:false,tokens:[{kind:'format-bold'},{kind:'group-open'},{kind:'format-italic'},{kind:'group-open'},{kind:'argument',index:1},{kind:'group-close'},{kind:'group-close'}]});
 const raw=JSON.stringify(items);assert.doesNotMatch(raw,/Private|privateAlias|fingerprint|invocation|textbf|textit/);
 const literal=scanMacroCompatibility(String.raw`\newcommand{\hiddenExample}[1]{Secret42 \textbf{#1}}`).candidates.find(c=>c.name==='hiddenExample')!;
 const sanitized=buildSmartMacroSignature(literal);if(sanitized){assert.doesNotMatch(JSON.stringify(sanitized),/Secret|42|hiddenExample/);assert.equal(verifySmartMacroDecision(literal,sanitized,decision),undefined);assert.equal(supportsSmartMacroDecision(literal,sanitized),false);}
 const spec=verifySmartMacroDecision(candidate,signature,decision);assert.deepEqual(spec,{category:'text-format',requiredArgs:1,textArgs:[1]});
 const rule=validateMacroRule(candidate,spec!);const occ=occurrenceAt(scan,scan.occurrences.find(o=>o.name===candidate.name)!.start,rule)!;
 assert.deepEqual(deriveMacroEditTargets(scan,occ,rule),[]);
});
test('unsafe, undefined, ambiguous, unknown controls, dynamic paths and oversized declarations fail closed',()=>{
 for(const body of [String.raw`\input{private/path}`,String.raw`\unknownControl{#1}`,String.raw`\csname private#1\endcsname`,String.raw`\textbf{#1}% private comment`,'x'.repeat(500)]){
  const c=scanMacroCompatibility(String.raw`\newcommand{\neutralAlias}[1]{`+body+'}').candidates.find(c=>c.name==='neutralAlias');
  if(c)assert.equal(buildSmartMacroSignature(c),undefined);
 }
 assert.equal(buildSmartMacroSignature({...candidate,defined:false}),undefined);assert.equal(supportsSmartMacroDecision({...candidate,defined:false},signature),false);assert.equal(supportsSmartMacroDecision(candidate,{...signature,tokens:[{kind:"literal"}]}),false);
 assert.equal(buildSmartMacroSignature({...candidate,ambiguous:true}),undefined);
 assert.equal(verifySmartMacroDecision(candidate,signature,{...decision,confidence:'uncertain'}),undefined);
 assert.equal(verifySmartMacroDecision(candidate,signature,{...decision,arguments:[{index:1,role:'text',format:'italic'}]}),undefined);
 assert.equal(verifySmartMacroDecision(candidate,signature,{...decision,category:'math'}),undefined);
 assert.equal(verifySmartMacroDecision({...candidate,declaration:candidate.declaration!.replace('textit','texttt')},signature,decision),undefined);
});
test('strict response and request shape rejects injection, missing/duplicate/unknown ids, index/format mismatch',()=>{
 assert.deepEqual(validateSmartMacroItems(items),items);assert.deepEqual(validateSmartMacroDecisions({decisions:[decision]},items),[decision]);
 for(const invalid of [[{...items[0],source:'private'}],[{id:'privateAlias',signature}],[{id:'m0',signature:{...signature,tokens:[{kind:'literal',text:'private'}]}}],[{id:'m0',signature:{...signature,tokens:[{kind:'argument',index:2}]}}]]){
  assert.throws(()=>validateSmartMacroItems(invalid));
 }
 for(const invalid of [{decisions:[]},{decisions:[decision,decision]},{decisions:[{...decision,id:'m1'}]},{decisions:[{...decision,template:'\\input{x}'}]},{decisions:[{...decision,arguments:[{index:2,role:'text',format:'bold'}]}]},{decisions:[{...decision,arguments:[{index:1,role:'math',format:'bold'}]}]}]){
  assert.throws(()=>validateSmartMacroDecisions(invalid,items));
 }
});
test('OpenAI compatible smart classification sends structural DTO only, consent and usage, 429/cancel no retry',async()=>{
 let calls=0,authorized=0,mode='ok';const events:any[]=[];
 const p=createProvider(cfg,async(_url,init)=>{calls++;const body=JSON.parse(String(init?.body));assert.match(body.messages[0].content,/JSON/);const payload=JSON.parse(body.messages[1].content);assert.deepEqual(payload,{items});assert.doesNotMatch(JSON.stringify(payload),/private|glossary|style/iu);
  if(mode==='429')return new Response('',{status:429,headers:{'Retry-After':'2'}});
  if(mode==='invalid')return envelope({decisions:[{...decision,template:'\\input{x}'}]});
  return envelope({decisions:[decision]});
 },e=>{events.push(e)},async()=>{authorized++;});
 assert.deepEqual(await p.classifyMacroStructures!(items,signal()),[decision]);assert.equal(calls,1);assert.equal(authorized,1);assert.ok(events.every(e=>e.phase==='macro-compatibility'));
 mode='429';await assert.rejects(p.classifyMacroStructures!(items,signal()),e=>e instanceof ProviderError&&e.status===429);assert.equal(calls,2);
 mode='invalid';await assert.rejects(p.classifyMacroStructures!(items,signal()),e=>e instanceof ProviderError&&e.code==='SCHEMA');assert.equal(calls,3);
 const aborted=new AbortController();aborted.abort();await assert.rejects(p.classifyMacroStructures!(items,aborted.signal));assert.equal(calls,3);
});
test('built-in Mock recognizes only known structural fixture, unknown rejects',async()=>{
 const p=createProvider({...cfg,mode:'mock'});
 assert.deepEqual(await p.classifyMacroStructures!(items,signal()),[decision]);
 const other={id:'m0',signature:{...signature,tokens:[{kind:'literal' as const}]}};
 const [unknown]=await p.classifyMacroStructures!([other],signal());assert.equal(unknown.category,'reject');assert.equal(unknown.confidence,'uncertain');
});
test('real loopback HTTP structural classification never includes glossary or source, validates exact batch IDs',async()=>{
 const http=await import('node:http');let calls=0;
 const server=http.createServer(async(req,res)=>{
  try{let body='';for await(const chunk of req)body+=chunk;calls++;
   const parsed=JSON.parse(body),payload=JSON.parse(parsed.messages[1].content);
   assert.deepEqual(payload,{items});assert.doesNotMatch(JSON.stringify(payload),/privateAlias|private glossary|Private invocation|private style/);
   res.writeHead(200,{'Content-Type':'application/json'});res.end(JSON.stringify({choices:[{message:{content:JSON.stringify({decisions:[decision]})},finish_reason:'stop'}]}));
  }catch{res.writeHead(400);res.end('{}');}
 });
 await new Promise<void>((resolve,reject)=>{server.once('error',reject);server.listen(0,'127.0.0.1',resolve);});
 try{const addr=server.address();if(!addr||typeof addr==='string')throw Error('loopback not ready');
  const p=createProvider({...cfg,baseUrl:'http://127.0.0.1:'+addr.port+'/v1',apiKey:''});
  assert.deepEqual(await p.classifyMacroStructures!(items,signal()),[decision]);assert.equal(calls,1);
  await assert.rejects(p.classifyMacroStructures!([...items,...items],signal()));assert.equal(calls,1);
 }finally{await new Promise<void>(r=>server.close(()=>r()));}
});
