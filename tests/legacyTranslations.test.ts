import {test} from "node:test";
import assert from "node:assert/strict";
import * as fs from "node:fs/promises";
import * as path from "node:path";
import {tmpdir} from "node:os";
import {createHash} from "node:crypto";
import {cacheKey,legacyCacheKey,legacyProfile,type CacheEntry} from "../src/core/cache";
import {LegacyTranslationArchive,readLegacyTranslations} from "../src/host/legacyTranslations";
import type {ProviderConfig,TranslationInput} from "../src/core/provider";

const id="local-research.bilingual-latex-studio";
const old:ProviderConfig={mode:"openai",baseUrl:" https://old.example/v1 ",model:"model-old",apiKey:"synthetic-key-not-persisted",timeoutMs:5000,
 glossary:{KV:"缓存",B:"二"},styleRules:["Keep academic wording.\nPreserve numerical values."],jsonMode:true};
const next:ProviderConfig={...old,baseUrl:"https://different.example/v1",model:"model-new",glossary:{KV:"键值缓存"},styleRules:["New style."],apiKey:"synthetic-other-key"};
const unknown:ProviderConfig={...old,model:"never-observed-historical-model"};
function input(text:string):TranslationInput{return {text,blockId:"synthetic-block",context:"test context"};}
async function state(dir:string,translations:CacheEntry[]):Promise<string>{
 const out=path.join(dir,"bilingual-studio","studio-state-v1.json");
 await fs.mkdir(path.dirname(out),{recursive:true});
 await fs.writeFile(out,JSON.stringify({version:1,translations,drafts:[{source:"PRIVATE-SYNTHETIC-DO-NOT-ARCHIVE"}],history:[{summary:"OTHER-PRIVATE-SYNTHETIC-FIELD"}]}),"utf8");
 return out;
}
function row(config:ProviderConfig,i:TranslationInput,value:string):CacheEntry{return {key:legacyCacheKey(config,i),value};}
async function fixture(t:any){
 const root=await fs.mkdtemp(path.join(tmpdir(),"bilingual-legacy-test-"));
 const global=path.join(root,"globalStorage",id),work=path.join(root,"workspaceStorage");
 const current=path.join(work,"a".repeat(32),id),other=path.join(work,"b".repeat(32),id);
 t.after(async()=>{
   const rel=path.relative(path.resolve(tmpdir()),path.resolve(root));
   if(rel.startsWith("bilingual-legacy-test-")&&!path.isAbsolute(rel)&&!rel.includes(".."+path.sep))await fs.rm(root,{recursive:true,force:true});
 });
 return {root,global,work,current,other};
}
test("legacyCacheKey matches exact original v1 hashing, independently of API key",()=>{
 const i=input("Example [[LOCK_a1]]");
 const manually=createHash("sha256").update(JSON.stringify([
  "translation",1,"faithful-academic-translation-v1","openai","https://old.example/v1","model-old",true,
  [["B","二"],["KV","缓存"]],["Keep academic wording.\nPreserve numerical values."],i.text,i.context
 ]),"utf8").digest("hex");
 assert.equal(legacyCacheKey(old,i),manually);
 assert.equal(legacyCacheKey({...old,apiKey:"unrelated"},i),manually);
 assert.equal(legacyCacheKey(legacyProfile(old)!,i),manually);
 assert.notEqual(legacyCacheKey(next,i),manually);
 assert.equal(cacheKey(next,i,["math"]),cacheKey(old,i,["math"]));
});
test("exact cross-scope import only translations; old files unmodified and unknown hashes retained",async t=>{
 const {root,global,work,current,other}=await fixture(t);
 const a=input("Global prose."),b=input("Other workspace prose."),c=input("Current workspace prose."),d=input("Unknown historical model.");
 const rows=[row(old,a,"全局"),row(old,b,"其他工作区"),row(old,c,"当前工作区"),row(unknown,d,"未知历史")];
 const files=[await state(global,[rows[0]]),await state(other,[rows[1],rows[3]]),await state(current,[rows[2]])];
 const before=await Promise.all(files.map(f=>fs.readFile(f,"utf8")));
 await state(path.join(work,"not-a-workspace-id",id),[row(old,input("ignore invalid id"),"不应读取")]);
 await state(path.join(work,"c".repeat(32),"other.extension"),[row(old,input("ignore other extension"),"不应读取")]);
 await state(path.join(root,"project",id),[row(old,input("ignore project"),"不应读取")]);
 // A linked workspace ID may point to an arbitrary directory. Never follow it.
 const external=path.join(root,"outside-workspace-storage");
 await state(path.join(external,id),[row(old,input("ignore linked workspace"),"不应读取")]);
 const link=path.join(work,"d".repeat(32));
 try{await fs.symlink(external,link,process.platform==="win32"?"junction":"dir");}catch{/* platforms may prohibit links */}
 const loaded=await readLegacyTranslations(global,current);
 assert.deepEqual(new Set(loaded.map(x=>x.key)),new Set(rows.map(x=>x.key)));
 const archive=new LegacyTranslationArchive({fsPath:global},{fsPath:current});await archive.init();await archive.observe(old);
 const archive2=new LegacyTranslationArchive(global,other);await archive2.init();await archive2.observe(next);
 assert.equal(await archive2.lookup(next,a),"全局");
 assert.equal(await archive2.lookup(next,b),"其他工作区");
 assert.equal(await archive2.lookup(next,c),"当前工作区");
 assert.equal(await archive2.lookup(next,d),undefined);
 assert.deepEqual(await Promise.all(files.map(f=>fs.readFile(f,"utf8"))),before);
 const archiveRoot=path.join(global,"bilingual-studio","legacy-translation-archive-v1");
 const opaque=await fs.readFile(path.join(archiveRoot,"entries",rows[3].key+".json"),"utf8");
 assert.match(opaque,/未知历史/);
 assert.ok(!opaque.includes("PRIVATE-SYNTHETIC-DO-NOT-ARCHIVE"));
 assert.ok(!opaque.includes("OTHER-PRIVATE-SYNTHETIC-FIELD"));
 const profilesDir=path.join(archiveRoot,"profiles");
 const profiles=(await Promise.all((await fs.readdir(profilesDir)).filter(x=>x.endsWith(".json")).map(x=>fs.readFile(path.join(profilesDir,x),"utf8")))).join("\n");
 assert.ok(!profiles.includes(old.apiKey));assert.ok(!profiles.includes(next.apiKey));assert.ok(!profiles.includes('"apiKey"'));
});
test("mock and real isolated; validation failure retains opaque archived records; duplicate archive init non-overwrite",async t=>{
 const {global,current,other}=await fixture(t);
 const i=input("Real-only prose.");
 const real=row(old,i,"真实翻译");
 await state(current,[real]);
 const a=new LegacyTranslationArchive(global,current),b=new LegacyTranslationArchive(global,other);
 await Promise.all([a.init(),b.init()]);
 await Promise.all([a.observe(old),b.observe(old)]);
 assert.equal(a.importedCount+b.importedCount,1);
 assert.equal(await a.lookup({...old,mode:"mock"},i),undefined);
 assert.equal(await a.lookup(next,i,()=>false),undefined);
 assert.equal(await b.lookup(next,i,value=>value==="真实翻译"),"真实翻译");
});
test("credential-bearing, malformed and unapproved legacy profiles never persist",async t=>{
 const {global,current}=await fixture(t);
 const a=new LegacyTranslationArchive(global,current);
 for(const baseUrl of ["not-a-url","file:///tmp/x","https://user:password@host.invalid/v1","https://host.invalid/v1?api_key=secret","https://host.invalid/v1#secret","https://host.invalid/token/secret","https://host.invalid/%73%6b-1234567890123456789/v1"]){
  assert.equal(legacyProfile({...old,baseUrl}),undefined);
  await a.observe({...old,baseUrl});
 }
 const dir=path.join(global,"bilingual-studio","legacy-translation-archive-v1","profiles");
 assert.equal((await fs.readdir(dir)).filter(x=>x.endsWith(".json")).length,0);
});

