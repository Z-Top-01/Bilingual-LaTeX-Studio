import { type SourceBlock } from './sourcemap';
import { stripLatexComments } from './comment';
import {visualContext,visualDisplayText,type VisualContext} from './visualText';
import {analyzeMacroHazards} from './macroHazards';

/** Literal graphical resources only; no TeX expansion, shell, URL, or macro execution. */
export interface GraphicSpec {
  id:string; filename:string; caption?:string; displayCaption?:string; width?:number; widthPx?:number; heightPx?:number;
  angle?:number; scale?:number; page:number; trim?:{left:number;bottom:number;right:number;top:number}; clip:boolean;
}
export interface EmbeddedFigure {kind:"box"|"diagram";text?:string;nodes?:Array<{id:string;label:string}>;edges?:Array<{from:string;to:string;label?:string}>;reason?:string}
export interface FigureView {graphics:GraphicSpec[];caption?:string;displayCaption?:string;embedded?:EmbeddedFigure[];reason?:string}
export interface GraphicsContext {directories:string[];extensions:string[]}
type Group={start:number;end:number;body:string};
type Command={name:string;end:number};
const LIMIT=256, MAX_LITERAL=2048;
const VERBATIM=new Set(['verbatim','verbatim*','Verbatim','BVerbatim','LVerbatim','SaveVerbatim','lstlisting','minted','alltt','comment']);
const SUPPORTED_EXT=['.pdf','.png','.jpg','.jpeg','.svg','.webp','.gif','.bmp'];
const defaultExt=()=>[...SUPPORTED_EXT];
function cmd(t:string,i:number):Command|undefined{
  if(t[i]!=='\\'||i+1>=t.length)return undefined;
  let j=i+1;if(/[A-Za-z@]/.test(t[j])){while(j<t.length&&/[A-Za-z@]/.test(t[j]))j++;if(t[j]==='*')j++;}
  else j++;
  return {name:t.slice(i+1,j),end:j};
}
function inlineLiteralEnd(t:string,c:Command):number|undefined{
  const name=c.name.replace(/\*$/u,'');
  if(name!=='verb'&&name!=='lstinline')return undefined;
  let at=c.end;
  if(name==='lstinline'&&t[at]==='['){const opt=/^\[[^\]\r\n]*\]/u.exec(t.slice(at));if(opt)at+=opt[0].length;}
  const delimiter=t[at];
  if(!delimiter||/\s/u.test(delimiter))return commentEnd(t,at);
  const end=t.indexOf(delimiter,at+1),limit=commentEnd(t,at);
  return end>=0&&end<limit?end+1:limit;
}
function commentEnd(t:string,i:number):number{while(i<t.length&&t[i]!=='\n'&&t[i]!=='\r')i++;return i;}
function ws(t:string,i:number):number{
  for(;i<t.length;){if(/[ \t\r\n]/.test(t[i]))i++;else if(t[i]==='%')i=commentEnd(t,i);else break;}return i;
}
function group(t:string,i:number,open='{',close='}'):Group|undefined{
  i=ws(t,i);if(t[i]!==open)return undefined;let d=1;
  for(let j=i+1;j<t.length;){
    if(t[j]==='\\'){const c=cmd(t,j);if(!c)return undefined;j=c.end;continue;}
    if(t[j]==='%'){j=commentEnd(t,j);continue;}
    if(open==='['&&t[j]==='{'){const g=group(t,j);if(!g)return undefined;j=g.end;continue;}
    if(t[j]===open&&++d>64)return undefined;
    if(t[j]===close&&--d===0)return {start:i,end:j+1,body:t.slice(i+1,j)};
    j++;
  }return undefined;
}
export function literalGraphicPath(value:string):string|undefined{
  let v=value.trim();
  // graphicx allows a filename containing spaces to be enclosed in double quotes.
  if(v.startsWith('"')&&v.endsWith('"'))v=v.slice(1,-1);
  if(!v||v.length>MAX_LITERAL||/[\\{}%#$~"<>\x7c?*\u0000-\u001F\u007F-\u009F]/u.test(v)||/^(?:https?|file|data|ftp):/i.test(v)||/^\/\//.test(v))return undefined;
  // Windows drive-letter forward slash is okay; other schemes/ADS are not.
  if(/:/.test(v)&&!(/^[A-Za-z]:\//.test(v)&&!v.slice(2).includes(':')))return undefined;
  return v;
}
function splitOptions(t:string):string[]{
  const out:string[]=[];let d=0,s=0;
  for(let i=0;i<t.length;){if(t[i]==='\\'){i=cmd(t,i)?.end??i+1;continue;}if(t[i]==='{')d++;if(t[i]==='}')d--;if(t[i]===','&&d===0){out.push(t.slice(s,i));s=i+1;}i++;}out.push(t.slice(s));return out;
}
function unbrace(s:string){s=s.trim();const g=group(s,0);return g&&g.end===s.length?g.body.trim():s;}
type Dimension={relative?:number;px?:number;pt?:number};
function dim(v:string):Dimension|undefined{
  const s=unbrace(v),rel=/^(?:(\d*\.?\d+)\s*)?\\(?:textwidth|linewidth|columnwidth|hsize)$/i.exec(s);
  if(rel){const f=Number(rel[1]??1);return Number.isFinite(f)&&f>0&&f<=4?{relative:f}:undefined;}
  const a=/^([+-]?\d*\.?\d+)\s*(bp|pt|in|cm|mm|pc|dd|cc|sp)?$/i.exec(s);if(!a)return undefined;
  const n=Number(a[1]);if(!Number.isFinite(n)||Math.abs(n)>30_000)return undefined;
  const units:Record<string,number>={bp:1,pt:72/72.27,in:72,cm:72/2.54,mm:72/25.4,pc:12*72/72.27,dd:1238/1157*72/72.27,cc:12*1238/1157*72/72.27,sp:72/72.27/65536};
  const pt=n*units[(a[2]??'bp').toLowerCase()];return{pt,px:pt*96/72};
}
function numeric(s:string|undefined,lo:number,hi:number):number|undefined{
  if(!s||!/^[-+]?\d*\.?\d+$/.test(s.trim()))return undefined;const v=Number(s);return Number.isFinite(v)&&v>=lo&&v<=hi?v:undefined;
}
function relativeWidth(width?:string,parent?:number):{width?:number;widthPx?:number}{
  const d=width?dim(width):undefined;
  if(d?.relative!==undefined)return{width:Math.max(1,Math.min(100,d.relative*(parent??100)))};
  if(d?.px!==undefined&&d.px>0)return{widthPx:Math.min(4000,d.px)};
  return parent?{width:parent}:{};
}
function options(s:string,star:boolean,parent?:number):Omit<GraphicSpec,'id'|'filename'|'caption'> {
  const map=new Map<string,string>();for(const item of splitOptions(s)){const i=item.indexOf('=');const key=(i<0?item:item.slice(0,i)).trim().toLowerCase();if(key)map.set(key,i<0?'true':unbrace(item.slice(i+1)));}
  const result:Omit<GraphicSpec,'id'|'filename'|'caption'>={...relativeWidth(map.get('width'),parent),page:1,clip:star||/^(?:true|1|yes)$/i.test(map.get('clip')??'')};
  const height=map.get('height');if(height){const d=dim(height);if(d?.px&&d.px>0)result.heightPx=Math.min(4000,d.px);}
  const scale=numeric(map.get('scale'),0.02,20);if(scale!==undefined){result.scale=scale;if(result.width===undefined&&result.widthPx===undefined)result.width=Math.min(100,scale*100);}
  const angle=numeric(map.get('angle'),-3600,3600);if(angle!==undefined)result.angle=angle%360;
  const page=numeric(map.get('page'),1,10_000);if(page!==undefined&&Number.isInteger(page))result.page=page;
  const trim=map.get('trim');if(trim){const a=trim.trim().split(/\s+/).map(x=>dim(x)?.pt);if(a.length===4&&a.every(x=>x!==undefined&&x>=0)){result.trim={left:a[0]!,bottom:a[1]!,right:a[2]!,top:a[3]!};}}
  return result;
}
/** Collect literal graphicspath and extension directives from the document. */
export function graphicsContext(text:string):GraphicsContext{
  text=stripLatexComments(text);
  const directories:string[]=[],extensions:string[]=[];
  for(let i=0;i<text.length;){
    if(text[i]==='%'){i=commentEnd(text,i);continue;}
    if(text[i]!=='\\'){i++;continue;}
    const c=cmd(text,i);if(!c){i++;continue;}i=c.end;
    const literalEnd=inlineLiteralEnd(text,c);if(literalEnd!==undefined){i=literalEnd;continue;}
    if(c.name==='begin'){const e=group(text,i);if(e&&VERBATIM.has(e.body.trim())){const end=text.indexOf('\\end{'+e.body.trim()+'}',e.end);i=end<0?text.length:end+('\\end{'+e.body.trim()+'}').length;}continue;}
    if(c.name==='graphicspath'){
      const g=group(text,i);if(!g)continue;i=g.end;
      for(let j=0;j<g.body.length&&directories.length<64;){const d=group(g.body,j);if(!d)break;j=d.end;const literal=literalGraphicPath(d.body);if(literal&&!directories.includes(literal))directories.push(literal);}
    }else if(c.name==='DeclareGraphicsExtensions'){
      const g=group(text,i);if(!g)continue;i=g.end;
      for(const e of g.body.split(',').map(s=>s.trim().toLowerCase()))if(SUPPORTED_EXT.includes(e)&&!extensions.includes(e))extensions.push(e);
    }
  }
  return {directories,extensions:[...extensions,...defaultExt().filter(e=>!extensions.includes(e))]};
}
const cache=new WeakMap<SourceBlock,{context?:string;view:FigureView}>();
function plainLabel(value:string,context:VisualContext):string|undefined{
 const text=visualDisplayText(value,context).trim(),plain=text.replace(/\$[^$\r\n]{1,256}\$/gu,'');
 return text&&text.length<=512&&!/[\\{}<>\u0000-\u0008\u000b\u000c\u000e-\u001f]/u.test(plain)&&!/\\(?:input|include|write|read|openout|special|directlua|catcode|csname|def|href|url)(?![A-Za-z@])/u.test(text)?text:undefined;
}
function diagram(body:string,context:VisualContext):EmbeddedFigure|undefined{
 if(body.length>24000||/\\(?:if[A-Za-z]*|else|fi|csname|endcsname|def|newcommand|renewcommand|foreach|input|include|write|directlua|catcode|begin|end)(?![A-Za-z@])/u.test(body))return;
 const nodes:NonNullable<EmbeddedFigure['nodes']>=[],edges:NonNullable<EmbeddedFigure['edges']>=[],ids=new Map<string,string>();
 // Declarative subset: named nodes with literal labels; optional local
 // styling/position metadata is ignored. Edges use exact named endpoints.
 const totalNodes=[...body.matchAll(/\\node(?![A-Za-z@])/gu)].length,totalEdges=[...body.matchAll(/\\draw(?![A-Za-z@])/gu)].length;
 for(const m of body.matchAll(/\\node\s*(?:\[[^\[\]{}]{0,512}\]\s*)?(?:\(([A-Za-z][A-Za-z0-9_-]{0,31})\)\s*)?(?:at\s*\([^()]{0,80}\)\s*)?/gu)){
  if(nodes.length>=64||m[1]&&ids.has(m[1]))return;const g=group(body,m.index!+m[0].length);if(!g||!/^\s*;/u.test(body.slice(g.end)))continue;
  const label=plainLabel(g.body,context);if(!label)continue;const id='n'+(nodes.length+1);if(m[1])ids.set(m[1],id);nodes.push({id,label});
 }
 if(!nodes.length)return;
 for(const m of body.matchAll(/\\draw\s*\[([^\[\]{}]{0,512})\]\s*\(([A-Za-z][A-Za-z0-9_-]{0,31})(?:\.[A-Za-z]+)?\)\s*(?:--|\.\.\s*controls\s*\+\([\d.,+\-\s]{1,40}\)\s*and\s*\+\([\d.,+\-\s]{1,40}\)\s*\.\.)\s*/gu)){
  if(!/(?:^|,)\s*->\s*(?:,|$)/u.test(m[1]))continue;
  let at=m.index!+m[0].length,label:string|undefined;
  const node=/^node(?![A-Za-z@])\s*/u.exec(body.slice(at));if(node){at+=node[0].length;const opt=group(body,at,'[',']'),g=group(body,opt?.end??at);label=g&&plainLabel(g.body,context);if(!g||!label)continue;at=g.end;}
  const endpoint=/^\s*\(([A-Za-z][A-Za-z0-9_-]{0,31})(?:\.[A-Za-z]+)?\)\s*;/u.exec(body.slice(at));if(!endpoint)continue;
  const from=ids.get(m[2]),to=ids.get(endpoint[1]);if(from&&to&&edges.length<128)edges.push({from,to,...(label?{label}:{})});
 }
 return {kind:'diagram',nodes,edges,reason:(nodes.length!==totalNodes||edges.length!==totalEdges?'Partial static reading preview: unsupported nodes or edges omitted; original source retains them. ':'Static reading preview: ')+'Node labels and literal directed connections only; exact positioning remains in source.'};
}
function boxAliases(documentText?:string):Map<string,boolean>{
 const result=new Map<string,boolean>();if(!documentText||documentText.length>2_000_000)return result;
 const hazards=analyzeMacroHazards(documentText);if(hazards.globalUnsafe)return result;
 const clean=stripLatexComments(documentText),marker=/^[ \t]*\\begin\s*\{document\}/mu.exec(clean);if(!marker)return result;
 const pre=clean.slice(0,marker.index);
 function safeAt(at:number){let braces=0,conditional=0;for(let i=0;i<at;i++){if(pre[i]==='\\'){const c=cmd(pre,i);if(c){if(braces===0&&/^if[A-Za-z]*$/u.test(c.name))conditional++;else if(braces===0&&c.name==='fi')conditional--;i=c.end-1;continue;}}if(pre[i]==='{')braces++;if(pre[i]==='}')braces--;}return braces===0&&conditional===0;}
 for(const m of pre.matchAll(/^[ \t]*\\newcommand\s*\{\\([A-Za-z]{2,48})\}\s*\[(1|2)\]\s*(?:\[((?:\d*\.?\d+\s*)?\\(?:line|text|column)width)\]\s*)?\{\\fbox\{\\parbox\{((?:\d*\.?\d+\s*)?\\(?:line|text|column)width|#1)\}\{(?:\\centering\s*)?#([12])\}\}\}/gmu)){
  const optional=m[2]==='2'&&!!m[3]&&m[4]==='#1'&&m[5]==='2',single=m[2]==='1'&&!m[3]&&m[4]!=='#1'&&m[5]==='1';
  if(!hazards.tainted.has(m[1])&&(optional||single)&&safeAt(m.index!)&&[...clean.matchAll(new RegExp('\\\\(?:newcommand|renewcommand|providecommand|def|let)\\s*\\{?\\s*\\\\'+m[1]+'(?![A-Za-z@])','gu'))].length===1)result.set(m[1],optional);
 }return result;
}
/** Scan the exact immutable source of a figure block. Subfigure wrappers and
 * captions are associated with their contained images; no caption is sent to AI. */
export function figureView(block:SourceBlock,documentText?:string|number):FigureView{
  if(typeof documentText!=="string")documentText=undefined;
  if(block.kind!=='figure')return{graphics:[]};
  const hit=cache.get(block);if(hit&&hit.context===documentText)return hit.view;
  const context=visualContext(documentText),boxNames=boxAliases(documentText),embeddedViews:EmbeddedFigure[]=[];
  const t=stripLatexComments(block.source),graphics:GraphicSpec[]=[];let caption:string|undefined,embedded=false;
  type Frame={env:string;from:number;width?:number;caption?:string};
  function scan(start:number,end:number,parentWidth?:number,initialCaption?:string,depth=0){
    if(depth>12)return;const frames:Frame[]=[];
    const frame=()=>frames[frames.length-1];
    for(let i=start;i<end&&graphics.length<LIMIT;){
      if(t[i]==='%'){i=commentEnd(t,i);continue;}
      if(t[i]!=='\\'){i++;continue;}
      const c=cmd(t,i);if(!c){i++;continue;}i=c.end;
    const literalEnd=inlineLiteralEnd(t,c);if(literalEnd!==undefined){i=literalEnd;continue;}
      if(c.name==='begin'||c.name==='end'){
        const g=group(t,i);if(!g||g.end>end)continue;i=g.end;const name=g.body.trim();
        if(c.name==='begin'&&VERBATIM.has(name)){const needle='\\end{'+name+'}',at=t.indexOf(needle,i);i=at<0?end:at+needle.length;continue;}
        if(c.name==='begin'&&/^(?:tikzpicture|pgfpicture|picture|axis|circuitikz)$/.test(name)){
          embedded=true;const needle='\\end{'+name+'}',finish=t.indexOf(needle,i);
          if(finish>=0&&finish<end){if(name==='tikzpicture'){const preview=diagram(t.slice(i,finish),context);if(preview&&embeddedViews.length<16)embeddedViews.push(preview);}i=finish+needle.length;}continue;
        }
        if(c.name==='begin'&&/^(?:subfigure|subtable|minipage)\*?$/.test(name)){
          const position=group(t,i,'[',']');if(position)i=position.end;
          const size=group(t,i);if(size){i=size.end;const d=dim(size.body);frames.push({env:name,from:graphics.length,width:d?.relative?Math.min(100,d.relative*(frame()?.width??parentWidth??100)):frame()?.width??parentWidth});}
        }else if(c.name==='end'&&frame()?.env===name){const f=frames.pop()!;if(f.caption)for(const g of graphics.slice(f.from))g.caption??=f.caption;}
        continue;
      }
      if(c.name==='caption'||c.name==='caption*'||c.name==='captionof'){
        if(c.name==='captionof'){const kind=group(t,i);if(kind)i=kind.end;}
        const short=group(t,i,'[',']');if(short)i=short.end;
        const text=group(t,i);if(text&&text.end<=end){const value=text.body.trim();i=text.end;if(frame())frame()!.caption=value;else caption??=value;}
        continue;
      }
      if(c.name==='label'){const g=group(t,i);if(g)i=g.end;continue;}
      if(c.name==='fbox'||c.name==='parbox'||boxNames.has(c.name)){
        let at=i;if(boxNames.get(c.name)){const opt=group(t,at,'[',']');if(opt){if(!dim(opt.body))continue;at=opt.end;}}if(c.name==='parbox'){const opt=group(t,at,'[',']');if(opt)at=opt.end;const width=group(t,at);if(!width)continue;at=width.end;}
        const outer=group(t,at);if(!outer||outer.end>end)continue;i=outer.end;let content=outer.body;
        const nested=/^\\parbox\s*/u.exec(content.trim());if(nested){const clean=content.trim();const opt=group(clean,nested[0].length,'[',']'),width=group(clean,opt?.end??nested[0].length),body=width&&group(clean,width.end);if(body&&body.end===clean.length)content=body.body;}
        const label=plainLabel(content,context);if(label&&embeddedViews.length<16)embeddedViews.push({kind:'box',text:label});else scan(outer.start+1,outer.end-1,frame()?.width??parentWidth,initialCaption,depth+1);continue;
      }
      if(c.name==='subfloat'||c.name==='subcaptionbox'||c.name==='subfigure'){
        let subCaption:string|undefined,subWidth=frame()?.width??parentWidth;
        if(c.name==='subcaptionbox'){const ca=group(t,i);if(ca){i=ca.end;subCaption=ca.body.trim();}}
        // Optional caption or optional width/placement depending on macro.
        for(let k=0;k<2;k++){const opt=group(t,i,'[',']');if(!opt)break;i=opt.end;if(c.name==='subcaptionbox'){const d=dim(opt.body);if(d?.relative)subWidth=Math.min(100,d.relative*(subWidth??100));}else subCaption=opt.body.trim();}
        const body=group(t,i);if(body&&body.end<=end){scan(body.start+1,body.end-1,subWidth,subCaption,depth+1);i=body.end;continue;}
      }
      if(c.name==='includegraphics'||c.name==='includegraphics*'){
        const opt=group(t,i,'[',']');if(opt)i=opt.end;
        const opt2=group(t,i,'[',']');if(opt2)i=opt2.end; // old bounding-box syntax: display asset safely
        const file=group(t,i);if(!file||file.end>end)continue;i=file.end;
        const filename=literalGraphicPath(file.body);
        // Retain a visible placeholder for rejected dynamic or remote paths,
        // without exposing the unsafe literal to the Webview.
        graphics.push({id:'graphic-'+(graphics.length+1),filename:filename??'',caption:initialCaption,...options(opt?.body??'',c.name.endsWith('*'),frame()?.width??parentWidth)});
      }
    }
    for(const f of frames)if(f.caption)for(const g of graphics.slice(f.from))g.caption??=f.caption;
  }
  scan(0,t.length);
  for(const g of graphics)if(g.caption!==undefined)g.displayCaption=visualDisplayText(g.caption,context);
  const result:FigureView={graphics,caption,displayCaption:caption===undefined?undefined:visualDisplayText(caption,context),...(embeddedViews.length?{embedded:embeddedViews}:{})};
  if(embedded)result.reason=graphics.length?'仅呈现可直接引用的局部图像；内嵌 TikZ/PGF 组合结构不自动执行或编译。':'内嵌 TikZ/PGF 图不自动执行或编译；可将其导出为 PDF、SVG 或 PNG 后用 includegraphics 引用。';
  else if(!graphics.length&&!embeddedViews.length)result.reason='未找到可直接解析的本地图像引用；复杂绘图命令和动态路径保留在英文源码。';
  cache.set(block,{context:documentText,view:result});return result;
}
