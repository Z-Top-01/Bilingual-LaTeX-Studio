import test from 'node:test';
import assert from 'node:assert/strict';
import {scanMacroCompatibility,validateMacroRule,occurrenceAt,previewMacroOccurrence,deriveMacroEditTargets,validateMacroArgumentEdit,matchingMacroRule} from '../src/core/macroCompatibility';

test('96 generated neutral macro configurations preserve exact repeated invocation shells, optional shape and CRLF',()=>{
 let checked=0;
 for(const arity of [1,2,3,4])for(const optional of [false,true])for(const wrapper of ['mathbf','mathcal','textbf'])for(const eol of ['\n','\r\n'])for(const explicit of [false,true]){
  // In nonoptional variants use explicit to independently exercise newcommand
  // vs DeclareRobustCommand; in optional variants it controls actual [arg].
  const name='neutralalias',decl=optional||!explicit?'newcommand':'DeclareRobustCommand';
  const args=Array.from({length:arity},(_,i)=>`\\${wrapper}{#${i+1}}`),kind=wrapper==='textbf'?'text-format':'math';
  const body=args.join(kind==='math'?'+':' '),defaultValue=kind==='math'?'A':'Default phrase';
  const definition=`\\${decl}{\\${name}}[${arity}]${optional?'['+defaultValue+']':''}{${body}}`;
  const values=Array.from({length:arity},(_,i)=>kind==='math'?String.fromCharCode(97+i):['Alpha phrase','Beta phrase','Gamma phrase','Delta phrase'][i]);
  const required=optional?values.slice(1):values;
  const invoke=`\\${name}${optional&&explicit?'['+values[0]+']':''}${required.map(v=>'{'+v+'}').join('')}`;
  const lines=['\\documentclass{article}',definition,'% synthetic comment \\neutralalias{not a call}','\\begin{document}',`First ${invoke}.`,`Second ${invoke}. % exact suffix`,'\\end{document}'];
  const source=lines.join(eol),scan=scanMacroCompatibility(source),candidate=scan.candidates.find(c=>c.name===name)!;
  assert.ok(candidate&&!candidate.ambiguous,definition);
  assert.equal(candidate.occurrenceCount,2);assert.equal(candidate.suggestedCategory,kind);
  const rule=validateMacroRule(candidate,{category:kind,requiredArgs:arity-(optional?1:0),optionalDefault:optional?defaultValue:undefined,mathTemplate:kind==='math'?candidate.suggestedMathTemplate:undefined,textArgs:kind==='text-format'?candidate.suggestedTextArgs:undefined});
  const second=occurrenceAt(scan,scan.occurrences.filter(o=>o.name===name)[1].start,rule)!;assert.ok(second.complete);assert.equal(previewMacroOccurrence(second,rule).kind,kind==='math'?'math':'text');
  const targets=deriveMacroEditTargets(scan,second,rule);assert.equal(targets.length,arity-(optional&&!explicit?1:0));
  if(targets.length){const target=targets.at(-1)!,replacement=kind==='math'?'z+2':'New phrase';const result=validateMacroArgumentEdit(source,undefined,target,replacement);
   assert.deepEqual(result.edits,[{start:target.start,end:target.end,text:replacement}]);assert.equal(result.result,source.slice(0,target.start)+replacement+source.slice(target.end));
   const rescanned=scanMacroCompatibility(result.result);assert.ok(matchingMacroRule(rescanned.candidates.find(c=>c.name===name)!,rule));
   assert.equal(rescanned.occurrences.filter(o=>o.name===name)[0].source,invoke);
  }
  checked++;
 }
 assert.equal(checked,96);
});
