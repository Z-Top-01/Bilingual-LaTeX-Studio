import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import {randomUUID} from 'node:crypto';
import type {SmartMacroDecision} from '../core/smartMacro';
const HASH=/^[a-f0-9]{64}$/u;
type Event={revision:number,kind:'claim'|'result'|'pause'|'resume'|'clear',decision?:SmartMacroDecision};
export type SmartMacroRecord={revision:number,attempted:boolean,paused:boolean,cleared:boolean,decision?:SmartMacroDecision};
const empty=():SmartMacroRecord=>({revision:0,attempted:false,paused:false,cleared:false});
const absent=(e:unknown)=>(e as NodeJS.ErrnoException)?.code==='ENOENT';
/** Independent immutable per-signature journal. Claim before model dispatch, never
 * retry uncertain delivery after crash. A clear leaves a tombstone (no recharge).
 * No source, endpoint or provider credential is stored. */
export class SmartMacroStore{
 constructor(private readonly directory:string){}
 private async dir(scope:string,key:string){if(!HASH.test(scope)||!HASH.test(key))throw Error('Invalid smart identity');
  await fs.mkdir(this.directory,{recursive:true,mode:0o700});
  const base=await fs.realpath(this.directory);let d=base;
  for(const part of ['smart-macro-display-v1',scope,key]){d=path.join(d,part);await fs.mkdir(d,{mode:0o700}).catch(e=>{if((e as NodeJS.ErrnoException)?.code!=='EEXIST')throw e;});const s=await fs.lstat(d);if(!s.isDirectory()||s.isSymbolicLink())throw Error('Invalid smart journal');}
  return d;
 }
 private async read(d:string):Promise<SmartMacroRecord>{
  const names=(await fs.readdir(d)).filter(n=>!n.endsWith('.tmp')).sort();if(names.length>4096)throw Error('Smart journal limit');
  const s=empty();for(const [i,n] of names.entries()){
   if(n!==String(i+1).padStart(6,'0')+'.json')throw Error('Invalid smart journal');
   const p=path.join(d,n),st=await fs.lstat(p);if(!st.isFile()||st.isSymbolicLink()||st.size>8192)throw Error('Invalid smart record');
   const e:Event=JSON.parse(await fs.readFile(p,'utf8'));if(e.revision!==i+1||Object.keys(e).some(k=>!['revision','kind','decision'].includes(k)))throw Error('Invalid smart revision');
   if(e.kind==='claim'&&!s.attempted&&!s.paused&&!s.cleared&&!e.decision)s.attempted=true;
   else if(e.kind==='result'&&s.attempted&&!s.decision&&!s.cleared&&!s.paused&&e.decision)s.decision=e.decision;
   else if(e.kind==='pause'&&!e.decision)s.paused=true;
   else if(e.kind==='resume'&&!s.cleared&&!e.decision)s.paused=false;
   else if(e.kind==='clear'&&!e.decision){s.cleared=true;s.paused=true;delete s.decision;}
   else throw Error('Invalid smart transition');
   s.revision=e.revision;
  }return s;
 }
 async load(scope:string,key:string){return this.read(await this.dir(scope,key));}
 async append(scope:string,key:string,expected:number,kind:Event['kind'],decision?:SmartMacroDecision):Promise<boolean>{
  const d=await this.dir(scope,key),s=await this.read(d);if(s.revision!==expected)return false;
  if(kind==='claim'&&(s.attempted||s.paused||s.cleared)||kind==='result'&&(!s.attempted||s.decision||s.paused||s.cleared||!decision)||kind==='resume'&&s.cleared)return false;
  const revision=expected+1;if(revision>4096)return false;
  const target=path.join(d,String(revision).padStart(6,'0')+'.json'),temp=target+'.'+randomUUID()+'.tmp';
  const content=JSON.stringify({revision,kind,...(decision?{decision}:{})});if(Buffer.byteLength(content)>8192)throw Error('Smart record limit');
  try{const f=await fs.open(temp,'wx',0o600);try{await f.writeFile(content,'utf8');await f.sync();}finally{await f.close();}
   try{await fs.link(temp,target);return true;}catch(e){if((e as NodeJS.ErrnoException)?.code==='EEXIST')return false;throw e;}
  }finally{await fs.unlink(temp).catch(e=>{if(!absent(e))throw e;});}
 }
}
