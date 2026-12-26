/** Lossless, read-only import of opaque historical v1 hashes. No source text can be
 * reconstructed from a hash. We retain those records and only promote when a known legacy
 * profile plus the currently requested canonical input recomputes exactly the old key. */
import * as fs from "node:fs/promises";
import * as path from "node:path";
import { randomUUID } from "node:crypto";
import { legacyCacheKey, legacyProfile, legacyProfileId, MAX_VALUE_CHARS, type CacheEntry, type LegacyConfig, type LegacyProfile } from "../core/cache";
import type { TranslationInput } from "../core/provider";

type LocalUri = string | { readonly fsPath:string };
const EXTENSION_ID="local-research.bilingual-latex-studio";
const HASH=/^[a-f0-9]{64}$/;
const WORKSPACE_ID=/^(?:[0-9a-f]{8,64}|[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})$/i;
const MAX_LEGACY_STATE_BYTES=256*1024*1024;
const MAX_ARCHIVE_ENTRY_BYTES=MAX_VALUE_CHARS*6+1024;
const MAX_PROFILE_BYTES=32*1024*1024;
const filename="studio-state-v1.json";
function strPath(v:LocalUri|undefined):string|undefined{
  const s=typeof v==="string"?v:v?.fsPath;
  if(typeof s!=="string"||!s||!path.isAbsolute(s)||s.includes("\0"))return undefined;
  return path.resolve(s);
}
function same(a:string,b:string):boolean{
  return process.platform==="win32"?a.toLowerCase()===b.toLowerCase():a===b;
}
function named(p:string,name:string):boolean{return same(path.basename(p),name);}
function extensionGlobal(uri:LocalUri):string|undefined{
  const p=strPath(uri);
  return p&&named(p,EXTENSION_ID)&&named(path.dirname(p),"globalStorage")?p:undefined;
}
function workspaceExtension(uri?:LocalUri):string|undefined{
  const p=strPath(uri);if(!p||!named(p,EXTENSION_ID))return undefined;
  const idDir=path.dirname(p),root=path.dirname(idDir);
  if(!WORKSPACE_ID.test(path.basename(idDir))||!named(root,"workspaceStorage"))return undefined;
  return p;
}
function inside(parent:string,target:string):boolean{
  const rel=path.relative(parent,target);
  return rel!==""&&!path.isAbsolute(rel)&&rel!==".."&&!rel.startsWith(".."+path.sep);
}
function exactState(extDir:string):string{return path.join(extDir,"bilingual-studio",filename);}
async function isDirectoryNoLink(dir:string):Promise<boolean>{
  try{const s=await fs.lstat(dir);return s.isDirectory()&&!s.isSymbolicLink();}catch{return false;}
}
async function realWithin(base:string,target:string):Promise<boolean>{
  if(!inside(base,target))return false;
  try{
    const a=await fs.realpath(base),b=await fs.realpath(target);
    return inside(a,b);
  }catch{return false;}
}
/** Safe exact file read, not a search. Reject any linked subdirectory or linked file, enforce
 * regular file and size, and compare the opened handle to the lstat to catch replacement races. */
async function readExact(base:string,target:string,maxBytes:number):Promise<unknown|undefined>{
  if(!inside(base,target)||!(await isDirectoryNoLink(base)))return undefined;
  try{
    const parts=path.relative(base,target).split(path.sep);
    let at=base;
    for(let i=0;i<parts.length-1;i++){
      at=path.join(at,parts[i]);if(!await isDirectoryNoLink(at))return undefined;
    }
    const before=await fs.lstat(target);
    if(before.isSymbolicLink()||!before.isFile()||before.size>maxBytes||!await realWithin(base,target))return undefined;
    const handle=await fs.open(target,"r");
    try{
      const current=await handle.stat();
      if(!current.isFile()||current.size>maxBytes||before.dev!==current.dev||before.ino!==current.ino)return undefined;
      // Legacy stores are normally atomically replaced, but a concurrent grower must not turn
      // a bounded read into an unbounded allocation. Read only the observed bytes plus one probe.
      const buffer=Buffer.allocUnsafe(current.size+1);
      let used=0;
      while(used<buffer.length){
        const read=await handle.read(buffer,used,buffer.length-used,used);
        if(!read.bytesRead)break;used+=read.bytesRead;
      }
      if(used!==current.size)return undefined;
      return JSON.parse(buffer.subarray(0,used).toString("utf8").replace(/^\uFEFF/,""));
    }finally{await handle.close();}
  }catch{return undefined;}
}
function opaqueEntries(data:unknown):CacheEntry[]{
  if(!data||typeof data!=="object")return [];
  const state=data as {version?:unknown;translations?:unknown};
  if(state.version!==1||!Array.isArray(state.translations))return [];
  const out:CacheEntry[]=[];
  for(const item of state.translations){
    if(item&&typeof item==="object"){
      const {key,value}=item as Partial<CacheEntry>;
      if(typeof key==="string"&&HASH.test(key)&&typeof value==="string"&&value.trim()&&value.length<=MAX_VALUE_CHARS)out.push({key,value});
    }
  }
  return out;
}
/** Return only translations from known extension-owned stores. Current workspace is first,
 * then global store, then exact workspace ID directories. Never enumerate files in a project,
 * nested user documents, other extension directories, or arbitrary paths. */
export async function readLegacyTranslations(globalStorageUri:LocalUri,storageUri?:LocalUri):Promise<CacheEntry[]>{
  const global=extensionGlobal(globalStorageUri);
  if(!global)return [];
  const user=path.dirname(path.dirname(global));
  const current=workspaceExtension(storageUri);
  const roots:string[]=[path.join(user,"workspaceStorage")];
  if(current){
    const knownRoot=path.dirname(path.dirname(current));
    if(!roots.some(r=>same(r,knownRoot)))roots.push(knownRoot);
  }
  const candidates:Array<{base:string;file:string}>=[];
  if(current)candidates.push({base:path.dirname(path.dirname(current)),file:exactState(current)});
  candidates.push({base:path.dirname(global),file:exactState(global)});
  for(const root of roots){
    if(!await isDirectoryNoLink(root))continue;
    // Workspace IDs only, one level. A symlink/junction ID is never followed.
    let children:string[];
    try{children=await fs.readdir(root);}catch{continue;}
    for(const id of [...children].sort()){
      if(!WORKSPACE_ID.test(id))continue;
      candidates.push({base:root,file:exactState(path.join(root,id,EXTENSION_ID))});
    }
  }
  const seenFiles=new Set<string>(),seenKeys=new Set<string>(),result:CacheEntry[]=[];
  for(const item of candidates){
    const fileKey=process.platform==="win32"?item.file.toLowerCase():item.file;
    if(seenFiles.has(fileKey))continue;seenFiles.add(fileKey);
    const old=await readExact(item.base,item.file,MAX_LEGACY_STATE_BYTES);
    // Read and parse the exact state to obtain translations; no other field is returned.
    for(const e of opaqueEntries(old)){
      if(seenKeys.has(e.key))continue;seenKeys.add(e.key);result.push(e);
    }
  }
  return result;
}
export const loadLegacyTranslations=readLegacyTranslations;
async function ensurePrivateDirectory(base:string,target:string):Promise<void>{
  if(!inside(base,target))throw new Error("Invalid extension archive location.");
  if(!await isDirectoryNoLink(base))throw new Error("Extension archive location unavailable.");
  let at=base;
  for(const part of path.relative(base,target).split(path.sep)){
    at=path.join(at,part);
    try{await fs.mkdir(at,{mode:0o700});}catch(e:any){if(e?.code!=="EEXIST")throw e;}
    if(!await isDirectoryNoLink(at)||!await realWithin(base,at))throw new Error("Unsafe extension archive directory.");
  }
}
/** Atomic non-overwriting creation. Per-key storage plus exclusive hard-link publication
 * prevents simultaneous extension hosts from replacing each other's translations/profile.
 * If the filesystem cannot publish a hard link, fail without altering old source stores. */
async function putOnce(base:string,dir:string,key:string,data:unknown):Promise<boolean>{
  if(!HASH.test(key)||!inside(base,dir)||!await isDirectoryNoLink(dir)||!await realWithin(base,dir))throw new Error("Invalid legacy archive record.");
  const target=path.join(dir,key+".json");
  try{await fs.lstat(target);return false;}catch(e:any){if(e?.code!=="ENOENT")throw e;}
  const temporary=path.join(dir,"."+randomUUID()+".tmp");
  try{
    const handle=await fs.open(temporary,"wx",0o600);
    try{await handle.writeFile(JSON.stringify(data),"utf8");await handle.sync();}finally{await handle.close();}
    if(!await isDirectoryNoLink(dir)||!await realWithin(base,dir))throw new Error("Archive directory changed.");
    try{await fs.link(temporary,target);return true;}catch(e:any){if(e?.code==="EEXIST")return false;throw e;}
  }finally{await fs.unlink(temporary).catch(()=>{});}
}

export class LegacyTranslationArchive {
  private readonly global?:string;
  private readonly archive?:string;
  private readonly recordDir?:string;
  private readonly profileDir?:string;
  private initializing?:Promise<void>;
  private readonly profiles=new Map<string,LegacyProfile>();
  private imported=0;
  constructor(private readonly globalStorageUri:LocalUri,private readonly storageUri?:LocalUri){
    this.global=extensionGlobal(globalStorageUri);
    if(this.global){
      this.archive=path.join(this.global,"bilingual-studio","legacy-translation-archive-v1");
      this.recordDir=path.join(this.archive,"entries");
      this.profileDir=path.join(this.archive,"profiles");
    }
  }
  get importedCount():number{return this.imported;}
  init():Promise<void>{
    if(!this.initializing)this.initializing=this.initialize();
    return this.initializing;
  }
  private async initialize():Promise<void>{
    if(!this.global||!this.recordDir||!this.profileDir)return;
    // VS Code's trusted extension globalStorageUri can be absent on first use.
    await fs.mkdir(this.global,{recursive:true,mode:0o700});
    if(!await isDirectoryNoLink(this.global))throw new Error("Unsafe extension global archive root.");
    await ensurePrivateDirectory(this.global,this.recordDir);
    await ensurePrivateDirectory(this.global,this.profileDir);
    const old=await readLegacyTranslations(this.globalStorageUri,this.storageUri);
    for(const record of old){
      if(await putOnce(this.global,this.recordDir,record.key,{version:1,...record}))this.imported++;
    }
    await this.reloadProfiles();
  }
  private async reloadProfiles():Promise<void>{
    if(!this.global||!this.profileDir||!await isDirectoryNoLink(this.profileDir)||!await realWithin(this.global,this.profileDir))return;
    let entries:string[];try{entries=await fs.readdir(this.profileDir);}catch{return;}
    for(const name of entries.sort()){
      if(!/^[a-f0-9]{64}\.json$/.test(name))continue;
      const id=name.slice(0,-5);if(this.profiles.has(id))continue;
      const value=await readExact(this.global,path.join(this.profileDir,name),MAX_PROFILE_BYTES);
      if(!value||typeof value!=="object")continue;
      const obj=value as {version?:unknown;profile?:unknown};
      if(obj.version!==1)continue;
      const profile=legacyProfile(obj.profile);
      if(profile&&legacyProfileId(profile)===id)this.profiles.set(id,profile);
    }
  }
  async observe(config:LegacyConfig):Promise<void>{
    await this.init();
    if(!this.global||!this.profileDir)return;
    const p=legacyProfile(config);if(!p)return;
    const id=legacyProfileId(p);
    if(this.profiles.has(id))return;
    await putOnce(this.global,this.profileDir,id,{version:1,profile:p});
    this.profiles.set(id,p);
  }
  /** Only an exact old hash for current or previously observed same-mode profile may match.
   * A nonexistent profile, unknown hash and mock/real boundary are never guessed. */
  async lookup(config:LegacyConfig,input:TranslationInput,validate?:(value:string)=>boolean|Promise<boolean>):Promise<string|undefined>{
    await this.init();
    if(!this.global||!this.recordDir)return undefined;
    await this.observe(config);
    await this.reloadProfiles(); // another window may have recorded a new profile.
    const current=legacyProfile(config),profiles:LegacyProfile[]=[];
    if(current)profiles.push(current);
    for(const p of this.profiles.values())if(p.mode===config.mode)profiles.push(p);
    const seen=new Set<string>();
    for(const p of profiles){
      if(p.mode!==config.mode)continue;
      const key=legacyCacheKey(p,input);if(seen.has(key))continue;seen.add(key);
      const record=await readExact(this.global,path.join(this.recordDir,key+".json"),MAX_ARCHIVE_ENTRY_BYTES);
      if(!record||typeof record!=="object")continue;
      const r=record as {version?:unknown;key?:unknown;value?:unknown};
      if(r.version!==1||r.key!==key||typeof r.value!=="string"||!r.value.trim()||r.value.length>MAX_VALUE_CHARS)continue;
      if(validate){
        let valid=false;try{valid=Boolean(await validate(r.value));}catch{/* Invalid old translation remains archived. */}
        if(!valid)continue;
      }
      return r.value;
    }
    return undefined;
  }
}

