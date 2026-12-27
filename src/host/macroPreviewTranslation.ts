import {createHash} from 'node:crypto';
import {storedDirection,type TranslationDirection} from '../core/direction';
import {MacroRuleStore,MacroRuleConflict} from './macroRuleStore';
import {matchingMacroRule,type MacroCandidate,type MacroRule} from '../core/macroCompatibility';

export interface MacroPreviewTarget {candidate:MacroCandidate;argument:string;argumentIndex:number;sourceHash:string;direction?:TranslationDirection}
export interface MacroPreviewRequest {explicit:true;scopeHash:string;expectedRevision:number;signal?:AbortSignal;direction?:TranslationDirection}
export type MacroPreviewTranslate=(input:{text:string;key:string;signal?:AbortSignal;validate:(value:string)=>boolean;isCurrent:()=>Promise<boolean>})=>Promise<string>;
const HASH=/^[a-f0-9]{64}$/u;
export function macroPreviewCacheKey(argument:string,direction:TranslationDirection='en-to-zh'):string{
 const d=storedDirection(direction);if(!d)throw Error('Invalid macro translation direction');
 return createHash('sha256').update(d==='en-to-zh'?'bls-macro-preview-v1\0'+JSON.stringify([argument]):'bls-macro-preview-v2\0'+JSON.stringify([d,argument])).digest('hex');
}
// Refuse math, code, digits, URLs, marker syntax, and multiline text. Nothing
// protected is sent. A literal alphabetic phrase is not interpreted as TeX.
export function isPlainMacroPreviewText(value:unknown):value is string{
 return typeof value==='string'&&value.length<=512&&/\p{L}/u.test(value)&&
 /^[\p{L}\p{M} \t.,;:!?'"’“”()（）。，；：！？、\-–—]+$/u.test(value)&&
 !/\b(?:https?|www)\b|[A-Za-z]\.[A-Za-z]|\bLOCK[_-]/iu.test(value);
}
/** Language checks apply only to plain argument previews. Forward legacy
 * read-only preview can show an untranslated proper name, but it is not
 * trusted as editable target-language prose. Reverse must contain English
 * Latin-script letters without Han or another script's letters. */
export function isMacroSourceText(value:unknown,direction:TranslationDirection='en-to-zh'):value is string{
 const d=storedDirection(direction);return !!d&&isPlainMacroPreviewText(value)&&(d==='zh-to-en'?/\p{Script=Han}/u.test(value):/\p{Script=Latin}/u.test(value)&&!/\p{Script=Han}/u.test(value));
}
export function isMacroTargetText(value:unknown,direction:TranslationDirection='en-to-zh'):value is string{
 const d=storedDirection(direction);if(!d||!isPlainMacroPreviewText(value))return false;
 if(d==='en-to-zh')return /\p{Script=Han}/u.test(value);
 return /[A-Za-z]/u.test(value)&&Array.from(value).every(c=>!/\p{L}/u.test(c)||/\p{Script=Latin}/u.test(c));
}
export function isMacroPreviewOutput(value:unknown,direction:TranslationDirection='en-to-zh'):value is string{
 const d=storedDirection(direction);return !!d&&(d==='en-to-zh'?isPlainMacroPreviewText(value):isMacroTargetText(value,d));
}
function aborted(signal?:AbortSignal){if(signal?.aborted)throw new DOMException('Macro preview cancelled','AbortError');}
function validateTarget(target:MacroPreviewTarget,rule:MacroRule,direction:TranslationDirection){
 return !!target&&storedDirection(target.direction)===direction&&HASH.test(target.sourceHash)&&matchingMacroRule(target.candidate,rule)&&
 ['text','text-format'].includes(rule.category)&&
 typeof target.argumentIndex==='number'&&Number.isInteger(target.argumentIndex)&&
 !!rule.textArgs?.includes(target.argumentIndex)&&isMacroSourceText(target.argument,direction);
}
/** Only explicit user requests enter here. Host currentTarget must read the
 * current in-memory canonical candidate and select the exact approved text
 * argument, not trust message text. Host translate is its existing guarded
 * local cache/consent/offline/limiter/provider callback, never a direct fetch.
 * No source mutation, no automatic invocation, and late results are discarded. */
export async function translateMacroPreview(request:MacroPreviewRequest,store:MacroRuleStore,currentTarget:()=>MacroPreviewTarget|undefined,translate:MacroPreviewTranslate):Promise<string>{
 if(request.explicit!==true)throw new Error('Explicit macro preview translation required');
 const direction=storedDirection(request.direction);if(!direction)throw new Error('Invalid macro translation direction');
 aborted(request.signal);
 const snapshot=await store.load(request.scopeHash);if(snapshot.revision!==request.expectedRevision)throw new MacroRuleConflict();
 const target=currentTarget();if(!target)throw new Error('Macro preview target no longer exists');
 const entry=snapshot.entries.find(e=>e.rule.name===target.candidate.name);
 if(!entry?.enabled||!validateTarget(target,entry.rule,direction))throw new Error('Macro preview target is not a current approved plain text argument');
 const key=macroPreviewCacheKey(target.argument,direction);
 // Capture immutable evidence before entering any asynchronous host callback.
 const evidence=JSON.stringify([direction,target.sourceHash,target.candidate.name,target.candidate.fingerprint,target.argumentIndex,target.argument]);
 const isCurrent=async()=>{
  if(request.signal?.aborted)return false;
  const after=await store.load(request.scopeHash),live=currentTarget();
  return after.revision===snapshot.revision&&!!live&&validateTarget(live,entry.rule,direction)&&
   JSON.stringify([storedDirection(live.direction),live.sourceHash,live.candidate.name,live.candidate.fingerprint,live.argumentIndex,live.argument])===evidence;
 };
 if(!await isCurrent())throw new MacroRuleConflict();
 const translation=await translate({text:target.argument,key,signal:request.signal,validate:value=>isMacroPreviewOutput(value,direction),isCurrent});
 aborted(request.signal);if(!await isCurrent())throw new MacroRuleConflict();
 if(!isMacroPreviewOutput(translation,direction))throw new Error('Invalid plain macro preview translation');
 return translation;
}
