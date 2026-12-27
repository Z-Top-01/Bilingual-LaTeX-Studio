import test from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
import {MacroEditDraftStore,type MacroEditDraft} from '../src/host/macroEditDraftStore';

const a='a'.repeat(64),b='b'.repeat(64),c='c'.repeat(64),d='d'.repeat(64),e='e'.repeat(64),f='f'.repeat(64);
const draft:MacroEditDraft={targetKey:a,sourceHash:b,occurrenceHash:c,targetHash:d,ruleFingerprint:e,ruleName:'sampleword',argumentIndex:1,text:'手动草稿',mode:'chinese'};
test('macro draft persistence, exact conflict binding, stale CAS and explicit discard',async()=>{
 const root=await fs.mkdtemp(path.join(os.tmpdir(),'bls-macro-drafts-'));
 try{
  const s=new MacroEditDraftStore(root),reopened=new MacroEditDraftStore(root);
  assert.equal((await s.load(e,f)).revision,0);
  await s.save(e,f,0,draft);
  assert.deepEqual((await reopened.load(e,f)).drafts,[draft]);
  assert.equal((await reopened.load(f,e)).drafts.length,0);
  await assert.rejects(reopened.save(e,f,1,{...draft,targetHash:f}),/changed/);
  await assert.rejects(reopened.save(e,f,1,{...draft,sourceHash:f}),/changed/);
  assert.deepEqual((await s.load(e,f)).drafts,[draft]);
  const r=await Promise.allSettled([s.save(e,f,1,{...draft,text:'修改一'}),reopened.save(e,f,1,{...draft,text:'修改二'})]);
  assert.equal(r.filter(x=>x.status==='fulfilled').length,1);
  assert.equal(r.filter(x=>x.status==='rejected').length,1);
  await reopened.discard(e,f,2,a);
  assert.deepEqual(await s.load(e,f),{revision:3,drafts:[]});
 }finally{await fs.rm(root,{recursive:true,force:true});}
});
