import { createHash } from "node:crypto";
import type { ProviderConfig, TranslationInput } from "./provider";

export interface CacheEntry { key: string; value: string }
export type LegacyConfig = Pick<ProviderConfig,"mode"|"baseUrl"|"model"|"jsonMode"|"glossary"|"styleRules">;
export interface LegacyProfile extends LegacyConfig {
  jsonMode: boolean; glossary: Record<string,string>; styleRules: string[];
}
export const MAX_VALUE_CHARS = 256_000;
const LOCK_RX=/\[\[LOCK_[A-Za-z0-9_-]+\]\]/g;
function sha(payload:unknown):string{return createHash("sha256").update(JSON.stringify(payload),"utf8").digest("hex");}
function sortEntries(record:Record<string,string>|undefined):Array<[string,string]>{
  return Object.entries(record??{}).sort(([a],[b])=>a<b?-1:a>b?1:0);
}

/** Permanent semantic translation identity. Provider/model, endpoint, glossary and sampling
 * settings are never identity dimensions; changing them affects future untranslated prose,
 * not existing successful translations. Lock IDs are canonical source-map IDs, not block IDs. */
export function cacheKey(config:Pick<ProviderConfig,"mode">|ProviderConfig,input:TranslationInput,lockKinds?:readonly string[]):string{
  const count=input.text.match(LOCK_RX)?.length??0;
  if(lockKinds!==undefined&&lockKinds.length!==count)throw new Error("Translation lock mapping does not match canonical text.");
  const shape=lockKinds===undefined?(count?null:[]):Array.from(lockKinds);
  return sha(["translation-memory",2,input.direction==="zh-to-en"?"zh-CN->en":"en->zh-CN","source-map-LOCK-v1",
    config.mode==="mock"?"mock":"real",input.text,input.context??"",shape]);
}

/** EXACT historical v1 hash. Keep this byte-for-byte payload order and values unchanged;
 * never add current provider settings or API keys. This function intentionally performs
 * no normalization beyond the original v1 trim, Boolean and key sort. */
export function legacyCacheKey(config:LegacyConfig|ProviderConfig,input:TranslationInput):string{
  if(input.direction==="zh-to-en")throw new Error("Reverse translations have no legacy cache identity.");
  const payload=[
    "translation",1,"faithful-academic-translation-v1",
    config.mode,config.baseUrl.trim(),config.model.trim(),Boolean(config.jsonMode),
    sortEntries(config.glossary),config.styleRules??[],input.text,input.context??"",
  ];
  return sha(payload);
}
function boundedText(x:unknown,max=8192):x is string{
  return typeof x==="string"&&x.length<=max&&!/[\u0000-\u001F\u007F-\u009F]/u.test(x);
}
function boundedConfigText(x:unknown,max=8192):x is string{
  return typeof x==="string"&&x.length<=max&&!/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F-\u009F]/u.test(x);
}
/** Capture the minimum non-secret legacy hash fields. Never copy config objects wholesale:
 * runtime callers may carry credentials. Invalid/userinfo/query/fragment endpoints are not
 * archived because they are not demonstrably credential-free. */
export function legacyProfile(config:LegacyConfig|unknown):LegacyProfile|undefined{
  if(!config||typeof config!=="object")return undefined;
  const c=config as Partial<LegacyConfig>;
  if(c.mode!=="mock"&&c.mode!=="openai"||!boundedText(c.baseUrl,4096)||!boundedText(c.model,512))return undefined;
  const baseUrl=c.baseUrl.trim(),model=c.model.trim();
  if(!baseUrl||c.mode==="openai"&&!model)return undefined;
  let url:URL;
  try{url=new URL(baseUrl);}catch{return undefined;}
  if(!["http:","https:"].includes(url.protocol)||!url.hostname||url.username||url.password||url.search||url.hash||baseUrl.includes("?")||baseUrl.includes("#"))return undefined;
  // Also reject recognizable credential-in-path forms. Arbitrary secrets cannot be classified
  // from text, so URLs with nonstandard authentication should not be observed.
  let decodedPath:string;try{decodedPath=decodeURIComponent(url.pathname);}catch{return undefined;}
  if(/(?:^|[\/;])(?:api[-_]?key|apikey|token|access[-_]?token|password|secret|authorization)[\/;=:]|(?:sk|sess)-[A-Za-z0-9_-]{12,}/iu.test(decodedPath))return undefined;
  if(c.jsonMode!==undefined&&typeof c.jsonMode!=="boolean")return undefined;
  const glossary:Record<string,string>=Object.create(null);
  if(c.glossary!==undefined){
    if(!c.glossary||typeof c.glossary!=="object"||Array.isArray(c.glossary))return undefined;
    const entries=Object.entries(c.glossary);
    if(entries.length>4096)return undefined;
    for(const [k,v] of entries){if(!boundedConfigText(k)||!boundedConfigText(v))return undefined;glossary[k]=v;}
  }
  const styleRules:string[]=[];
  if(c.styleRules!==undefined){
    if(!Array.isArray(c.styleRules)||c.styleRules.length>1024)return undefined;
    for(const rule of c.styleRules){if(!boundedConfigText(rule))return undefined;styleRules.push(rule);}
  }
  // Do not canonicalize endpoint via url.href; legacy v1 used the literal trimmed string.
  return {mode:c.mode,baseUrl,model,jsonMode:Boolean(c.jsonMode),glossary,styleRules};
}
/** Stable ID for independently stored profiles; no plaintext credentials or input source. */
export function legacyProfileId(profile:LegacyProfile):string{
  return sha(["legacy-profile-v1",profile.mode,profile.baseUrl,profile.model,profile.jsonMode,sortEntries(profile.glossary),profile.styleRules]);
}

/** In-memory compatibility view (unbounded in count). Owner controls persistence and explicit
 * clearing. The old optional capacity argument is accepted for existing callers but is no
 * longer an eviction instruction: permanent successful translations must not age out. */
export class TranslationCache {
  private readonly entries=new Map<string,string>();
  constructor(_legacyCapacity?:number){}
  get size():number{return this.entries.size;}
  get(key:string):string|undefined{return this.entries.get(key);}
  set(key:string,value:string):void{
    if(typeof key!=="string"||!key||key.length>1024||typeof value!=="string"||value.length>MAX_VALUE_CHARS)return;
    this.entries.set(key,value);
  }
  clear():void{this.entries.clear();}
  snapshot():CacheEntry[]{return [...this.entries].map(([key,value])=>({key,value}));}
  restore(snapshot:unknown):void{
    if(!Array.isArray(snapshot))return;
    this.clear();
    for(const entry of snapshot){
      if(!entry||typeof entry!=="object")continue;
      const {key,value}=entry as Partial<CacheEntry>;
      if(typeof key==="string"&&typeof value==="string")this.set(key,value);
    }
  }
}


