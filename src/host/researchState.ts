import type {TextEdit} from '../core/safety';
import {hashText} from '../core/sourcemap';
export interface ResearchAnnotation {id:string;uri:string;hash:string;start:number;end:number;text:string;at:number}
export interface RevisionFragment {start:number;end:number;before:string;after:string}
export interface ResearchRevision {id:string;uri:string;blockId:string;summary:string;at:number;beforeHash:string;afterHash:string;fragments:RevisionFragment[]}
export function revisionFragments(original:string,edits:readonly TextEdit[]):RevisionFragment[]{
  const sorted=[...edits].sort((a,b)=>a.start-b.start||a.end-b.end);let shift=0,previousEnd=-1;
  return sorted.map(e=>{
    if(!Number.isSafeInteger(e.start)||!Number.isSafeInteger(e.end)||e.start<previousEnd||e.start<0||e.end<e.start||e.end>original.length)throw new Error('Invalid revision fragment');
    const start=e.start+shift,before=original.slice(e.start,e.end);
    previousEnd=e.end;shift+=e.text.length-before.length;return {start,end:start+e.text.length,before,after:e.text};
  });
}
export function inverseRevision(current:string,r:ResearchRevision):{edits:TextEdit[];result:string}{
  if(hashText(current)!==r.afterHash)throw new Error('当前文件已继续修改；不能安全恢复此历史版本。');
  const fragments=[...r.fragments].sort((a,b)=>a.start-b.start||a.end-b.end);let end=-1;
  const raw=fragments.map(f=>{
    if(!Number.isSafeInteger(f.start)||!Number.isSafeInteger(f.end)||f.start<0||f.end<f.start||f.end>current.length||f.start<end||current.slice(f.start,f.end)!==f.after)throw new Error('历史区间与当前文件不符。');
    end=f.end;return {start:f.start,end:f.end,text:f.before};
  });
  const edits:TextEdit[]=[];for(const e of raw){const last=edits.at(-1);if(last&&last.end===e.start){last.end=e.end;last.text+=e.text;}else edits.push({...e});}
  let result=current;for(const e of edits.slice().reverse())result=result.slice(0,e.start)+e.text+result.slice(e.end);
  if(hashText(result)!==r.beforeHash)throw new Error('历史还原完整性校验失败。');
  return {edits,result};
}
export function validTerm(key:unknown,text:unknown):key is string{
  return typeof key==='string'&&typeof text==='string'&&key.trim().length>0&&key.length<=200&&text.trim().length>0&&text.length<=400&&!/[\\\u0000-\u001f]/u.test(key+text)&&!['__proto__','constructor','prototype'].includes(key.trim());
}
