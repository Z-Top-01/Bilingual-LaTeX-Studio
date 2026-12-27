import * as fs from "node:fs/promises";
import * as path from "node:path";
import {randomUUID} from "node:crypto";
import {validManualTranslationRecord,consecutiveManualRecords,type ManualTranslationRecord} from "./manualTranslation";

const UUID=/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/u;
const MAX_IDS=8192,MAX_FILES=65536,MAX_BYTES=8*1024*1024,MAX_TOTAL_BYTES=256*1024*1024;
const revisionName=(n:number)=>String(n).padStart(8,"0");
const rowKey=(r:ManualTranslationRecord)=>r.id+":"+r.revision;
function fail():never{throw new Error("Manual translation journal cannot be verified; existing records retained");}
function canonical(r:ManualTranslationRecord):ManualTranslationRecord{
 const identity=(x:ManualTranslationRecord|ManualTranslationRecord["origin"])=>({source:x.source,sourceStart:x.sourceStart,sourceEnd:x.sourceEnd,sourceHash:x.sourceHash,mapHash:x.mapHash,documentHash:x.documentHash});
 return {id:r.id,revision:r.revision,uri:r.uri,direction:r.direction,originKind:r.originKind,text:r.text,
  origin:{...identity(r.origin),markerHash:r.origin.markerHash,atoms:r.origin.atoms.map(a=>({id:a.id,kind:a.kind,start:a.start,end:a.end,text:a.text}))},
  status:r.status,createdAt:r.createdAt,updatedAt:r.updatedAt,...(r.reason===undefined?{}:{reason:r.reason}),...identity(r),integrity:r.integrity};
}
const bytes=(r:ManualTranslationRecord)=>JSON.stringify(canonical(r));
function same(a:ManualTranslationRecord,b:ManualTranslationRecord):boolean{return a.integrity===b.integrity&&bytes(a)===bytes(b);}
function chainValid(rows:readonly ManualTranslationRecord[]):boolean{
 return !!rows.length&&rows.every((r,i)=>validManualTranslationRecord(r)&&UUID.test(r.id)&&(i===0?r.revision===1:consecutiveManualRecords(rows[i-1],r)));
}
/** Independent immutable history. Master JSON is still read for migration and
 * backwards compatibility, but concurrent whole-store writes cannot erase
 * journaled revisions. No invalid or conflicting chain becomes a live target. */
export class ManualTranslationJournal {
 readonly directory:string;
 private readonly verified=new Map<string,string>();
 readonly blocked=new Set<string>();
 unavailable=false;
 constructor(readonly parent:string){this.directory=path.join(parent,"manual-translation-journal-v1");}
 private async checkedDirectory(p:string,root:string){
  const st=await fs.lstat(p);if(!st.isDirectory()||st.isSymbolicLink())fail();
  const real=await fs.realpath(p),rel=path.relative(root,real);
  if(!rel||path.isAbsolute(rel)||rel===".."||rel.startsWith(".."+path.sep))fail();
 }
 private async root(){
  await fs.mkdir(this.parent,{recursive:true});
  await fs.mkdir(this.directory,{mode:0o700}).catch(e=>{if((e as NodeJS.ErrnoException).code!=="EEXIST")throw e;});
  await this.checkedDirectory(this.directory,await fs.realpath(this.parent));return fs.realpath(this.directory);
 }
 private async recordDir(root:string,id:string,create=false){
  if(!UUID.test(id))fail();const dir=path.join(root,id);
  if(create)await fs.mkdir(dir,{mode:0o700}).catch(e=>{if((e as NodeJS.ErrnoException).code!=="EEXIST")throw e;});
  await this.checkedDirectory(dir,root);return dir;
 }
 private async read(file:string,id:string,revision:number):Promise<ManualTranslationRecord>{
  const st=await fs.lstat(file);if(!st.isFile()||st.isSymbolicLink()||st.size>MAX_BYTES)fail();
  const value:unknown=JSON.parse(await fs.readFile(file,"utf8"));
  if(!validManualTranslationRecord(value)||value.id!==id||value.revision!==revision)fail();return canonical(value);
 }
 private merge(master:readonly ManualTranslationRecord[],disk:readonly ManualTranslationRecord[]):ManualTranslationRecord[]{
  const out:ManualTranslationRecord[]=[],seen=new Map<string,ManualTranslationRecord[]>();
  for(const row of [...master,...disk]){
   if(!validManualTranslationRecord(row)||!UUID.test(row.id)){
    // Keep legacy malformed payloads in the master store for explicit copy/
    // repair. A known identifier blocks the chain, even if earlier rows pass.
    if(typeof row?.id==="string")this.blocked.add(row.id);
    out.push(row);continue;
   }
   const key=rowKey(row)+":"+row.integrity,prior=seen.get(key)??[];
   if(prior.some(x=>same(x,row)))continue;const clean=canonical(row);prior.push(clean);seen.set(key,prior);out.push(clean);
  }
  const groups=new Map<string,ManualTranslationRecord[]>();
  for(const row of out)if(validManualTranslationRecord(row)){
   const rows=groups.get(row.id)??[];rows.push(row);groups.set(row.id,rows);
  }
  for(const [id,rows] of groups){rows.sort((a,b)=>a.revision-b.revision||a.integrity.localeCompare(b.integrity));if(!chainValid(rows))this.blocked.add(id);}
  // Valid rows are ordered by revision within each logical chain. Distinct
  // variants at the same revision remain present and block that chain.
  const valid=[...groups.values()].flat();
  return [...out.filter(r=>!validManualTranslationRecord(r)),...valid];
 }
 async load(master:readonly ManualTranslationRecord[]):Promise<ManualTranslationRecord[]>{
  const disk:ManualTranslationRecord[]=[];
  try{
   const root=await this.root(),dirs=await fs.readdir(root,{withFileTypes:true});
   if(dirs.length>MAX_IDS)fail();let total=0,totalBytes=0;
   for(const entry of dirs){
    if(!UUID.test(entry.name))continue;
    try{
     const dir=await this.recordDir(root,entry.name),files=await fs.readdir(dir);
     total+=files.length;if(total>MAX_FILES){this.unavailable=true;break;}
     for(const name of files){
      if(name.endsWith(".tmp"))continue;
      const m=/^(\d{8,16})(?:\.([a-f0-9]{64})\.conflict)?\.json$/u.exec(name);
      if(!m){this.blocked.add(entry.name);continue;}
      const revision=Number(m[1]);
      if(!Number.isSafeInteger(revision)||revision<1||revisionName(revision)!==m[1]){this.blocked.add(entry.name);continue;}
      try{
       const file=path.join(dir,name),st=await fs.lstat(file);totalBytes+=st.size;
       if(totalBytes>MAX_TOTAL_BYTES){this.unavailable=true;break;}
       const row=await this.read(file,entry.name,revision);
       if(m[2]){this.blocked.add(entry.name);if(m[2]!==row.integrity)fail();}
       else this.verified.set(rowKey(row),row.integrity);
       disk.push(row);
      }catch{this.blocked.add(entry.name);}
     }
    }catch{this.blocked.add(entry.name);}
    if(this.unavailable)break;
   }
  }catch{this.unavailable=true;}
  return this.merge(master,disk);
 }
 private async publish(file:string,row:ManualTranslationRecord):Promise<"inserted"|"same"|"conflict">{
  const data=bytes(row);if(Buffer.byteLength(data)>MAX_BYTES)fail();
  const temp=file+"."+randomUUID()+".tmp";
  try{
   const fd=await fs.open(temp,"wx",0o600);try{await fd.writeFile(data,"utf8");await fd.sync();}finally{await fd.close();}
   try{await fs.link(temp,file);return "inserted";}
   catch(e){
    if((e as NodeJS.ErrnoException).code!=="EEXIST")throw e;
    try{return same(await this.read(file,row.id,row.revision),row)?"same":"conflict";}catch{return "conflict";}
   }
  }finally{await fs.unlink(temp).catch(()=>{});}
 }
 async persist(records:readonly ManualTranslationRecord[]):Promise<void>{
  const groups=new Map<string,ManualTranslationRecord[]>();
  for(const row of records){
   if(!validManualTranslationRecord(row)||!UUID.test(row.id)){if(typeof row?.id==="string")this.blocked.add(row.id);continue;}
   const rows=groups.get(row.id)??[];rows.push(row);groups.set(row.id,rows);
  }
  const pending:ManualTranslationRecord[]=[];
  for(const [id,rows] of groups){
   rows.sort((a,b)=>a.revision-b.revision);
   if(!chainValid(rows))this.blocked.add(id);
   if(this.blocked.has(id))continue;
   for(const row of rows)if(this.verified.get(rowKey(row))!==row.integrity)pending.push(row);
  }
  if(!pending.length)return;
  if(this.unavailable)fail();
  const root=await this.root();
  for(const row of pending){
   const dir=await this.recordDir(root,row.id,true),base=revisionName(row.revision);
   const outcome=await this.publish(path.join(dir,base+".json"),row);
   if(outcome==="conflict"){
    this.blocked.add(row.id);
    // Retain the competing valid record for explicit recovery, never replace
    // the first publisher's bytes or authorize either conflicting chain.
    await this.publish(path.join(dir,base+"."+row.integrity+".conflict.json"),row);
    fail();
   }
   this.verified.set(rowKey(row),row.integrity);
  }
 }
}
