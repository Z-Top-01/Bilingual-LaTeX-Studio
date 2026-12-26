import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import {createHash,randomUUID} from 'node:crypto';

/** Exact normalized Base URL, never accepts credentials, query or fragment. */
export function endpointIdentity(value:string):string{
  try{
    const u=new URL(value.trim());
    if(u.username||u.password||u.search||u.hash)return '';
    if(u.protocol!=='https:'&&!(u.protocol==='http:'&&['localhost','127.0.0.1','[::1]'].includes(u.hostname)))return '';
    return u.origin+u.pathname.replace(/\/+$/,'');
  }catch{return '';}
}
export function endpointConsentId(value:string):string{
  const endpoint=endpointIdentity(value);
  return endpoint?createHash('sha256').update(endpoint).digest('hex'):'';
}
/** Shared durable grant. A single record is authoritative across extension hosts.
 * No endpoint text, access key, or user content is stored; read errors fail closed.
 * No old key, settings JSON or legacy consent is automatically promoted.
 */
export class EndpointConsent {
  private readonly file:string;
  constructor(private readonly directory:string){this.file=path.join(directory,'endpoint-consent-v1.json');}
  async isAuthorized(value:string):Promise<boolean>{
    const id=endpointConsentId(value);if(!id)return false;
    try{
      const raw=await fs.readFile(this.file,'utf8');
      if(raw.length>256)return false;
      const parsed=JSON.parse(raw);
      return parsed?.version===1&&parsed.endpointId===id;
    }catch{return false;}
  }
  private async write(endpointId:string|null):Promise<void>{
    await fs.mkdir(this.directory,{recursive:true});
    const temp=this.file+'.'+randomUUID()+'.tmp';
    try{
      await fs.writeFile(temp,JSON.stringify({version:1,endpointId}),{flag:'wx',mode:0o600});
      await fs.rename(temp,this.file);
    }finally{await fs.unlink(temp).catch(()=>{});}
  }
  async authorize(value:string):Promise<void>{const id=endpointConsentId(value);if(!id)throw Error('Invalid consent endpoint');await this.write(id);}
  async revoke():Promise<void>{await this.write(null);}
}
