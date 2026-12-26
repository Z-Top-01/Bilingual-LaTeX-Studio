import { literalCommands,type ProjectSnapshot,type BibliographyFile } from './project';
import type { SourceBlock } from './sourcemap';
export type ResearchKind='label'|'reference'|'citation'|'bibliography'|'formula';
export interface ResearchEntry {kind:ResearchKind;key:string;uri:string;start:number;end:number;text:string;blockId?:string;role?:'possible-definition'|'occurrence'}
export interface ResearchIndex {entries:ResearchEntry[];byKey:Map<string,ResearchEntry[]>;warnings:string[]}
const KEY=/^[\p{L}\p{N}:._+\/-]{1,160}$/u;
const REFS=new Set(['ref','ref*','eqref','pageref','pageref*','autoref','autoref*','cref','Cref','vref','Vref']);
const CITES=new Set(['cite','citep','citet','citealp','citeauthor','citeyear','citeyearpar','Citet','Citep','Citeauthor','parencite','textcite','autocite','footcite','nocite','cite*','citep*','citet*']);
const NAMES=new Set(['label','bibitem',...REFS,...CITES]);
const MAX_ENTRIES=30_000;
function excerpt(s:string){return s.length<=1000?s:s.slice(0,1000)+'…';}
/** BibTeX literal entry headers only, no macro expansion, file lookup or execution.
 * Walk balanced entry braces/parentheses to avoid false @foo entries inside values. */
function bibEntries(file:BibliographyFile):ResearchEntry[]{
 const s=file.text,out:ResearchEntry[]=[];
 for(let i=0;i<s.length;){
  if(s[i]==='%'){while(i<s.length&&!/[\r\n]/u.test(s[i]))i++;continue;}
  if(s[i]!=='@'){i++;continue;}
  const start=i,m=/^@([A-Za-z]+)\s*([({])\s*/u.exec(s.slice(i,i+4096));if(!m){i++;continue;}
  const type=m[1].toLowerCase(),open=m[2],close=open==='{'?'}':')';let depth=1,j=i+m[0].length,brace=0,quote=false;
  for(;j<s.length;j++){
   if(s[j]==='\\'){j++;continue;}
   if(s[j]==='"'&&brace===0){quote=!quote;continue;}
   if(open==='('){if(s[j]==='{'){brace++;continue;}if(s[j]==='}'&&brace){brace--;continue;}}
   if(quote||brace)continue;if(s[j]===open)depth++;if(s[j]===close&&--depth===0)break;
  }
  if(j>=s.length)break;const end=j+1;
  const header=s.slice(i+m[0].length,end),k=/^([^,\s{}()]+)\s*,/u.exec(header)?.[1];
  if(k&&KEY.test(k)&&!['comment','preamble','string'].includes(type))out.push({kind:'bibliography',key:k,uri:file.uri,start,end,text:excerpt(s.slice(start,end))});
  i=end;if(out.length>=MAX_ENTRIES)break;
 }
 return out;
}
function mathRegions(block:SourceBlock):Array<{start:number;end:number;text:string}>{
 if(block.kind==='math')return [{start:block.start,end:block.end,text:block.source}];
 return block.atoms.filter(a=>a.kind==='math').map(a=>({start:a.start,end:a.end,text:a.text}));
}
const GREEK=new Set('alpha beta gamma delta epsilon varepsilon zeta eta theta vartheta iota kappa varkappa lambda mu nu xi omicron pi varpi rho varrho sigma varsigma tau upsilon phi varphi chi psi omega Gamma Delta Theta Lambda Xi Pi Sigma Upsilon Phi Psi Omega'.split(' '));
function formulaBody(raw:string):string{
 let body=raw.trim();const pairs=[['$$','$$'],['\\[','\\]'],['\\(','\\)'],['$','$']];
 for(const [start,end] of pairs)if(body.startsWith(start)&&body.endsWith(end))return body.slice(start.length,-end.length).trim();
 const env=/^\\begin\s*\{([A-Za-z*]+)\}/u.exec(body);if(env){const close='\\end{'+env[1]+'}';if(body.endsWith(close))body=body.slice(env[0].length,-close.length);}
 return body.trim();
}
function formulaKeys(raw:string):{key:string;role?:'possible-definition'|'occurrence'}[]{
 // Exact literal math body and common Greek/single-letter tokens are textual
 // occurrence aids, not semantic algebra or inferred definitions. Ignore label,
 // reference and prose/text wrappers to avoid false symbols inside metadata.
 let body=formulaBody(raw).replace(/\\(?:label|ref|eqref|cite|tag|text|textrm|textnormal|textup|operatorname)\*?\s*\{[^{}]*\}/gu,'').trim();
 body=body.replace(/(^|[^\\])%[^\r\n]*/gu,'$1');const out:{key:string;role?:'possible-definition'|'occurrence'}[]=[];
 if(body&&body!==raw)out.push({key:body});
 const lhs=/^\s*((?:\\[A-Za-z]+|[A-Za-z])(?:_\{?[A-Za-z0-9]+\}?)?)\s*=/u.exec(body)?.[1];
 const seen=new Set<string>();
 for(const m of body.matchAll(/\\([A-Za-z]+)|([A-Za-z]+)(?![A-Za-z])/gu)){
  const base=m[1]?(GREEK.has(m[1])?'\\'+m[1]:undefined):m[2]?.length===1?m[2]:undefined;if(!base)continue;
  const suffix=/^_\{?[A-Za-z0-9]+\}?/u.exec(body.slice(m.index!+m[0].length))?.[0];
  for(const key of suffix?[base,base+suffix]:[base])if(!seen.has(key)&&key!==body&&key!==raw){seen.add(key);out.push({key,role:lhs===key?'possible-definition':'occurrence'});}
 }
 return out;
}
export function buildResearchIndex(project:ProjectSnapshot,bibFiles:BibliographyFile[]=project.bibFiles):ResearchIndex{
 const entries:ResearchEntry[]=[],byKey=new Map<string,ResearchEntry[]>(),warnings:string[]=[];
 const add=(e:ResearchEntry)=>{if(entries.length>=MAX_ENTRIES)return;entries.push(e);const list=byKey.get(e.key)??[];list.push(e);byKey.set(e.key,list);};
 for(const f of project.files){
  const blocks=f.blocks,commands=literalCommands(f.text,NAMES);let bi=0;
  for(const c of commands){
   while(bi<blocks.length&&blocks[bi].end<=c.start)bi++;const b=blocks[bi];
   if(c.conditional||!b||c.start<b.start||c.end>b.end||b.kind==='structure')continue;
   // Grouped references in readable wrappers/captions are acceptable. Raw macro
   // definition blocks and arbitrary hidden source are not a navigable definition.
   if(c.groupDepth&&b.kind==='readonly')continue;
   const kind:ResearchKind=c.name==='label'?'label':c.name==='bibitem'?'bibliography':REFS.has(c.name)?'reference':'citation';
   for(const key of c.value.split(',').map(x=>x.trim())){
    if(!KEY.test(key))continue;add({kind,key,uri:f.uri,start:c.start,end:c.end,text:excerpt(f.text.slice(c.start,c.end)),blockId:b.id});
   }
  }
  for(const b of blocks)for(const m of mathRegions(b)){
   const raw=m.text.trim();if(raw.length>8192)continue;
   add({kind:'formula',key:raw,uri:f.uri,start:m.start,end:m.end,text:excerpt(m.text),blockId:b.id});
   for(const k of formulaKeys(raw))add({kind:'formula',...k,uri:f.uri,start:m.start,end:m.end,text:excerpt(m.text),blockId:b.id});
   // A label inside a formula links the exact whole formula in addition to the label command.
   for(const c of literalCommands(m.text,new Set(['label'])))if(KEY.test(c.value.trim()))add({kind:'formula',key:c.value.trim(),uri:f.uri,start:m.start,end:m.end,text:excerpt(m.text),blockId:b.id});
  }
 }
 for(const f of bibFiles)for(const e of bibEntries(f))add(e);
 if(entries.length>=MAX_ENTRIES)warnings.push('Research index entry limit reached');
 return {entries,byKey,warnings};
}
/** All exact occurrences returned; duplicate definitions are never auto-selected. */
export function lookupResearch(index:ResearchIndex,key:string):ResearchEntry[]{return [...(index.byKey.get(key)??[])];}
