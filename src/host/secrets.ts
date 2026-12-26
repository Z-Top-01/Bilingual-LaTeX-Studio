import { createHash } from 'node:crypto';
/** Distinct endpoint secret identities prevent accidentally sending one provider's key to another. */
export function secretForEndpoint(baseUrl:string):string{
  let normalized=baseUrl.trim().replace(/\/+$/,'');
  try{const u=new URL(normalized);normalized=u.origin+u.pathname.replace(/\/+$/,'');}catch{/* provider will reject malformed URL */}
  return 'bilingualStudio.apiKey.'+createHash('sha256').update(normalized).digest('hex');
}
