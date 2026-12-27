import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import {randomUUID} from 'node:crypto';
export interface SmartConsentState {revision:number;endpointId:string|null;enabled:boolean}
const HASH=/^[a-f0-9]{64}$/u, MAX=4096;
/** Endpoint-bound, durable opt-in only. Immutable atomic revision slots give
 * competing windows a single CAS winner. No endpoint text, key or source. */
export class SmartMacroConsent {
  readonly directory:string;
  constructor(root:string){this.directory=path.join(root,'smart-macro-consent-v1');}
  private async dir(){await fs.mkdir(this.directory,{recursive:true,mode:0o700});const st=await fs.lstat(this.directory);if(!st.isDirectory()||st.isSymbolicLink())throw Error('Unsafe smart consent storage');return this.directory;}
  private file(dir:string,revision:number){return path.join(dir,String(revision).padStart(6,'0')+'.json');}
  async load():Promise<SmartConsentState>{const dir=await this.dir();const names=(await fs.readdir(dir)).filter(x=>!x.endsWith('.tmp')).sort();if(names.length>MAX||names.some((x,i)=>x!==path.basename(this.file(dir,i+1))))throw Error('Invalid smart consent journal');let result:SmartConsentState={revision:0,endpointId:null,enabled:false};
    for(let i=0;i<names.length;i++){const p=this.file(dir,i+1),st=await fs.lstat(p);if(!st.isFile()||st.isSymbolicLink()||st.size>256)throw Error('Invalid smart consent record');const e=JSON.parse(await fs.readFile(p,'utf8'));if(!e||Object.keys(e).sort().join(',')!=='enabled,endpointId,revision,version'||e.version!==1||e.revision!==i+1||typeof e.enabled!=='boolean'||e.enabled&&e.endpointId===null||e.endpointId!==null&&(typeof e.endpointId!=='string'||!HASH.test(e.endpointId)))throw Error('Invalid smart consent record');result={revision:e.revision,endpointId:e.endpointId,enabled:e.enabled};}
    return result;
  }
  async change(expected:number,endpointId:string|null,enabled:boolean):Promise<SmartConsentState>{if(!Number.isSafeInteger(expected)||expected<0||expected>=MAX||typeof enabled!=='boolean'||enabled&&endpointId===null||endpointId!==null&&!HASH.test(endpointId))throw Error('Invalid smart consent request');const dir=await this.dir(),current=await this.load();if(current.revision!==expected)throw Error('Smart consent changed in another window');if(current.endpointId===endpointId&&current.enabled===enabled)return current;const next={revision:expected+1,endpointId,enabled},target=this.file(dir,next.revision),temp=target+'.'+randomUUID()+'.tmp';try{const fd=await fs.open(temp,'wx',0o600);try{await fd.writeFile(JSON.stringify({version:1,...next}),'utf8');await fd.sync()}finally{await fd.close()};await fs.link(temp,target);return next;}finally{await fs.unlink(temp).catch(()=>{})}}
}
