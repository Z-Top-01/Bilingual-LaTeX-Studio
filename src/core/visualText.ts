import {stripLatexComments} from './comment';
import {analyzeMacroHazards} from './macroHazards';
export interface VisualContext {columns:Record<string,'left'|'center'|'right'>;colors:Record<string,string>;macros:Record<string,{arity:number;body:string}>}
const basic={white:'#ffffff',black:'#000000',red:'#ff0000',green:'#00ff00',blue:'#0000ff',cyan:'#00ffff',magenta:'#ff00ff',yellow:'#ffff00',gray:'#808080',lightgray:'#d3d3d3',darkgray:'#404040',orange:'#ffa500'};
const hex=(a:number[])=>'#'+a.map(x=>Math.round(x).toString(16).padStart(2,'0')).join('');
function colorModel(model:string,value:string):string|undefined{
 if(model==='HTML')return /^[0-9a-f]{6}$/iu.test(value.trim())?'#'+value.trim().toLowerCase():undefined;
 if(!['rgb','RGB','gray'].includes(model))return;
 const parts=value.trim().split(',').map(s=>s.trim());if(parts.length!==(model==='gray'?1:3)||parts.some(s=>!/^\d*\.?\d+$/u.test(s)))return;
 const n=parts.map(Number),max=model==='RGB'?255:1;if(n.some(x=>x<0||x>max))return;return hex((model==='gray'?[n[0],n[0],n[0]]:n).map(x=>x*255/max));
}
export function visualColor(value:string,context:VisualContext,model?:string):string|undefined{
 if(model)return colorModel(model,value);
 const parts=value.trim().split('!');if(parts.length===1)return context.colors[parts[0]];
 if(parts.length!==2&&parts.length!==3||!/^\d+(?:\.\d+)?$/u.test(parts[1]))return;
 const a=context.colors[parts[0]],b=context.colors[parts[2]||'white'],p=Number(parts[1]);if(!a||!b||p<0||p>100)return;
 return hex([1,3,5].map(i=>parseInt(a.slice(i,i+2),16)*p/100+parseInt(b.slice(i,i+2),16)*(1-p/100)));
}
function group(s:string,i:number,open='{',close='}'): {body:string;end:number}|undefined{
 while(/\s/u.test(s[i]??''))i++;if(s[i]!==open)return;let depth=1;for(let j=i+1;j<s.length&&j-i<16384;j++){if(s[j]==='\\'){j++;continue;}if(s[j]===open&&++depth>24)return;if(s[j]===close&&--depth===0)return{body:s.slice(i+1,j),end:j+1};}
}
function topLevel(s:string,end:number):boolean{let depth=0,conditional=0;for(let i=0;i<end;i++){if(s[i]==='\\'){const c=/^\\(?:[A-Za-z@]+|.)/u.exec(s.slice(i));if(depth===0&&c){const name=c[0].slice(1);if(/^if[A-Za-z]*$/u.test(name))conditional++;else if(name==='fi')conditional--;if(conditional<0)return false;}i+=(c?.[0].length??1)-1;continue;}if(s[i]==='{')depth++;if(s[i]==='}')depth--;}return depth===0&&conditional===0;}
let lastContext:{text:string;value:VisualContext}|undefined;
export function visualContext(documentText?:string):VisualContext{
 if(documentText&&lastContext?.text===documentText)return lastContext.value;
 const columns:VisualContext['columns']=Object.create(null),colors:VisualContext['colors']=Object.assign(Object.create(null),basic),macros:VisualContext['macros']=Object.create(null);
 if(!documentText||documentText.length>2_000_000)return{columns,colors,macros};
 const hazards=analyzeMacroHazards(documentText);if(hazards.globalUnsafe)return{columns,colors,macros};
 const text=stripLatexComments(documentText),marker=/^[ \t]*\\begin\s*\{document\}/mu.exec(text),preamble=marker?text.slice(0,marker.index):'';
 if(preamble.length>256*1024||/\\catcode\b/u.test(text))return{columns,colors,macros};
 for(const m of preamble.matchAll(/^[ \t]*\\newcolumntype\s*\{([A-Za-z])\}\s*\[1\]\s*\{>\{\\(centering|raggedright|raggedleft)\s*\\arraybackslash\}\s*[pmb]\{#1\}\}/gmu)){
  const name=m[1];if(!topLevel(preamble,m.index!)||[...text.matchAll(new RegExp('\\\\newcolumntype\\s*\\{'+name+'\\}','gu'))].length!==1||/[lcrpmbXS]/u.test(name))continue;
  columns[name]=m[2]==='centering'?'center':m[2]==='raggedleft'?'right':'left';
 }
 for(const m of preamble.matchAll(/^[ \t]*\\definecolor\s*\{([A-Za-z][A-Za-z0-9]{0,31})\}\s*\{(rgb|RGB|HTML|gray)\}\s*\{([0-9A-Fa-f., ]{1,40})\}/gmu)){
  if(!topLevel(preamble,m.index!)||[...text.matchAll(new RegExp('\\\\(?:definecolor|colorlet)\\s*\\{'+m[1]+'\\}','gu'))].length!==1)continue;
  const value=colorModel(m[2],m[3]);if(value)colors[m[1]]=value;
 }
 for(const m of preamble.matchAll(/^[ \t]*\\newcommand\s*\{\\([A-Za-z]{2,48})\}\s*\[([1-4])\]/gmu)){
  const name=m[1],n=Number(m[2]),g=group(preamble,m.index!+m[0].length);if(hazards.tainted.has(name)||!g||!topLevel(preamble,m.index!)||[...text.matchAll(new RegExp('\\\\(?:newcommand|renewcommand|providecommand|DeclareRobustCommand|def|gdef|let)\\s*\\{?\\s*\\\\'+name+'(?![A-Za-z@])','gu'))].length!==1)continue;
  if(g.body.length>256||/[\r\n%]/u.test(g.body))continue;
  const refs=[...g.body.matchAll(/#([1-4])/gu)].map(x=>Number(x[1]));
  if(refs.length!==n||new Set(refs).size!==n||refs.some(i=>i>n))continue;
  let invalidColor=false;const colored=g.body.replace(/\\textcolor\{([A-Za-z][A-Za-z0-9!]{0,63})\}/gu,(_all,color)=>{if(!visualColor(color,{columns,colors,macros}))invalidColor=true;return '';});
  const remainder=colored.replace(/\\(?:textbf|textit|emph|textup|texttt|underline|shortstack|mbox)(?![A-Za-z@])/gu,'').replace(/\\\\/gu,'').replace(/\$#[1-4]\$/gu,'').replace(/#[1-4]/gu,'').replace(/[{}\s.,:;()\-]/gu,'');
  if(invalidColor)continue;
  if(!remainder)macros[name]={arity:n,body:g.body};
 }
 const value={columns,colors,macros};lastContext={text:documentText,value};return value;
}
export function visualDisplayText(input:string,context:VisualContext,depth=0):string{
 if(depth>8||input.length>16384)return input;const t=stripLatexComments(input);let out='';
 for(let i=0;i<t.length;){
  if(t[i]==='$'){const delimiter=t.startsWith('$$',i)?'$$':'$',end=t.indexOf(delimiter,i+delimiter.length);if(end>=0){out+=t.slice(i,end+delimiter.length);i=end+delimiter.length;continue;}}
  if(t[i]!=='\\'){out+=t[i++];continue;}const m=/^\\([A-Za-z]+|.)/u.exec(t.slice(i));if(!m){out+=t[i++];continue;}
  const name=m[1],at=i+m[0].length;
  if(name==='verb'||name==='lstinline'){
   let p=at;if(t[p]==='*')p++;if(name==='lstinline'){const opt=group(t,p,'[',']');if(opt)p=opt.end;}
   const d=t[p],end=d&&!/\s/u.test(d)?t.indexOf(d,p+1):-1;
   if(end>=0&&!/[\r\n]/u.test(t.slice(p+1,end))){out+=t.slice(i,end+1);i=end+1;continue;}
   // Ambiguous literal: retain remainder exactly, never scan its contents.
   return out+t.slice(i);
  }
  if(name==='('||name==='['){const close=name==='('?'\\)':'\\]',end=t.indexOf(close,at);if(end>=0){out+=t.slice(i,end+2);i=end+2;continue;}return out+t.slice(i);}
  if(name==='\\'){out+='\n';const opt=group(t,at,'[',']');i=opt&&/^[+-]?\d*\.?\d+\s*(?:pt|bp|mm|cm|in|em|ex|pc)$/u.test(opt.body.trim())?opt.end:at;continue;}
  if(['centering','raggedright','raggedleft'].includes(name)){i=at;while(/\s/u.test(t[i]??''))i++;continue;}const alias=context.macros[name];if(alias){let p=at;const args:string[]=[];for(let j=0;j<alias.arity;j++){const g=group(t,p);if(!g)break;args.push(g.body);p=g.end;}if(args.length===alias.arity){out+=visualDisplayText(alias.body.replace(/#([1-4])/gu,(_all,n)=>args[Number(n)-1]),context,depth+1);i=p;continue;}}
  if(name==='textcolor'){const color=group(t,at),body=color&&group(t,color.end);if(color&&body&&visualColor(color.body,context)){out+=visualDisplayText(body.body,context,depth+1);i=body.end;continue;}}
  if(['textbf','textit','emph','textup','texttt','underline','shortstack','mbox'].includes(name)){let p=at;if(name==='shortstack'){const opt=group(t,p,'[',']');if(opt)p=opt.end;}const g=group(t,p);if(g){out+=visualDisplayText(g.body,context,depth+1);i=g.end;continue;}}
  out+=m[0];i=at;
 }return out;
}
