import {test} from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
import {EndpointConsent,endpointIdentity} from '../src/host/endpointConsent';
import {createProvider,ProviderError} from '../src/core/provider';

async function fixture(fn:(dir:string)=>Promise<void>){
  const dir=await fs.mkdtemp(path.join(os.tmpdir(),'bls-consent-'));
  try{await fn(dir);}finally{await fs.rm(dir,{recursive:true,force:true});}
}
test('no grant from saved settings or key, HTTPS and loopback blocked until explicit authorization',()=>fixture(async dir=>{
  const a=new EndpointConsent(dir);
  await fs.writeFile(path.join(dir,'settings.json'),JSON.stringify({providerMode:'openai',baseUrl:'https://example.invalid/v1',apiKey:'synthetic-not-a-key'}));
  assert.equal(await a.isAuthorized('https://example.invalid/v1'),false);
  assert.equal(await a.isAuthorized('http://127.0.0.1:5555/v1'),false);
  await a.authorize('HTTPS://EXAMPLE.INVALID:443/v1/');
  assert.equal(await a.isAuthorized('https://example.invalid/v1'),true);
  assert.equal(await a.isAuthorized('https://example.invalid/v2'),false);
  assert.equal(await a.isAuthorized('https://other.invalid/v1'),false);
  assert.equal(await a.isAuthorized('https://example.invalid/v1?x=y'),false);
  assert.equal(endpointIdentity('https://u:p@example.invalid/v1'),'');
  const data=await fs.readFile(path.join(dir,'endpoint-consent-v1.json'),'utf8');
  assert.ok(!data.includes('example.invalid')&&!data.includes('synthetic'));
}));
test('live second host observes endpoint switch and revoke, malformed record fails closed',()=>fixture(async dir=>{
  const a=new EndpointConsent(dir),b=new EndpointConsent(dir);
  await a.authorize('https://example.invalid/v1');
  assert.equal(await b.isAuthorized('https://example.invalid/v1'),true);
  await b.authorize('http://localhost:1234/v1');
  assert.equal(await a.isAuthorized('https://example.invalid/v1'),false);
  assert.equal(await a.isAuthorized('http://localhost:1234/v1/'),true);
  await a.revoke();assert.equal(await b.isAuthorized('http://localhost:1234/v1'),false);
  await fs.writeFile(path.join(dir,'endpoint-consent-v1.json'),'{"version":1}');
  assert.equal(await a.isAuthorized('https://example.invalid/v1'),false);
}));
test('pre-dispatch gate blocks true fetch and usage event, and rechecks existing provider after revocation',()=>fixture(async dir=>{
  const a=new EndpointConsent(dir),baseUrl='http://localhost:12345/v1';let calls=0;const events:unknown[]=[];
  const fake=async()=>{calls++;return Response.json({choices:[{message:{content:'{"translation":"Translated example."}'}}]})};
  const p=createProvider({mode:'openai',baseUrl,model:'mock-integration',apiKey:'',timeoutMs:3000},fake as typeof fetch,e=>{events.push(e);},async()=>{
    if(!await a.isAuthorized(baseUrl))throw new ProviderError('CONFIG','API authorization required');
  });
  const input={blockId:'sample',text:'A short example.'},signal=new AbortController().signal;
  await assert.rejects(p.translate(input,signal),e=>e instanceof ProviderError&&e.code==='CONFIG');
  assert.equal(calls,0);assert.equal(events.length,0);
  await a.authorize(baseUrl);await p.translate(input,signal);assert.equal(calls,1);assert.equal(events.length,2);
  await a.revoke();await assert.rejects(p.translate(input,signal),e=>e instanceof ProviderError&&e.code==='CONFIG');
  assert.equal(calls,1);assert.equal(events.length,2);
}));
test('mock provider never invokes authorization or network; fixed explicit synthetic test is separate',async()=>{
  let calls=0,guards=0;
  const mock=createProvider({mode:'mock',baseUrl:'',model:'mock',apiKey:'',timeoutMs:3000},async()=>{calls++;throw Error('Unexpected network');},undefined,async()=>{guards++;throw Error('Unexpected guard');});
  await mock.translate({blockId:'synthetic',text:'This is a test.'},new AbortController().signal);
  assert.equal(calls,0);assert.equal(guards,0);
  const synthetic=createProvider({mode:'openai',baseUrl:'http://localhost:1234/v1',model:'fake',apiKey:'',timeoutMs:3000},async(_url,init)=>{
    calls++;const b=JSON.parse(String(init?.body));assert.equal(JSON.parse(b.messages[1].content).text,'This is a test.');
    return Response.json({choices:[{message:{content:'{"translation":"Synthetic result."}'}}]});
  });
  await synthetic.translate({blockId:'api-settings-connection-test',text:'This is a test.'},new AbortController().signal);
  assert.equal(calls,1);
});

