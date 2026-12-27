import {wrapperDiscovery} from "./wrapperDiscovery";

/** Bounded lexical proof of *names* affected by dynamic declarations.
 * Nothing is expanded or executed. Unknown active name generation/catcodes
 * remain a document-wide hazard. */
export interface StaticDeclaration {name:string;start:number;end:number;body:string;required:number;optionalDefault?:string;form:string;parameterSpec?:string}
export interface MacroHazards {clean:string;globalUnsafe:boolean;tainted:Set<string>;declarations:StaticDeclaration[];masked:boolean;finiteTextKeys:ReadonlyMap<string,ReadonlySet<string>>}
const HAZARD=/\\(?:catcode|csname|endcsname|expandafter|scantokens|directlua|latelua|ExplSyntaxOn|ExplSyntaxOff|@namedef|afterassignment|aftergroup|globaldefs|(?:cs|tl|token)_[A-Za-z_]+:[A-Za-z]+)(?![A-Za-z@])/u;
const MUTATING=/\\(?:newcommand|renewcommand|providecommand|DeclareRobustCommand|(?:New|Renew|Provide|Declare)DocumentCommand|(?:New|Renew|Declare)CommandCopy|def|gdef|edef|xdef|let|futurelet|newif|input|include|write|openout|openin|read)(?![A-Za-z@])/u;
const MAX=2_000_000;
const ws=(t:string,i:number)=>{while(/[ \t\r\n]/u.test(t[i]??""))i++;return i;};
function token(t:string,i:number){return /^\\([A-Za-z@]+|[^\r\n])/u.exec(t.slice(i,i+130));}
export function staticGroup(t:string,start:number,open="{" ,close="}"): {inner:string;end:number}|undefined{
 if(t[start]!==open)return undefined;let d=1,b=0;
 for(let i=start+1;i<t.length&&i-start<=8192;i++){
  if(t[i]==="\\"){const c=token(t,i);if(!c)return undefined;i+=c[0].length-1;continue;}
  if(open==="["){if(t[i]==="{")b++;else if(t[i]==="}"&&--b<0)return undefined;if(b||t[i]==="}")continue;}
  if(t[i]===open)d++;if(t[i]===close&&--d===0)return {inner:t.slice(start+1,i),end:i+1};
 }
}
function readDecl(t:string,start:number):StaticDeclaration|undefined{
 const cmd=/^\\(newcommand|renewcommand|providecommand|DeclareRobustCommand|DeclareMathOperator|DeclarePairedDelimiter|NewDocumentCommand|RenewDocumentCommand|ProvideDocumentCommand|DeclareDocumentCommand|def|gdef|edef|xdef)(?![A-Za-z@])\*?/u.exec(t.slice(start,start+64));if(!cmd)return;
 let i=ws(t,start+cmd[0].length),name="",required=0,optionalDefault:string|undefined,parameterSpec:string|undefined;
 if(t[i]==="{"){const g=staticGroup(t,i),n=g&&/^\\([A-Za-z@]+)$/u.exec(g.inner.trim());if(!g||!n)return;name=n[1];i=ws(t,g.end);}
 else{const n=token(t,i);if(!n||!/[A-Za-z@]/u.test(n[1][0]))return;name=n[1];i=ws(t,i+n[0].length);}
 if(cmd[1]==="DeclarePairedDelimiter"){const a=staticGroup(t,i),b=a&&staticGroup(t,ws(t,a.end));if(!a||!b)return;
  const delimiter=/^(?:\\(?:lvert|rvert|lVert|rVert|langle|rangle|lceil|rceil|lfloor|rfloor)|\\[{}|]|[()[\]|])$/u;
  if(!delimiter.test(a.inner)||!delimiter.test(b.inner))return;
  return {name,start,end:b.end,body:a.inner+"#1"+b.inner,required:1,form:cmd[1]};
 }else if(/DocumentCommand$/u.test(cmd[1])){
  const spec=staticGroup(t,i);if(!spec)return;parameterSpec=spec.inner;i=ws(t,spec.end);
  const normalized=parameterSpec.trim();const optional=/^O\s*\{([^{}]*)\}\s*/u.exec(normalized);
  const rest=optional?normalized.slice(optional[0].length):normalized;
  if(/^(?:m\s*){0,4}$/u.test(rest)){required=(rest.match(/m/g)??[]).length;if(optional)optionalDefault=optional[1];}else required=-1;
 }else if(/def$/u.test(cmd[1])){
  const params=/^[^{}\r\n]{0,80}(?=\{)/u.exec(t.slice(i,i+81))?.[0];if(params===undefined)return;
  parameterSpec=params;i+=params.length;
  required=/^(?:#1(?:#2(?:#3(?:#4)?)?)?)?$/u.test(params)?params.length/2:-1;
 }else{
  if(t[i]==="["){const n=staticGroup(t,i,"[","]");if(!n||!/^[0-4]$/u.test(n.inner.trim()))return;required=Number(n.inner.trim());i=ws(t,n.end);
   if(t[i]==="["){const g=staticGroup(t,i,"[","]");if(!g)return;optionalDefault=g.inner;required--;i=ws(t,g.end);}}
 }
 const body=staticGroup(t,i);if(!body)return;
 return {name,start,end:body.end,body:body.inner,required,optionalDefault,form:cmd[1],parameterSpec};
}
const literal=(s:string)=>s.length<=256&&/^[\p{L}\p{N} \t.,:;()!?\-]+$/u.test(s);
/** A tightly scoped expl3 key panel is a named, unsupported presentation
 * macro, not permission to evaluate arbitrary expl3. Only literal .tl_set:N
 * and .initial:n definitions, and a bounded group using those same variables,
 * are exempted from the *unrelated* ordinary macro hazard. */
function finiteKeysBlock(t:string,start:number,end:number):{names:string[];decls:StaticDeclaration[];namespaces:Set<string>;variables:Set<string>;allowed:Map<string,Set<string>>;displayed:Map<string,Set<string>>}|undefined{
 const body=t.slice(start,end);let i=0;const namespaces=new Set<string>(),variables=new Set<string>(),names:string[]=[],decls:StaticDeclaration[]=[],keysByNamespace=new Map<string,Set<string>>(),allowed=new Map<string,Set<string>>(),keyVars=new Map<string,Map<string,string>>(),displayed=new Map<string,Set<string>>();
 while((i=ws(body,i))<body.length){
  if(body.startsWith("\\keys_define:nn",i)){
   let j=ws(body,i+"\\keys_define:nn".length);const ns=staticGroup(body,j);if(!ns)return;
   if(!/^[A-Za-z][A-Za-z0-9 _/.-]{0,79}$/u.test(ns.inner.trim()))return;
   j=ws(body,ns.end);const keys=staticGroup(body,j);if(!keys)return;
   const re=/\s*([A-Za-z][A-Za-z0-9 _-]*)\s*\.(?:tl_set:N\s*=\s*\\(l_[A-Za-z0-9_]+_tl)|initial:n\s*=\s*\{([A-Za-z0-9 ~,.-]*)\})\s*(?:,|$)/gyu;
   const keyNames=new Set<string>(),vars=new Map<string,string>();let p=0,count=0;while(p<keys.inner.length){re.lastIndex=p;const m=re.exec(keys.inner);if(!m){if(!keys.inner.slice(p).trim())break;return;}keyNames.add(m[1].trim());if(m[2]){if(variables.has(m[2])||vars.has(m[1].trim()))return;variables.add(m[2]);vars.set(m[1].trim(),m[2]);}p=re.lastIndex;if(++count>32)return;}
   if(namespaces.has(ns.inner.trim()))return;namespaces.add(ns.inner.trim());keysByNamespace.set(ns.inner.trim(),keyNames);keyVars.set(ns.inner.trim(),vars);i=keys.end;continue;
  }
  const d=readDecl(body,i);if(!d||!/DocumentCommand$/u.test(d.form)||d.required!==1||d.optionalDefault!==undefined)return;
  let residue=d.body;
  if(!residue.trim().startsWith("\\group_begin:")||!residue.trim().endsWith("\\group_end:"))return;
  let nsUsed:string|undefined;residue=residue.replace(/\\keys_set:nn\s*\{([^{}]+)\}\s*\{#1\}/gu,(_,ns)=>{if(nsUsed||!namespaces.has(ns.trim()))return "\\INVALID";nsUsed=ns.trim();return "";});
    if(!nsUsed)return;allowed.set(d.name,keysByNamespace.get(nsUsed)!);
  const uses=[...residue.matchAll(/\\tl_use:N\s*\\(l_[A-Za-z0-9_]+_tl)/gu)].map(m=>m[1]);
  const mapping=keyVars.get(nsUsed)!;
  // Only explicit one-to-one values actually printed by this finite panel.
  // Duplicated/cross-namespace/undisplayed variables confer no prose authority.
  if(uses.length&&new Set(uses).size===uses.length&&uses.every(v=>[...mapping.values()].includes(v)))
    displayed.set(d.name,new Set([...mapping].filter(([,v])=>uses.includes(v)).map(([k])=>k)));
  residue=residue.replace(/\\tl_use:N\s*\\(l_[A-Za-z0-9_]+_tl)/gu,(_,name)=>variables.has(name)?"":"\\INVALID");
  residue=residue.replace(/\\(?:group_begin:|group_end:|textbf|textit|emph)(?![A-Za-z@])/gu,"");
  if(!/^[\p{L}\p{N} \t\r\n{}~.,:;!?-]*$/u.test(residue))return;
  names.push(d.name);decls.push({...d,start:start+d.start,end:start+d.end});i=d.end;
 }
 return namespaces.size&&names.length?{names,decls,namespaces,variables,allowed,displayed}:undefined;
}
export interface MetadataStorageProof {arity:number;start:number;end:number;destinations:ReadonlySet<string>}
const STORAGE_ONE=new Set("title cntitle zhtitle ctitle entitle engtitle etitle titlecn titleen author cnauthor zhauthor cauthor enauthor eauthor authorcn authoren affiliation address affil cnaffiliation zhaddress cnaddress enaffiliation enaddress enaffil abstract cnabstract zhabstract cabstract enabstract eabstract abstractcn abstracten keyword keywords cnkeywords zhkeywords cnkeyword enkeywords enkeyword ekeywords keywordscn keywordsen AuthorMark TitleMark authorMark titleMark".split(" "));
const STORAGE_TWO=new Set("affiliation address affil cnaffiliation zhaddress cnaddress enaffiliation enaddress enaffil".split(" "));
function proveMetadataStorageClean(clean:string,uncertain:boolean):Map<string,MetadataStorageProof>{
 const result=new Map<string,MetadataStorageProof>();
 if(!/\\(?:gdef|def)\s*\\(?:Stored|Saved|stored|saved|journal@|metadata@|@[A-Za-z])[A-Za-z@]*/u.test(clean))return result;
 if(uncertain||clean.length>MAX||/\\(?:catcode|csname|endcsname|expandafter|scantokens|directlua|latelua|@namedef|afterassignment|aftergroup|globaldefs|ExplSyntaxOn|ExplSyntaxOff)(?![A-Za-z@])/u.test(clean))return result;
 const doc=/^[ \t]*\\begin\s*\{document\}/mu.exec(clean);if(!doc)return result;
 const pre=clean.slice(0,doc.index),counts=new Map<string,number>(),uses=new Map<string,number[]>(),declarationRanges:StaticDeclaration[]=[];
 const top=(at:number)=>{let depth=0;for(let i=0;i<at;){const c=clean[i]==="\\"?token(clean,i):undefined;if(c){i+=c[0].length;continue;}if(clean[i]==="{")depth++;else if(clean[i]==="}"&&--depth<0)return false;i++;}return depth===0;};
 const defs=/\\(?:newcommand|renewcommand|providecommand|DeclareRobustCommand|(?:New|Renew|Provide|Declare)DocumentCommand|(?:New|Renew|Declare)CommandCopy|def|gdef|edef|xdef|let|futurelet|chardef|mathchardef|countdef|dimendef|skipdef|muskipdef|toksdef)\*?\s*(?:\{\s*)?\\([A-Za-z@]+)/gu;
 for(const m of clean.matchAll(defs))counts.set(m[1],(counts.get(m[1])??0)+1);
 for(let i=0;i<clean.length;){const c=clean[i]==="\\"?token(clean,i):undefined;if(c){const d=readDecl(clean,i);if(d){declarationRanges.push(d);i=d.end;continue;}i+=c[0].length;}else i++;}
 // Tokenized exact occurrences, not substring/string matching.
 for(let i=0;i<clean.length;){const c=clean[i]==="\\"?token(clean,i):undefined;if(c){if(/^[A-Za-z@]+$/u.test(c[1])){const list=uses.get(c[1])??[];if(list.length<2048)list.push(i);uses.set(c[1],list);}i+=c[0].length;}else i++;}
 for(const m of pre.matchAll(/^[ \t]*\\(?:newcommand|renewcommand|DeclareRobustCommand)\*?[ \t]*\{\\([A-Za-z@]+)\}[ \t]*\[([123])\][ \t]*(?=\{)/gmu)){
  const name=m[1],arity=Number(m[2]),start=m.index!+m[0].indexOf("\\"),at=m.index!+m[0].length,g=staticGroup(clean,at);
  if(!g||g.end>doc.index||!top(start)||counts.get(name)!==1||!STORAGE_ONE.has(name)||arity===3&&name!=="author"||arity===2&&!STORAGE_TWO.has(name))continue;
  if([...pre.slice(0,start).matchAll(/\\(?:if[A-Za-z@]*|else|fi|begingroup|endgroup|bgroup|egroup)(?![A-Za-z@])/gu)].some(x=>top(x.index!)))continue;
  const rx=/\s*\\(?:gdef|def)\s*\\((?:Stored|Saved|stored|saved|journal@|metadata@)[A-Za-z@]{2,64}|@[A-Za-z@]{2,64})\s*\{#([1-3])\}\s*/gyu,dest=new Set<string>(),seen=new Set<number>();
  let p=0,valid=true;while(p<g.inner.length){rx.lastIndex=p;const x=rx.exec(g.inner);if(!x){valid=false;break;}const n=Number(x[2]),privateAt=x[1].startsWith("@");if(privateAt&&(x[1]!=="@"+name||["title","author","abstract","keyword","keywords","affiliation","address","affil"].includes(name))) {valid=false;break;}if(n>arity||seen.has(n)||dest.has(x[1])||counts.get(x[1])!==1||uses.get(x[1])?.length!==1||STORAGE_ONE.has(x[1])){valid=false;break;}seen.add(n);dest.add(x[1]);p=rx.lastIndex;}
  if(!valid||p!==g.inner.length||seen.size!==arity)continue;
  // A direct mandatory invocation stores its balanced token lists without
  // expanding them; no use inside another macro definition or alias path.
  const nameUses=uses.get(name)??[];
  if(nameUses.length>128||new RegExp("\\\\(?:let|futurelet)\\s*\\\\[A-Za-z@]+\\s*=?\\s*\\\\"+name+"(?![A-Za-z@])","u").test(clean)||nameUses.some(pos=>{
   if(pos>=start&&pos<g.end)return false;
   if(!top(pos)||declarationRanges.some(r=>r.start!==start&&pos>=r.start&&pos<r.end))return true;
   let k=pos+name.length+1;
   for(let n=0;n<arity;n++){const a=staticGroup(clean,ws(clean,k));if(!a)return true;k=a.end;}
   return false;
  }))continue;
  result.set(name,{arity,start,end:g.end,destinations:dest});
 }
 return result;
}
/** Shared static proof for publisher storage-only metadata wrappers. */
export function proveMetadataStorage(text:string):ReadonlyMap<string,MetadataStorageProof>{
 const discovery=wrapperDiscovery(text);return proveMetadataStorageClean(discovery.text,discovery.uncertain);
}
export function analyzeMacroHazards(text:string):MacroHazards{
 if(text.length>MAX)return {clean:"",globalUnsafe:true,tainted:new Set(),declarations:[],masked:false,finiteTextKeys:new Map()};
 const discovery=wrapperDiscovery(text),clean=discovery.text,metadataStorage=proveMetadataStorageClean(discovery.text,discovery.uncertain);
 const tainted=new Set<string>(),declarations:StaticDeclaration[]=[],masks:Array<{start:number;end:number}>=[],named=new Map<string,string>(),namedStarts=new Map<string,number>(),finiteKeys=new Map<string,Set<string>>(),keyNamespaces=new Set<string>(),keyVariables=new Set<string>(),finiteTextKeys=new Map<string,Set<string>>();
 let globalUnsafe=discovery.uncertain,masked=false;
 for(let i=0;i<clean.length;){
  if(clean[i]!=="\\"){i++;continue;}
  const c=token(clean,i);if(!c){i++;continue;}
  if(c[1]==="ExplSyntaxOn"){
   const stop=clean.indexOf("\\ExplSyntaxOff",i+c[0].length);
   const finite=stop>=0?finiteKeysBlock(clean,i+c[0].length,stop):undefined;
   if(!finite){globalUnsafe=true;i+=c[0].length;continue;}
   const end=stop+"\\ExplSyntaxOff".length;
   if([...finite.namespaces].some(n=>keyNamespaces.has(n))||[...finite.variables].some(n=>keyVariables.has(n))){globalUnsafe=true;}
   finite.namespaces.forEach(n=>keyNamespaces.add(n));finite.variables.forEach(n=>keyVariables.add(n));
   for(const [name,keys] of finite.displayed){if(finiteTextKeys.has(name))globalUnsafe=true;finiteTextKeys.set(name,keys);}
   for(const [name,keys] of finite.allowed){if(finiteKeys.has(name))globalUnsafe=true;finiteKeys.set(name,keys);}
   finite.names.forEach(n=>tainted.add(n));declarations.push(...finite.decls);masks.push({start:i,end});masked=true;i=end;continue;
  }
  const dynamic=/^\\expandafter\s*\\def\s*\\csname\s*([A-Za-z@][A-Za-z0-9@:_-]{0,63})\s*\\endcsname\s*/u.exec(clean.slice(i,i+256));
  if(dynamic){
   const g=staticGroup(clean,i+dynamic[0].length);
   if(g&&literal(g.inner)&&!named.has(dynamic[1])){named.set(dynamic[1],g.inner);namedStarts.set(dynamic[1],i);tainted.add(dynamic[1]);masks.push({start:i,end:g.end});masked=true;i=g.end;continue;}
  }
  const d=readDecl(clean,i);
  if(d){if(/^(?:csname|endcsname|catcode|expandafter|def|gdef|edef|xdef|let|futurelet|newif|newcommand|renewcommand|input|write|read|begin|end)$/u.test(d.name)||d.parameterSpec&&HAZARD.test(d.parameterSpec))globalUnsafe=true;declarations.push(d);if(declarations.length>512){globalUnsafe=true;break;}i=d.end;continue;}
  i+=c[0].length;
 }
 const parts:string[]=[],all=[...masks,...declarations.filter(d=>!masks.some(m=>m.start<=d.start&&m.end>=d.end)).map(d=>({start:d.start,end:d.end}))].sort((a,b)=>a.start-b.start);
 let p=0;for(const r of all){parts.push(clean.slice(p,r.start),clean.slice(r.start,r.end).replace(/[^\r\n]/g," "));p=r.end;}parts.push(clean.slice(p));
 // A finite dispatch can also target explicitly declared ordinary inert
 // macros, provided the name is unique and not reassigned.
 const top=(at:number)=>{let depth=0;for(let i=0;i<at;){const c=clean[i]==="\\"?token(clean,i):undefined;if(c){i+=c[0].length;continue;}if(clean[i]==="{")depth++;if(clean[i]==="}")depth--;if(depth<0)return false;i++;}return depth===0;};
 const docStart=clean.indexOf("\\begin{document}");
 const unconditional=(at:number)=>![...clean.slice(0,at).matchAll(/\\(?:if[A-Za-z@]*|else|fi|begingroup|endgroup|bgroup|egroup)(?![A-Za-z@])/gu)].some(m=>top(m.index!)&&!/^\\if[A-Za-z]{2,}$/u.test(m[0])||top(m.index!)&&!/\\newif[ \t]*$/u.test(clean.slice(0,m.index)));
 for(const [name,at] of namedStarts)if(!top(at)||!unconditional(at)||at>=(docStart<0?clean.length:docStart)||declarations.some(d=>d.name===name))named.delete(name);
 for(const d of declarations){
  const body=d.body.trim(),formatted=/^\\(?:textbf|textit|textup|emph|mathrm)\{([^{}]+)\}$/u.exec(body);
  if(d.required!==0||d.optionalDefault!==undefined||d.start>=(docStart<0?clean.length:docStart)||!top(d.start)||!unconditional(d.start)||!["newcommand","DeclareRobustCommand","renewcommand"].includes(d.form)||
     !(literal(body)||formatted&&literal(formatted[1]))||declarations.filter(x=>x.name===d.name).length!==1||named.has(d.name)||tainted.has(d.name))continue;
  const escaped=d.name.replace(/[.*+?^{}()|[\]\\]/gu,"\\$&");
  if(formatted){const style=body.slice(1,body.indexOf("{"));
   if(declarations.some(x=>x.name===style)||tainted.has(style)||new RegExp("\\\\(?:let|futurelet|(?:New|Renew|Declare)CommandCopy)\\s*(?:\\{\\s*)?\\\\"+style+"(?![A-Za-z@])","u").test(clean))continue;
  }
  if(new RegExp("\\\\(?:let|futurelet|chardef|mathchardef|(?:New|Renew|Declare)CommandCopy)\\s*(?:\\{\\s*)?\\\\"+escaped+"(?![A-Za-z@])","u").test(clean))continue;
  named.set(d.name,body);
 }
 const outside=parts.join("");
 if(HAZARD.test(outside))globalUnsafe=true;
 // Dynamic bodies are latent until invoked. A literal dispatch to a known
 // inert named definition is scoped; any other active name generation is not.
 for(const d of declarations){
  if(!HAZARD.test(d.body)&&!MUTATING.test(d.body))continue;
  tainted.add(d.name);
  const storage=metadataStorage.get(d.name);
  if(storage&&storage.start===d.start&&storage.end===d.end){for(const dest of storage.destinations)tainted.add(dest);continue;}
  const direct=/^\\csname\s*([A-Za-z@][A-Za-z0-9@:_-]{0,60})#1\s*\\endcsname$/u.exec(d.body.trim());
  const escaped=d.name.replace(/[.*+?^{}()|[\]\\]/gu,"\\$&"),uses=[...outside.matchAll(new RegExp("\\\\"+escaped+"(?![A-Za-z@])","gu"))];
  const usedByOther=declarations.some(x=>x!==d&&new RegExp("\\\\"+escaped+"(?![A-Za-z@])","u").test(x.body));
  if(!uses.length&&!usedByOther)continue;
  if(direct&&!usedByOther&&d.required===1&&uses.every(m=>{
   const g=staticGroup(outside,ws(outside,m.index!+m[0].length));return !!g&&/^[A-Za-z0-9_-]{1,40}$/u.test(g.inner)&&named.has(direct[1]+g.inner);
  }))continue;
  // Finite keys blocks were independently proved above, not interpreted.
  const keys=finiteKeys.get(d.name);
  if(keys&&!usedByOther&&!["textbf","textit","emph"].some(style=>declarations.some(x=>x.name===style)||tainted.has(style)||new RegExp("\\\\(?:let|futurelet|(?:New|Renew|Declare)CommandCopy)\\s*(?:\\{\\s*)?\\\\"+style+"(?![A-Za-z@])","u").test(clean))&&uses.every(m=>{
    const g=staticGroup(outside,ws(outside,m.index!+m[0].length));if(!g)return false;
    let pos=0,fields=0;const used=new Set<string>();
    while((pos=ws(g.inner,pos))<g.inner.length){
     const key=/^([A-Za-z][A-Za-z0-9 _-]*)\s*=\s*/u.exec(g.inner.slice(pos));if(!key||!keys.has(key[1].trim())||used.has(key[1].trim()))return false;
     used.add(key[1].trim());pos+=key[0].length;
     const value=staticGroup(g.inner,pos);if(!value||!/^[\p{L}\p{N} \t\r\n{}.,:;!?~+\-_/()=]*$/u.test(value.inner))return false;
     pos=ws(g.inner,value.end);if(++fields>16)return false;
     if(pos===g.inner.length)break;if(g.inner[pos]!==",")return false;pos++;
    }
    return fields>0;
  }))continue;
  globalUnsafe=true;
 }
 // Mask only finite active constructs; ordinary declarations keep their exact
 // positions available for the existing parsers.
 const visible:string[]=[];p=0;for(const r of masks.sort((a,b)=>a.start-b.start)){visible.push(clean.slice(p,r.start),clean.slice(r.start,r.end).replace(/[^\r\n]/g," "));p=r.end;}visible.push(clean.slice(p));
 return {clean:visible.join(""),globalUnsafe,tainted,declarations,masked,finiteTextKeys:globalUnsafe?new Map():finiteTextKeys};
}
