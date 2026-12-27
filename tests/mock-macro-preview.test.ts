import test from 'node:test';
import assert from 'node:assert/strict';
import {createProvider,ProviderError} from '../src/core/provider';
import {isPlainMacroPreviewText} from '../src/host/macroPreviewTranslation';
const cfg={mode:'mock' as const,baseUrl:'',model:'',apiKey:'',timeoutMs:1000};
test('actual built-in Mock macro plain preview only returns known bilingual examples',async()=>{
 const provider=createProvider(cfg),signal=new AbortController().signal,blockId='macro-compatibility-preview';
 const value=await provider.translate({text:'gentle example',blockId},signal);
 assert.equal(value,'\u6e29\u548c\u793a\u4f8b');assert.ok(isPlainMacroPreviewText(value));
 const reverse=await provider.translate({text:value,blockId,direction:'zh-to-en'},signal);
 assert.equal(reverse,'gentle example');assert.ok(isPlainMacroPreviewText(reverse));
 await assert.rejects(provider.translate({text:'unknown invented neutral prose',blockId},signal),e=>e instanceof ProviderError&&e.code==='SCHEMA'&&/Offline Mock/.test(e.message));
 const old=await provider.translate({text:'unknown invented neutral prose',blockId:'ordinary'},signal);
 assert.match(old,/\u6a21\u62df\u8bd1\u6587/);
});
