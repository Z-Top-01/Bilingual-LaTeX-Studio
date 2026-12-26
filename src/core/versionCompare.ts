import type { ProjectSnapshot } from './project';
import type { SourceBlock } from './sourcemap';
export interface VersionChange {kind:'unchanged'|'modified'|'added'|'deleted';before?:SourceBlock;after?:SourceBlock}
const key=(b:SourceBlock)=>b.kind+'\0'+b.source;
function positions(a:SourceBlock[]):Map<string,number[]>{const map=new Map<string,number[]>();a.forEach((b,i)=>{const k=key(b);const p=map.get(k)??[];p.push(i);map.set(k,p);});return map;}
function words(s:string){return new Set(s.toLowerCase().match(/[\p{L}\p{N}_]+/gu)??[]);}
function similar(a:SourceBlock,b:SourceBlock){
 if(a.kind!==b.kind||!a.editable||!b.editable||Math.max(a.source.length,b.source.length)>100_000)return false;
 const x=words(a.source),y=words(b.source);if(Math.min(x.size,y.size)<3)return false;
 let n=0;for(const w of x)if(y.has(w))n++;return n/Math.max(x.size,y.size)>=.55;
}
/** Compare only same relative file. Exact anchors are unique in both editions and
 * monotonically ordered. Ambiguous duplicate/moved text remains deletion/addition;
 * only isolated similar 1-to-1 editable gaps receive a 'modified' pairing. */
function compareFile(old:SourceBlock[],now:SourceBlock[]):VersionChange[]{
 const x=positions(old),y=positions(now),pairs:[number,number][]=[];
 for(const [k,p] of x){const q=y.get(k);if(p.length===1&&q?.length===1)pairs.push([p[0],q[0]]);}
 pairs.sort((a,b)=>a[0]-b[0]);
 // O(n log n) LIS over target positions; never pair reordered blocks as modified.
 const tails:number[]=[],previous:number[]=[];
 for(let i=0;i<pairs.length;i++){let l=0,r=tails.length;while(l<r){const m=(l+r)>>1;if(pairs[tails[m]][1]<pairs[i][1])l=m+1;else r=m;}previous[i]=l?tails[l-1]:-1;tails[l]=i;}
 const anchors:[number,number][]=[];for(let i=tails.at(-1)??-1;i>=0;i=previous[i])anchors.push(pairs[i]);anchors.reverse();anchors.push([old.length,now.length]);
 const out:VersionChange[]=[];let oi=0,ni=0;
 for(const [a,b] of anchors){
  const before=old.slice(oi,a),after=now.slice(ni,b);
  // Do not disguise duplicated exact content, deleted/reinserted content or a move as a revision.
  if(before.length===after.length&&before.every((v,j)=>key(v)===key(after[j]))) {for(let j=0;j<before.length;j++)out.push({kind:'unchanged',before:before[j],after:after[j]});}
  else if(before.length===1&&after.length===1&&x.get(key(before[0]))?.length===1&&y.get(key(after[0]))?.length===1&&!y.has(key(before[0]))&&!x.has(key(after[0]))&&similar(before[0],after[0]))out.push({kind:'modified',before:before[0],after:after[0]});
  else {for(const v of before)out.push({kind:'deleted',before:v});for(const v of after)out.push({kind:'added',after:v});}
  if(a<old.length&&b<now.length)out.push({kind:'unchanged',before:old[a],after:now[b]});oi=a+1;ni=b+1;
 }
 return out;
}
export function compareProjects(old:ProjectSnapshot,current:ProjectSnapshot):VersionChange[]{
 const prev=new Map(old.files.map(f=>[f.path===old.entryPath?'\0entry':f.label,f]));
 const next=new Map(current.files.map(f=>[f.path===current.entryPath?'\0entry':f.label,f]));const out:VersionChange[]=[];
 const included=(p:ProjectSnapshot,uri:string)=>p.order.filter(x=>x.uri===uri).map(x=>x.block);
 for(const [name,f] of next){const a=prev.get(name);out.push(...compareFile(a?included(old,a.uri):[],included(current,f.uri)));}
 for(const [name,f] of prev)if(!next.has(name))out.push(...compareFile(included(old,f.uri),[]));
 return out;
}
