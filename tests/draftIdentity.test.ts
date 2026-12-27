import test from 'node:test';
import assert from 'node:assert/strict';
import {parseSource, hashText} from '../src/core/sourcemap';
import {bindDraft, intactDraft, matchesBase, matchesResearch, researchBinding} from '../src/host/draftIdentity';
import type {StoredDraft} from '../src/host/store';

const uri='file:///paper.tex',source='Read \\href{url}{same} same $x$$y$ same.';
const block=parseSource(source,uri)[0];
const base:StoredDraft={uri,id:'b1',kind:block.kind,source,sourceStart:0,sourceEnd:source.length,
  baseHash:block.rawHash,baseDocumentHash:hashText(source),baseChinese:'原译',text:'草稿',revision:1,savedAt:1,operationType:'revise'};

test('draft identity covers positions even for repeated strings and rejects missing or re-assigned targets',()=>{
 const d={...base,atomEdits:[{id:'a7',text:'z'}]};
 assert.equal(matchesBase(d,block),false);
 bindDraft(d,block);
 assert.ok(matchesBase(JSON.parse(JSON.stringify(d)),block));
 const reordered=structuredClone(block);
 const [,a,b]=reordered.slots;
 assert.equal(a.text,b.text);
 [a.start,b.start]=[b.start,a.start];[a.end,b.end]=[b.end,a.end];
 assert.equal(matchesBase(d,reordered),false);
 assert.equal(matchesBase({...d,atomEdits:[{id:'a6',text:'z'}]},block),false);
 assert.equal(intactDraft({...d,sourceStart:7,sourceEnd:source.length+7}),false);
 assert.equal(intactDraft({...d,targetHash:undefined}),false);
});

test('prepared research binds exact slot, changes, operation, document and current source map',()=>{
 const d:StoredDraft={...base};
 bindDraft(d,block);
 const p:NonNullable<StoredDraft['preparedResearch']>={id:'op',summary:'polish',baseHash:block.rawHash,
   documentHash:hashText(source),start:0,end:source.length,changes:[{slotId:'s3',expectedOldText:'same',replacement:'other'}]};
 d.preparedResearch=p;
 assert.equal(matchesResearch(d,block,p.documentHash),false);
 p.binding=researchBinding(d,block);
 assert.ok(matchesResearch(JSON.parse(JSON.stringify(d)),block,p.documentHash));
 assert.equal(matchesResearch(d,block,hashText(source+' ')),false);
 assert.equal(matchesResearch(d,{...block,slots:block.slots.slice(1)},p.documentHash),false);
 assert.equal(matchesResearch({...d,preparedResearch:{...p,id:'reused'}},block,p.documentHash),false);
 p.changes[0].slotId='s2';
 assert.equal(matchesResearch(d,block,p.documentHash),false);
});

test('three-way merge separately binds the new English source, with the original draft retained',()=>{
 const d:StoredDraft={...base};bindDraft(d,block);
 const updated=source.replace('Read','See'),next=parseSource(updated,uri)[0];
 const p:NonNullable<StoredDraft['preparedResearch']>={id:'op',summary:'merge',baseHash:next.rawHash,
   documentHash:hashText(updated),start:0,end:updated.length,changes:[{slotId:'s3',expectedOldText:'same',replacement:'other'}]};
 d.preparedResearch=p;p.binding=researchBinding(d,next);
 assert.ok(matchesResearch(d,next,p.documentHash));
 assert.ok(matchesBase(d,block));assert.equal(matchesBase(d,next),false);
});
