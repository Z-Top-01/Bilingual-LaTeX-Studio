import {test} from 'node:test';
import assert from 'node:assert/strict';
import {hashText} from '../src/core/sourcemap';
import {inverseRevision,revisionFragments,validTerm} from '../src/host/researchState';

test('history restores multiple exact local edits including adjacent deletions',()=>{
  const before='abcde fgh ijk',after='ade fg IJ';
  const edits=[{start:1,end:2,text:''},{start:2,end:3,text:''},{start:7,end:9,text:'g'},{start:10,end:13,text:'IJ'}];
  // Construct expected after programmatically from the original, never trust the proposed after.
  let current=before;for(const e of edits.slice().reverse())current=current.slice(0,e.start)+e.text+current.slice(e.end);
  const record={id:'r',uri:'file:///demo.tex',blockId:'p',summary:'synthetic',at:0,beforeHash:hashText(before),afterHash:hashText(current),fragments:revisionFragments(before,edits)};
  const restored=inverseRevision(current,record);assert.equal(restored.result,before);assert.ok(restored.edits.every((e,i)=>!i||restored.edits[i-1].end<e.start));
  assert.throws(()=>inverseRevision(current+' newer edit',record),/继续修改/);
  assert.throws(()=>inverseRevision(current,{...record,beforeHash:hashText(after)}),/完整性/);
});
test('private glossary rejects unsafe keys or control characters',()=>{
  assert.equal(validTerm('KV cache','KV 缓存'),true);
  assert.equal(validTerm('__proto__','x'),false);
  assert.equal(validTerm('constructor','x'),false);
  assert.equal(validTerm('term','foo\nbar'),false);
});
