import test from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
import {scanMacroCompatibility,type MacroCandidate,type MacroRuleSpec} from '../src/core/macroCompatibility';
import {MacroRuleStore,macroScopeHash} from '../src/host/macroRuleStore';
import {translateMacroPreview} from '../src/host/macroPreviewTranslation';

const source=String.raw`\newcommand{\sampleword}[1]{\emph{#1}}
\begin{document}
A \sampleword{simple phrase}.
\end{document}`;
const candidate=()=>scanMacroCompatibility(source).candidates.find(c=>c.name==='sampleword')!;
const spec:MacroRuleSpec={category:'text-format',requiredArgs:1,textArgs:[1]};
const a=macroScopeHash('synthetic-a'),b=macroScopeHash('synthetic-b');
async function fixture(fn:(root:string)=>Promise<void>){const root=await fs.mkdtemp(path.join(os.tmpdir(),'bls-rule-'));try{await fn(root);}finally{await fs.rm(root,{recursive:true,force:true});}}
test('explicit rule persists, project isolation, stale declaration, disable and undo',()=>fixture(async root=>{
 const s=new MacroRuleStore(root),c=candidate();assert.ok(c);
 assert.equal((await s.load(a)).revision,0);
 const one=await s.confirm(a,0,c,spec);assert.equal(one.revision,1);
 const reopened=new MacroRuleStore(root);assert.equal((await reopened.activeRules(a,[c])).length,1);assert.equal((await reopened.activeRules(b,[c])).length,0);
 const changed={...c,fingerprint:'f'.repeat(64)};
 assert.equal((await reopened.list(a,[changed]))[0].state,'stale');
 const two=await reopened.setEnabled(a,1,c.name,false);assert.equal(two.revision,2);assert.equal((await s.list(a,[c]))[0].state,'disabled');
 const three=await s.undo(a,2,c.name);assert.equal(three.revision,3);assert.equal((await reopened.list(a,[c]))[0].state,'active');
 const bytes=await fs.readFile(path.join(s.directory,a,'000001.json'),'utf8');assert.ok(!bytes.includes('simple phrase'));assert.ok(!bytes.includes('declaration'));assert.ok(!bytes.includes('synthetic-a'));
}));
test('concurrent same-revision confirmations cannot overwrite each other and corrupt journal is untouched',()=>fixture(async root=>{
 const s=new MacroRuleStore(root),s2=new MacroRuleStore(root),c=candidate();
 const results=await Promise.allSettled([s.confirm(a,0,c,spec),s2.confirm(a,0,c,spec)]);
 assert.equal(results.filter(x=>x.status==='fulfilled').length,1);
 assert.equal(results.filter(x=>x.status==='rejected'&&(x.reason as {code?:string}).code==='MACRO_RULE_STALE').length,1);
 const file=path.join(s.directory,a,'000001.json');await fs.writeFile(file,'bad json');
 await assert.rejects(s.confirm(a,1,c,spec),/Invalid macro/);assert.equal(await fs.readFile(file,'utf8'),'bad json');
}));
test('explicit preview uses only approved plain argument, cache callback, and rejects late changes',()=>fixture(async root=>{
 const s=new MacroRuleStore(root),c=candidate();await s.confirm(a,0,c,spec);
 let target={candidate:c,argument:'simple phrase',argumentIndex:1,sourceHash:'a'.repeat(64)};
 let requests=0;const cache=new Map<string,string>();
 const translate=async(input:{text:string;key:string;validate:(v:string)=>boolean})=>{
  let value=cache.get(input.key);if(value)return value;requests++;assert.equal(input.text,'simple phrase');value='简单词组';assert.ok(input.validate(value));cache.set(input.key,value);return value;
 };
 const req={explicit:true as const,scopeHash:a,expectedRevision:1};
 assert.equal(requests,0);
 assert.equal(await translateMacroPreview(req,s,()=>target,translate),'简单词组');
 assert.equal(await translateMacroPreview(req,s,()=>target,translate),'简单词组');
 assert.equal(requests,1);
 for(const unsafe of ['x=5',String.raw`\frac{x}{y}`,'https://example.invalid','[LOCK_a1]']){
  const prev=target;target={...target,argument:unsafe};
  await assert.rejects(translateMacroPreview(req,s,()=>target,translate),/approved plain/);
  target=prev;
 }
 assert.equal(requests,1);
 await assert.rejects(translateMacroPreview(req,s,()=>target,async()=>{target={...target,sourceHash:'b'.repeat(64)};return '简单词组';}),/changed/);
 await s.setEnabled(a,1,c.name,false);
 await assert.rejects(translateMacroPreview({...req,expectedRevision:2},s,()=>target,translate),/approved plain/);
 assert.equal(requests,1);
}));
