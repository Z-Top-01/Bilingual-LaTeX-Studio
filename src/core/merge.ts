import { parseSource,type SourceBlock } from "./sourcemap";
import { validateRevision,type RevisionChange } from "./safety";
export interface MergeConflict {start:number;end:number;base:string;current:string;proposed:string;reason:string}
export type MergeResult={status:"merged";result:string;conflicts:[]}|{status:"conflict";conflicts:MergeConflict[]};
type Change={start:number;end:number;text:string};
function diff(a:string,b:string):Change|undefined{
 if(a===b)return undefined;let start=0,end=a.length,be=b.length;
 while(start<end&&start<be&&a[start]===b[start])start++;
 while(end>start&&be>start&&a[end-1]===b[be-1]){end--;be--;}
 return {start,end,text:b.slice(start,be)};
}
function unique(a:string,c:Change):boolean{
 if(c.end>c.start){const s=a.slice(c.start,c.end);return a.indexOf(s)===c.start&&a.lastIndexOf(s)===c.start;}
 const l=Math.max(0,c.start-12),r=Math.min(a.length,c.start+12),s=a.slice(l,r);
 return !!s&&a.indexOf(s)===l&&a.lastIndexOf(s)===l;
}
function shareShape(a:SourceBlock,b:SourceBlock):boolean{
 return a.kind===b.kind&&a.editable===b.editable&&a.slots.length===b.slots.length&&a.atoms.length===b.atoms.length&&a.slots.every((s,i)=>s.id===b.slots[i].id)&&a.atoms.every((s,i)=>s.id===b.atoms[i].id&&s.kind===b.atoms[i].kind);
}
function overlap(a:Change,b:Change):boolean{
 // Insertion at either changed boundary is ambiguous rather than silently ordered.
 return a.start<=b.end&&b.start<=a.end;
}
/** Conservative three-way merge for an independently generated prose proposal.
 * Does not convert protected atom mutations into new authority. External changes
 * are retained exactly; combined proposed changes must pass the normal validator.
 * A structural or ambiguous edit yields conflict, never a partial result. */
export function mergeRevision(base:string,current:string,proposed:string,uri:string):MergeResult{
 const conflicts:MergeConflict[]=[];
 const conflict=(reason:string,a=base,c=current,p=proposed,start=0,end=base.length):MergeResult=>({status:"conflict",conflicts:[{start,end,base:a,current:c,proposed:p,reason}]});
 if(typeof base!=="string"||typeof current!=="string"||typeof proposed!=="string"||typeof uri!=="string")return conflict("Invalid merge input","","","");
 if(proposed===base||proposed===current)return {status:"merged",result:current,conflicts:[]};
 const old=parseSource(base,uri),now=parseSource(current,uri),plan=parseSource(proposed,uri);
 if(old.length!==now.length||old.length!==plan.length)return conflict("Document block structure differs; manual merge required");
 const changes=new Map<number,RevisionChange[]>(),originalChanges=new Map<number,RevisionChange[]>();
 for(let j=0;j<old.length;j++){
  const a=old[j],b=now[j],p=plan[j];
  if(!shareShape(a,p)||!shareShape(a,b))return conflict("Block or lock identity changed",a.source,b.source,p.source,a.start,a.end);
  if(a.source===p.source)continue;
  if(!a.editable||a.atoms.some((atom,i)=>atom.text!==p.atoms[i].text))return conflict("Proposal changes protected LaTeX or scientific data; explicit manual resolution required",a.source,b.source,p.source,a.start,a.end);
  if(current!==base&&old.filter(x=>x.kind===a.kind&&x.rawHash===a.rawHash).length!==1)return conflict("Repeated source block cannot be uniquely located after independent edits",a.source,b.source,p.source,a.start,a.end);
  const proposedChanges:RevisionChange[]=[],mergedChanges:RevisionChange[]=[];
  for(let k=0;k<a.slots.length;k++){
   const av=a.slots[k],bv=b.slots[k],pv=p.slots[k];
   if(av.text===pv.text)continue;
   proposedChanges.push({slotId:av.id,expectedOldText:av.text,replacement:pv.text});
   if(bv.text===pv.text)continue;
   if(bv.text===av.text){mergedChanges.push({slotId:bv.id,expectedOldText:bv.text,replacement:pv.text});continue;}
   const x=diff(av.text,bv.text)!,y=diff(av.text,pv.text)!;
   if(overlap(x,y)||!unique(av.text,x)||!unique(av.text,y)){
    conflicts.push({start:av.start,end:av.end,base:av.text,current:bv.text,proposed:pv.text,reason:"Overlapping or ambiguous edits in one prose slot"});continue;
   }
   const shift=x.end<=y.start?x.text.length-(x.end-x.start):0;
   const merged=bv.text.slice(0,y.start+shift)+y.text+bv.text.slice(y.end+shift);
   mergedChanges.push({slotId:bv.id,expectedOldText:bv.text,replacement:merged});
  }
  if(proposedChanges.length)originalChanges.set(j,proposedChanges);
  if(mergedChanges.length)changes.set(j,mergedChanges);
 }
 if(conflicts.length)return {status:"conflict",conflicts};
 // Independently prove the entire proposed file is exactly the permitted prose edits.
 // validateRevision disallows new numeric/TeX tokens, so use the minimally differing
 // substring to avoid presenting unchanged surrounding prose as a new fact.
 const minimal=(block:SourceBlock,cs:RevisionChange[]):RevisionChange[]=>cs.map(c=>{
  const d=diff(c.expectedOldText,c.replacement)!;let start=d.start,end=d.end;
  if(start===end){if(start>0)start--;else end++;}
  const prefix=c.expectedOldText.slice(start,d.start),suffix=c.expectedOldText.slice(d.end,end);
  const oldText=c.expectedOldText.slice(start,end),replacement=prefix+d.text+suffix;
  const slot=block.slots.find(s=>s.id===c.slotId)!;
  if(slot.text.indexOf(oldText)!==slot.text.lastIndexOf(oldText))throw Error("Ambiguous exact revision substring");
  return {...c,expectedOldText:oldText,replacement};
 });
 function reproduce(text:string,edits:Map<number,RevisionChange[]>):string{
  let result=text;
  for(const [j,cs] of [...edits].sort((a,b)=>b[0]-a[0])){
   const block=parseSource(result,uri)[j];
   result=validateRevision(result,block,minimal(block,cs)).result;
  }
  return result;
 }
 try{
  if(reproduce(base,originalChanges)!==proposed)return conflict("Proposal includes non-prose source or whitespace changes");
  return {status:"merged",result:reproduce(current,changes),conflicts:[]};
 }catch{return conflict("Merged result cannot be uniquely validated without changing protected source");}
}
