import {test} from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import {storedDirection} from "../src/core/direction";
import {parseSource,hashText,modelText} from "../src/core/sourcemap";
import {validateRevision} from "../src/core/safety";
import {validateInlineRevision,validateExplicitRichEdit} from "../src/core/inlineEdit";
import {validateInsertParagraph,validateInsertRichParagraph} from "../src/core/structure";
import {bindDraft,intactDraft,matchesBase,matchesResearch,researchBinding,bindCommitted,matchesCommitted} from "../src/host/draftIdentity";
import {LocalStore,type StoredDraft,type CommittedTranslation} from "../src/host/store";

const uri="file:///neutral-chinese.tex";
test("Chinese and mixed scientific prose maps exactly, locks data/math/refs and safely revises original Han text",()=>{
 const source="\\section{研究概述}\r\n\r\n本模型采用 KV 缓存，时延为 35 ms，准确率为 95\\%，参见\\cite{demo}。公式 $x^2$ 保持不变。\r\n\r\n后续实验继续分析。";
 const b=parseSource(source,uri).find(x=>x.kind==="paragraph"&&x.source.includes("35"))!;
 assert.ok(b.editable);assert.ok(b.slots.some(s=>s.text.includes("本模型")));
 const slot=b.slots.find(s=>s.text.includes("保持不变"))!;
 const patch=validateRevision(source,b,[{slotId:slot.id,expectedOldText:"保持不变",replacement:"保持稳定"}]);
 assert.equal(patch.result,source.replace("保持不变","保持稳定"));
 const after=parseSource(patch.result,uri).find(x=>x.kind==="paragraph"&&x.source.includes("35"))!;
 assert.deepEqual(after.atoms.map(a=>[a.kind,a.text]),b.atoms.map(a=>[a.kind,a.text]));
 assert.ok(b.atoms.some(a=>a.kind==="number"&&a.text==="35 ms"));
 assert.ok(b.atoms.some(a=>a.kind==="number"&&a.text==="95\\%"));
 assert.ok(b.atoms.some(a=>a.kind==="math"&&a.text==="$x^2$"));
 assert.ok(b.atoms.some(a=>a.kind==="command"&&a.text==="\\cite{demo}"));
 for(const replacement of ["保持 99","保持 $y$","\\input{bad}","改动%注释","换行\n新句"]){
  assert.throws(()=>validateRevision(source,b,[{slotId:slot.id,expectedOldText:"保持不变",replacement}]));
 }
 const numeric=b.atoms.find(a=>a.kind==="number"&&a.text==="35 ms")!;
 const explicit=validateInlineRevision(source,b,[],[{id:numeric.id,text:"40 ms"}]);
 assert.equal(explicit.result,source.replace("35 ms","40 ms"));
});
test("reverse insertion requires actual editable Han prose and preserves original CRLF and locks",()=>{
 const source="第一段采用 KV 模型。\r\n\r\n第二段继续验证。";
 const b=parseSource(source,uri)[0];
 const plain=validateInsertParagraph(source,b,"新增段落描述 GPU 服务。","zh-to-en");
 assert.equal(plain.result,"第一段采用 KV 模型。\r\n\r\n新增段落描述 GPU 服务。\r\n\r\n第二段继续验证。");
 assert.throws(()=>validateInsertParagraph(source,b,"普通英文插入。")); // legacy English source guard
 for(const value of ["English only.","GPU。","中文 25 次。","中文$y$。","中文\\label{r}。","中文%注释","中文한글。","中文日本語かな。"]){
  assert.throws(()=>validateInsertParagraph(source,b,value,"zh-to-en"),value);
 }
 const rich=validateInsertRichParagraph(source,b,"加入数值 42 和公式 $x$，引用\\cite{demo}。","zh-to-en");
 assert.equal(rich.result,source.replace("\r\n\r\n","\r\n\r\n加入数值 42 和公式 $x$，引用\\cite{demo}。\r\n\r\n"));
 for(const bad of ["English only $\\text{中文}$.", "中文\\label{r}。","中文%注释","中文\\input{file}","中文\n\n第二段"]){
  assert.throws(()=>validateInsertRichParagraph(source,b,bad,"zh-to-en"),bad);
 }
 const amended=validateExplicitRichEdit(source,b,"第一段采用更稳定的 KV 模型。");
 assert.equal(amended.result,source.replace("采用 KV","采用更稳定的 KV"));
});
test("direction-bound drafts and committed translations preserve exact v1 hash but never cross-bind",()=>{
 const source="中文说明 $x$。",b=parseSource(source,uri)[0];
 const base:StoredDraft={uri,id:b.id,kind:b.kind,source,sourceStart:b.start,sourceEnd:b.end,baseHash:b.rawHash,baseDocumentHash:hashText(source),baseChinese:modelText(b),text:"draft",revision:1,savedAt:1,operationType:"revise"};
 const old={...base};bindDraft(old,b);
 const tagged:StoredDraft={...base,direction:"en-to-zh"};bindDraft(tagged,b);assert.equal(tagged.targetHash,old.targetHash);
 const legacyHash=hashText(JSON.stringify(["draft-v1",old.uri,old.id,old.kind,old.sourceStart,old.sourceEnd,old.baseHash,old.baseDocumentHash,old.mapHash,old.operationType,old.formulaId,old.tableId,old.cellId,old.atomEdits,old.explicitRichSource,old.revision,old.baseChinese,old.text]));
 assert.equal(old.targetHash,legacyHash);
 const reverse:StoredDraft={...base,direction:"zh-to-en"};bindDraft(reverse,b);
 assert.notEqual(reverse.targetHash,old.targetHash);
 assert.ok(intactDraft(reverse));assert.equal(matchesBase(reverse,b),false);assert.ok(matchesBase(reverse,b,"zh-to-en"));
 assert.equal(matchesBase(old,b,"zh-to-en"),false);assert.equal(intactDraft({...reverse,direction:"en-to-zh"}),false);
 assert.equal(intactDraft({...old,direction:"zh-to-en"}),false);
 const p:NonNullable<StoredDraft["preparedResearch"]>={id:"op",summary:"neutral",baseHash:b.rawHash,documentHash:hashText(source),start:b.start,end:b.end,changes:[]};
 reverse.preparedResearch=p;p.binding=researchBinding(reverse,b);
 assert.ok(matchesResearch(reverse,b,p.documentHash,"zh-to-en"));assert.equal(matchesResearch(reverse,b,p.documentHash),false);
 const committed:CommittedTranslation={uri,hash:b.rawHash,start:b.start,end:b.end,documentHash:hashText(source),chinese:modelText(b),at:1};
 bindCommitted(committed,b);
 const oldMarker=hashText(JSON.stringify(["marker-sequence-v1",modelText(b).match(/\[\[LOCK_[A-Za-z0-9_-]+\]\]/g)??[]]));assert.equal(committed.markerHash,oldMarker);
 const translated:CommittedTranslation={...committed,direction:"zh-to-en"};bindCommitted(translated,b);
 assert.ok(matchesCommitted(translated,b,"zh-to-en"));assert.equal(matchesCommitted(translated,b),false);
 assert.equal(matchesCommitted({...translated,direction:"en-to-zh"},b),false);assert.equal(matchesCommitted(committed,b,"zh-to-en"),false);
 assert.equal(storedDirection(undefined),"en-to-zh");assert.equal(storedDirection("unknown"),undefined);
});
test("direction preferences and opposite drafts persist independently, old unmarked stores recover",async()=>{
 const dir=await fs.mkdtemp(path.join(os.tmpdir(),"bls-direction-store-"));
 const source="Plain source.",b=parseSource(source,uri)[0];
 const draft:StoredDraft={uri,id:b.id,kind:b.kind,source,sourceStart:b.start,sourceEnd:b.end,baseHash:b.rawHash,baseChinese:"原文",text:"旧草稿",revision:1,savedAt:1};
 try{
  const store=new LocalStore(dir);await store.load();store.putDraft(draft);
  store.putDraft({...draft,direction:"zh-to-en",text:"Reverse draft"});
  store.setDocumentDirection(uri,"zh-to-en",true);await store.save();
  const next=new LocalStore(dir);await next.load();
  assert.equal(next.draft(uri,b.id)?.text,"旧草稿");assert.equal(next.draft(uri,b.id,"zh-to-en")?.text,"Reverse draft");
  assert.deepEqual(next.documentDirection(uri),{direction:"zh-to-en",cacheOnlyUntilSync:true});
  next.deleteDraft(uri,b.id,"zh-to-en");assert.equal(next.draft(uri,b.id,"zh-to-en"),undefined);assert.ok(next.draft(uri,b.id));
  next.setDocumentDirection(uri,"zh-to-en",false);assert.deepEqual(next.documentDirection(uri),{direction:"zh-to-en",cacheOnlyUntilSync:false});
  next.data.documentDirections=JSON.parse('{"bad":{"direction":"bad","cacheOnlyUntilSync":true},"__proto__":{"direction":"zh-to-en","cacheOnlyUntilSync":false}}');
  assert.equal(next.documentDirection("bad"),undefined);assert.equal(next.documentDirection("constructor"),undefined);
  next.setDocumentDirection("__proto__","en-to-zh",true);assert.deepEqual(next.documentDirection("__proto__"),{direction:"en-to-zh",cacheOnlyUntilSync:true});
 }finally{await fs.rm(dir,{recursive:true,force:true});}
});

test("fullwidth percent joins the exact number atom, never becomes generated prose",()=>{
 const s="中文准确率为35％，另有９５％样本。";
 const b=parseSource(s,uri)[0];
 assert.deepEqual(b.atoms.filter(a=>a.kind==="number").map(a=>a.text),["35％","９５％"]);
 const slot=b.slots.find(x=>x.text.includes("准确率"))!;
 assert.throws(()=>validateRevision(s,b,[{slotId:slot.id,expectedOldText:"准确率",replacement:"准确率％"}]));
 const n=b.atoms.find(a=>a.text==="35％")!;
 assert.equal(validateInlineRevision(s,b,[],[{id:n.id,text:"40%"}]).result,s.replace("35％","40％"));
 const ordinary="英文示例 35\\%。";
 const old=parseSource(ordinary,uri)[0];assert.ok(old.atoms.some(a=>a.text==="35\\%"&&a.kind==="number"));
});
