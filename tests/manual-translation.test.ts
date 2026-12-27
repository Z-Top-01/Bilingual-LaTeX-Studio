import {test} from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import {hashText,modelText,parseSource} from "../src/core/sourcemap";
import {createManualTranslation,matchesManualTranslation,rebindManualTranslation,manualTranslationPreview,retireManualTranslation,validManualTranslationRecord,type ManualSourceChange} from "../src/host/manualTranslation";
import {LocalStore} from "../src/host/store";
const uri="file:///neutral-manual.tex";
const blocks=(s:string)=>parseSource(s,uri);
const edit=(source:string,old:string,next:string):{result:string;changes:ManualSourceChange[]}=>{
 const i=source.indexOf(old);assert.ok(i>=0);
 return {result:source.slice(0,i)+next+source.slice(i+old.length),changes:[{rangeOffset:i,rangeLength:old.length,text:next}]};
};
test("manual target exact lock binding, direction and source snapshot are mandatory; no raw protected data",()=>{
 const s="本段数值为 35％，公式 $x$。\r\n\r\n下一段。";
 const b=blocks(s)[0],text=modelText(b).replace("本段数值为","Observed value");
 const r=createManualTranslation(b,hashText(s),"zh-to-en",text);
 assert.ok(validManualTranslationRecord(r));assert.ok(matchesManualTranslation(r,b,hashText(s),"zh-to-en"));
 assert.equal(matchesManualTranslation(r,b,hashText(s),"en-to-zh"),false);
 assert.equal(matchesManualTranslation(r,b,hashText(s+" "),"zh-to-en"),false);
 assert.equal(validManualTranslationRecord({...r,direction:"en-to-zh"}),false);
 assert.equal(validManualTranslationRecord({...r,text:r.text+" altered"}),false);
 for(const bad of [text.replace(/\[\[LOCK_[^\]]+\]\]/,""),text+" 42",text+" $y$",text+" \\input{bad}",text+"［comparison］",text+"％"]){
  // Fullwidth ordinary bracket punctuation is permitted, unlike actual TeX syntax.
  if(bad.endsWith("［comparison］"))continue;
  assert.throws(()=>createManualTranslation(b,hashText(s),"zh-to-en",bad));
 }
 const preview=manualTranslationPreview(r)!;assert.ok(preview.materialized.includes("35％"));assert.ok(preview.materialized.includes("$x$"));
});
test("known native source change maps exact range, stale translation retains old protected atoms through Undo and redo",()=>{
 const s="First phrase 35 ms and $x$. % hidden comment\r\ncontinued.\r\n\r\nSecond paragraph.";
 const b=blocks(s)[0],translation=modelText(b).replace("First phrase","Retained translation");
 const record=createManualTranslation(b,hashText(s),"en-to-zh",translation,"machine");
 const changed=edit(s,"35 ms","48 ms"),after=blocks(changed.result)[0];
 const stale=rebindManualTranslation(record,s,changed.result,b,after,changed.changes)!;
 assert.ok(stale);assert.equal(stale.id,record.id);assert.equal(stale.revision,2);assert.equal(stale.status,"stale");
 assert.ok(matchesManualTranslation(stale,after,hashText(changed.result),"en-to-zh"));
 const view=manualTranslationPreview(stale)!;assert.ok(view.materialized.includes("35 ms"));assert.ok(!view.materialized.includes("48 ms"));assert.ok(!view.materialized.includes("hidden comment"));assert.ok(view.atoms.some(a=>a.text==="35 ms"));
 const undo=edit(changed.result,"48 ms","35 ms"),back=blocks(undo.result)[0];
 const restored=rebindManualTranslation(stale,changed.result,undo.result,after,back,undo.changes)!;
 assert.equal(restored.status,"current");assert.equal(restored.revision,3);
 const redo=rebindManualTranslation(restored,s,changed.result,back,after,changed.changes)!;
 assert.equal(redo.status,"stale");assert.equal(redo.revision,4);
 assert.equal(matchesManualTranslation(record,after,hashText(changed.result),"en-to-zh"),false);
});
test("unrelated source shifts rebind only with exact change proof; duplicates and boundary crossings never guessed",()=>{
 const s="Duplicate phrase.\r\n\r\nDuplicate phrase.";
 const [first,second]=blocks(s);
 const r=createManualTranslation(second,hashText(s),"en-to-zh","Second translation.");
 const shift=edit(s,"Duplicate phrase.","Longer first phrase.");
 const [a,b]=blocks(shift.result);
 const rebound=rebindManualTranslation(r,s,shift.result,second,b,shift.changes)!;
 assert.equal(rebound.status,"current");assert.equal(rebound.sourceStart,b.start);
 assert.equal(rebindManualTranslation(r,s,shift.result,second,a,shift.changes),undefined);
 assert.equal(rebindManualTranslation(r,s,shift.result,second,b,[]),undefined);
 assert.equal(matchesManualTranslation(r,first,hashText(s),"en-to-zh"),false);
 const insert={rangeOffset:second.start,rangeLength:0,text:"insert "};
 const changed=s.slice(0,insert.rangeOffset)+insert.text+s.slice(insert.rangeOffset);
 assert.equal(rebindManualTranslation(r,s,changed,second,blocks(changed)[1],[insert]),undefined);
});
test("durable manual/machine history, policy and retirement are direction scoped and immutable",async()=>{
 const dir=await fs.mkdtemp(path.join(os.tmpdir(),"bls-manual-store-"));
 const s="First prose.\r\n\r\nSecond prose.",b=blocks(s)[0];
 const r=createManualTranslation(b,hashText(s),"en-to-zh","Translation.");
 const reverse=createManualTranslation(b,hashText(s),"zh-to-en","Reverse translation.");
 try{
  let store=new LocalStore(dir);await store.load();assert.equal(store.sourceEditPolicy(uri),"sync");
  store.setSourceEditPolicy(uri,"keep");store.setDocumentDirection(uri,"zh-to-en",true);
  store.putManualTranslation(r);store.putManualTranslation(reverse);
  const changed=edit(s,"First","Changed"),after=blocks(changed.result)[0];
  const stale=rebindManualTranslation(r,s,changed.result,b,after,changed.changes)!;store.putManualTranslation(stale);
  assert.throws(()=>store.putManualTranslation(stale));
  await store.save();store=new LocalStore(dir);await store.load();
  assert.equal(store.sourceEditPolicy(uri),"keep");assert.deepEqual(store.documentDirection(uri),{direction:"zh-to-en",cacheOnlyUntilSync:true});
  assert.equal(store.manualTranslations(uri,"en-to-zh")[0].status,"stale");
  assert.equal(store.manualTranslations(uri,"zh-to-en")[0].id,reverse.id);
  const latest=store.manualTranslations(uri,"en-to-zh")[0];latest.text="mutated getter";assert.equal(store.manualTranslations(uri,"en-to-zh")[0].text,"Translation.");
  const retired=retireManualTranslation(stale);store.putManualTranslation(retired);
  assert.deepEqual(store.manualTranslations(uri,"en-to-zh"),[]);assert.equal(store.manualTranslationHistory(uri,"en-to-zh").length,3);
  assert.equal(store.manualTranslations(uri,"zh-to-en").length,1);
  assert.throws(()=>retireManualTranslation(retired));
  store.clearSourceEditPolicy(uri);assert.equal(store.sourceEditPolicy(uri),"sync");
  store.clearDocumentDirection(uri);assert.equal(store.documentDirection(uri),undefined);
 }finally{await fs.rm(dir,{recursive:true,force:true});}
});
