/** Read only literal labels emitted by LaTeX. No macros, execution, paths,
 * linked aux files or text from titles/authors are interpreted. */
export interface CompiledReferences { labels:Record<string,string>; citations:Record<string,string> }
const KEY=/^[A-Za-z0-9:._+\/-]{1,160}$/u;
const VALUE=/^(?:[0-9]+(?:[.:-][0-9]+)*|[A-Za-z](?:[.:-][0-9]+)*|[IVXLCDMivxlcdm]{1,12}|[A-Za-z][0-9]+(?:[.:-][0-9]+)*)$/u;
export const MAX_AUX_BYTES=2*1024*1024;
export function parseCompiledReferences(text:string):CompiledReferences {
  const labels:Record<string,string>=Object.create(null),citations:Record<string,string>=Object.create(null);
  const conflicts=new Set<string>();
  if(text.length>MAX_AUX_BYTES)return {labels,citations};
  for(const line of text.split(/\r\n|\n|\r/u)){
    // hyperref \newlabel{key}{{number}{page}{title}{anchor}{...}}
    // natbib \bibcite{key}{{number}{year}{authors}...} or {number}
    const m=/^\s*\\(newlabel|bibcite)\{([^{}\r\n]+)\}\{\{?([^{}\r\n]+)\}/u.exec(line);
    if(!m)continue;
    const [,kind,key,value]=m;
    if(!KEY.test(key)||!VALUE.test(value)||value.length>40)continue;
    const target=kind==='newlabel'?labels:citations, token=kind+':'+key;
    if(conflicts.has(token))continue;
    if(Object.hasOwn(target,key)&&target[key]!==value){delete target[key];conflicts.add(token);continue;}
    target[key]=value;
    if(Object.keys(labels).length+Object.keys(citations).length>5000)break;
  }
  return {labels,citations};
}