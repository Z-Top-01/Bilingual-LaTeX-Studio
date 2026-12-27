import {test} from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import {LocalStore} from "../src/host/store";
import {createManualTranslation,rebindManualTranslation} from "../src/host/manualTranslation";
import {parseSource,hashText} from "../src/core/sourcemap";

const root=(dir:string)=>path.join(dir,"manual-translation-journal-v1");
const file=(dir:string,id:string,revision:number)=>path.join(root(dir),id,String(revision).padStart(8,"0")+".json");
const uriA="file:///neutral-a.tex",uriB="file:///neutral-b.tex";
const make=(uri:string,source:string,target:string)=>createManualTranslation(parseSource(source,uri)[0],hashText(source),"en-to-zh",target);
test("two independent stores cannot erase journaled records by last-writer master snapshots",async()=>{
 const dir=await fs.mkdtemp(path.join(os.tmpdir(),"bls-manual-journal-"));
 try{
  const a=new LocalStore(dir),b=new LocalStore(dir);await Promise.all([a.load(),b.load()]);
  const ra=make(uriA,"First source.","第一份译文"),rb=make(uriB,"Second source.","第二份译文");
  a.putManualTranslation(ra);b.putManualTranslation(rb);
  await a.save();const firstBytes=await fs.readFile(file(dir,ra.id,1));await b.save();
  const current=new LocalStore(dir);await current.load();
  assert.equal(current.manualTranslations(uriA,"en-to-zh")[0].text,"第一份译文");
  assert.equal(current.manualTranslations(uriB,"en-to-zh")[0].text,"第二份译文");
  assert.equal(current.data.manualTranslationRecords?.length,2);
  await current.save();assert.deepEqual(await fs.readFile(file(dir,ra.id,1)),firstBytes);
  const x=new LocalStore(dir),y=new LocalStore(dir);await Promise.all([x.load(),y.load()]);
  x.putManualTranslation(make(uriA,"Third source.","第三份译文"));y.putManualTranslation(make(uriB,"Fourth source.","第四份译文"));
  await Promise.all([x.save(),y.save()]);
  const final=new LocalStore(dir);await final.load();
  assert.equal(final.manualTranslations(uriA,"en-to-zh").length,2);
  assert.equal(final.manualTranslations(uriB,"en-to-zh").length,2);
 }finally{await fs.rm(dir,{recursive:true,force:true});}
});
test("equal revisions from concurrent editors never overwrite; competing valid variant is copy-only",async()=>{
 const dir=await fs.mkdtemp(path.join(os.tmpdir(),"bls-manual-conflict-"));
 try{
  const source="Neutral phrase.",origin=make(uriA,source,"原译文");
  const initial=new LocalStore(dir);await initial.load();initial.putManualTranslation(origin);await initial.save();
  const a=new LocalStore(dir),b=new LocalStore(dir);await Promise.all([a.load(),b.load()]);
  const old=parseSource(source,uriA)[0],next=(value:string)=>rebindManualTranslation(origin,source,value,old,parseSource(value,uriA)[0],[{rangeOffset:0,rangeLength:7,text:value.slice(0,value.indexOf(" phrase"))}])!;
  const ra=next("Altered phrase."),rb=next("Changed phrase.");
  assert.ok(ra&&rb);assert.equal(ra.revision,2);assert.equal(rb.revision,2);assert.notEqual(ra.integrity,rb.integrity);
  a.putManualTranslation(ra);b.putManualTranslation(rb);
  await a.save();const canonical=await fs.readFile(file(dir,origin.id,2));
  await assert.rejects(()=>b.save(),/journal/);
  assert.deepEqual(await fs.readFile(file(dir,origin.id,2)),canonical);
  const final=new LocalStore(dir);await final.load();
  assert.equal(final.manualTranslations(uriA,"en-to-zh").length,0);
  assert.equal(final.manualTranslationConflicts(uriA,"en-to-zh").filter(r=>r.revision===2).length,2);
  assert.ok((await fs.readdir(path.join(root(dir),origin.id))).some(n=>n.endsWith(".conflict.json")));
 }finally{await fs.rm(dir,{recursive:true,force:true});}
});
test("legacy JSON records migrate on load and survive master loss; corrupt revision blocks binding without erasing copy",async()=>{
 const dir=await fs.mkdtemp(path.join(os.tmpdir(),"bls-manual-migrate-"));
 try{
  const record=make(uriA,"Legacy source.","旧记录");
  const old=new LocalStore(dir);old.putManualTranslation(record);
  await fs.writeFile(old.filename,JSON.stringify(old.data),"utf8");
  const loaded=new LocalStore(dir);await loaded.load();
  assert.equal(loaded.manualTranslations(uriA,"en-to-zh").length,1);
  assert.ok((await fs.stat(file(dir,record.id,1))).isFile());
  const empty=new LocalStore(dir);await fs.writeFile(empty.filename,JSON.stringify(empty.data),"utf8");
  const recovered=new LocalStore(dir);await recovered.load();
  assert.equal(recovered.manualTranslations(uriA,"en-to-zh")[0].text,"旧记录");
  await recovered.save();
  // Deliberate corruption of a temporary fixture, not a real user record.
  const broken=Buffer.from("{bad journal");await fs.writeFile(file(dir,record.id,1),broken);
  const corrupt=new LocalStore(dir);await corrupt.load();
  assert.equal(corrupt.manualTranslations(uriA,"en-to-zh").length,0);
  assert.equal(corrupt.manualTranslationConflicts(uriA,"en-to-zh")[0].text,"旧记录");
  await corrupt.save();
  assert.deepEqual(await fs.readFile(file(dir,record.id,1)),broken);
 }finally{await fs.rm(dir,{recursive:true,force:true});}
});
