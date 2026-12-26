import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import { pathToFileURL } from 'node:url';
import { parseSource,type SourceBlock } from './sourcemap';

export interface ProjectFile {path:string;uri:string;label:string;text:string;blocks:SourceBlock[]}
export interface BibliographyFile {uri:string;text:string}
export interface ProjectSnapshot {rootPath:string;entryPath:string;files:ProjectFile[];order:{uri:string;block:SourceBlock}[];bibFiles:BibliographyFile[];warnings:string[]}
export interface ProjectOptions {readBuffer?:(absolutePath:string)=>string|undefined|Promise<string|undefined>}
export interface LiteralCommand {name:string;start:number;end:number;value:string;groupDepth:number;envs:string[];conditional:boolean}
const LITERAL=new Set(['verbatim','verbatim*','Verbatim','BVerbatim','LVerbatim','SaveVerbatim','lstlisting','minted','alltt','comment']);
const INCLUDE=new Set(['input','include','subfile','subfileinclude']);
const BIB=new Set(['bibliography','addbibresource']);
const MAX_FILES=128,MAX_DEPTH=30,MAX_SCANNED_COMMANDS=30000,MAX_RESOLVES=1024,MAX_FILE_BYTES=2*1024*1024,MAX_TOTAL_BYTES=20*1024*1024,MAX_BIB=32;
const ws=(s:string,p:number)=>{while(p<s.length&&/\s/u.test(s[p]))p++;return p;};
const lineEnd=(s:string,p:number)=>{while(p<s.length&&!/[\r\n]/u.test(s[p]))p++;return p;};
function group(s:string,p:number,open='{',close='}'):number|undefined{
 if(s[p]!==open)return undefined;let n=1;
 for(let i=p+1;i<s.length&&i-p<=8192;i++){
  if(s[i]==='\\'){i++;continue;}if(s[i]==='%')return undefined;
  if(open==='['&&s[i]==='{'){const q=group(s,i);if(q===undefined)return undefined;i=q-1;continue;}
  if(s[i]===open&&++n>64)return undefined;if(s[i]===close&&--n===0)return i+1;
 }
 return undefined;
}
/** Static ordinary-TeX lexical index, not TeX expansion. Discard comments and literal
 * environments; report conditional tokens as untrusted and preserve UTF-16 offsets. */
export function literalCommands(s:string,names:ReadonlySet<string>):LiteralCommand[]{
 const out:LiteralCommand[]=[];let depth=0,conditional=0;const envs:string[]=[];
 for(let i=0;i<s.length;){
  if(s[i]==='%'){i=lineEnd(s,i);continue;}
  if(s[i]==='{'){depth++;i++;continue;}if(s[i]==='}'){depth=Math.max(0,depth-1);i++;continue;}
  if(s[i]!=='\\'){i++;continue;}const start=i;
  if(!/[A-Za-z@]/u.test(s[i+1]??'')){i+=2;continue;}
  i+=2;while(i<s.length&&/[A-Za-z@]/u.test(s[i]))i++;let name=s.slice(start+1,i);if(s[i]==='*'){name+='*';i++;}
  if(name==='verb'||name==='verb*'||name==='lstinline'||name==='lstinline*'){
   if(name.startsWith('lstinline')&&s[i]==='['){i=group(s,i,'[',']')??lineEnd(s,i);}
   const d=s[i],end=lineEnd(s,i);if(d&&!/\s/u.test(d)){const j=s.indexOf(d,i+1);i=j>=0&&j<end?j+1:end;}continue;
  }
  if(name==='newif'){const declaration=/^\\if[A-Za-z@]+/u.exec(s.slice(ws(s,i),ws(s,i)+256));if(declaration)i=ws(s,i)+declaration[0].length;continue;}
  if(name.startsWith('if')&&name!=='ifthenelse'){conditional++;continue;}if(name==='fi'){conditional=Math.max(0,conditional-1);continue;}
  if(name==='begin'||name==='end'){
   const p=ws(s,i),q=group(s,p);if(q===undefined)continue;const env=s.slice(p+1,q-1).trim();
   if(name==='begin'&&LITERAL.has(env)){
    const marker='\\end{'+env+'}';let j=s.indexOf(marker,q);
    // TeX literal environments normally end on their own line. Refuse interpreting
    // anything after an ambiguous inline marker; false absence is safer than false navigation.
    while(j>=0&&s.slice(Math.max(s.lastIndexOf('\n',j-1),s.lastIndexOf('\r',j-1))+1,j).trim())j=s.indexOf(marker,j+marker.length);
    i=j<0?s.length:j+marker.length;continue;
   }
   if(name==='begin'){if(envs.length>=128)break;envs.push(env);}else if(envs.at(-1)===env)envs.pop();else {if(envs.length>=128)break;envs.push('unbalanced');}
   i=q;continue;
  }
  if(!names.has(name))continue;
  let p=ws(s,i);for(let j=0;j<3&&s[p]==='[';j++){const q=group(s,p,'[',']');if(q===undefined)break;p=ws(s,q);}
  const q=group(s,p);if(q===undefined)continue;
  out.push({name,start,end:q,value:s.slice(p+1,q-1),groupDepth:depth,envs:[...envs],conditional:conditional>0});i=q;if(out.length>=MAX_SCANNED_COMMANDS)break;
 }
 return out;
}
function safeLiteral(value:string,ext:string):string|undefined{
 const v=value.trim();if(!v||v.length>512||/[\\:{}%#$~\^\u0000-\u001f\u007f<>|?*]/u.test(v)||path.isAbsolute(v)||path.win32.isAbsolute(v))return undefined;
 const suffix=path.extname(v);return suffix?(suffix.toLowerCase()===ext?v:undefined):v+ext;
}
function inside(root:string,target:string){const rel=path.relative(root,target);return rel!==''&&!path.isAbsolute(rel)&&rel!=='..'&&!rel.startsWith('..'+path.sep);}
function identity(p:string){return process.platform==='win32'?p.toLowerCase():p;}
function allowed(cmd:LiteralCommand){return !cmd.conditional&&cmd.groupDepth===0&&cmd.envs.every(x=>x==='document');}
export async function loadProject(entryPath:string,rootPath:string,options:ProjectOptions={}):Promise<ProjectSnapshot>{
 const root=await fs.realpath(rootPath),entry=await fs.realpath(entryPath);if(!inside(root,entry)||path.extname(entry).toLowerCase()!=='.tex')throw new Error('Project entry must be a local .tex file inside the selected root');
 const files:ProjectFile[]=[],order:ProjectSnapshot['order']=[],bibFiles:BibliographyFile[]=[],warnings:string[]=[];let total=0,resolves=0;
 const warn=(message:string)=>{if(warnings.length<256)warnings.push(message);};const seen=new Set<string>(),active=new Set<string>(),seenBib=new Set<string>();const projectDir=path.dirname(entry);
 async function read(file:string):Promise<string>{
  const provided=await options.readBuffer?.(file);if(provided!==undefined){const n=Buffer.byteLength(provided,'utf8');if(n>MAX_FILE_BYTES||total+n>MAX_TOTAL_BYTES)throw new Error('file size limit');total+=n;return provided;}
  const fd=await fs.open(file,'r');try{if(!(await fd.stat()).isFile())throw new Error('not a regular file');const b=Buffer.alloc(MAX_FILE_BYTES+1);let n=0;while(n<b.length){const r=await fd.read(b,n,b.length-n,n);if(!r.bytesRead)break;n+=r.bytesRead;}if(n>MAX_FILE_BYTES||total+n>MAX_TOTAL_BYTES)throw new Error('file size limit');total+=n;return new TextDecoder('utf-8',{fatal:true,ignoreBOM:true}).decode(b.subarray(0,n));}finally{await fd.close();}
 }
 async function resolve(from:string,value:string,ext:string):Promise<string|undefined>{
  if(++resolves>MAX_RESOLVES){warn('Project path resolution limit reached');return;}
  const literal=safeLiteral(value,ext);if(!literal){warn('Unsupported literal include/bibliography path');return;}
  const possible=[path.resolve(projectDir,literal),path.resolve(path.dirname(from),literal)];const found=new Map<string,string>();let escaped=false;
  for(const candidate of new Set(possible)){
   if(!inside(root,candidate)){escaped=true;continue;}
   try{const actual=await fs.realpath(candidate);if(!inside(root,actual)){escaped=true;continue;}if((await fs.stat(actual)).isFile())found.set(identity(actual),actual);}catch{/* not found */}
  }
  if(escaped)warn('External include/bibliography path rejected');if(found.size>1){warn('Ambiguous root-relative and child-relative path: '+literal);return;}
  if(!found.size){if(!escaped)warn('Missing local include/bibliography: '+literal);return;}return [...found.values()][0];
 }
 async function visit(file:string,depth:number):Promise<void>{
  const key=identity(file);if(active.has(key)){warn('Circular include skipped: '+path.relative(root,file));return;}
  if(seen.has(key)){warn('Repeated include skipped: '+path.relative(root,file));return;}
  if(depth>MAX_DEPTH||files.length>=MAX_FILES){warn('Project file/depth limit reached');return;}seen.add(key);active.add(key);
  try{
   let text:string;try{text=await read(file);}catch{warn('Cannot read bounded UTF-8 source: '+path.relative(root,file));return;}
   const uri=pathToFileURL(file).href;let blocks:SourceBlock[];try{blocks=parseSource(text,uri);}catch{warn('Unparseable source skipped: '+path.relative(root,file));return;}files.push({path:file,uri,label:path.relative(root,file).split(path.sep).join('/'),text,blocks});
   const cmds=literalCommands(text,new Set([...INCLUDE,...BIB,'includeonly']));if(cmds.length>=MAX_SCANNED_COMMANDS)warn('Project command scan limit reached');const includes=cmds.filter(c=>INCLUDE.has(c.name));
   // Use whole canonical parser block at the include location, never synthesize unsafe
   // writable blocks. Inline/macro/conditional includes remain source-only with an explicit warning.
   let ci=0;
   for(const block of blocks){
    while(ci<includes.length&&includes[ci].start<block.start){warn('Unsupported include location; not expanded');ci++;}
    const candidates:LiteralCommand[]=[];while(ci<includes.length&&includes[ci].start<block.end)candidates.push(includes[ci++]);
    const cmd=candidates.length===1?candidates[0]:undefined;
    const pure=cmd&&allowed(cmd)&&!text.slice(block.start,cmd.start).trim()&&!text.slice(cmd.end,block.end).trim();
    if(pure&&cmd){const target=await resolve(file,cmd.value,'.tex');if(target)await visit(target,depth+1);continue;}
    if(candidates.length)warn('Unsupported inline, conditional or grouped include; not expanded');
    order.push({uri,block});
   }
   if(ci<includes.length)warn('Unmapped include location; not expanded');
   for(const cmd of cmds){
    if(cmd.name==='includeonly'){warn('includeonly is not evaluated; static project order includes all literal files');continue;}
    if(!BIB.has(cmd.name)||!allowed(cmd))continue;
    for(const v of cmd.name==='bibliography'?cmd.value.split(','):[cmd.value]){
     if(bibFiles.length>=MAX_BIB){warn('Bibliography file limit reached');break;}
     const p=await resolve(file,v,'.bib');if(!p||seenBib.has(identity(p)))continue;seenBib.add(identity(p));
     try{bibFiles.push({uri:pathToFileURL(p).href,text:await read(p)});}catch{warn('Cannot read bounded UTF-8 bibliography');}
    }
   }
  }finally{active.delete(key);}
 }
 await visit(entry,0);return {rootPath:root,entryPath:entry,files,order,bibFiles,warnings:[...new Set(warnings)]};
}
