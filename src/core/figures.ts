import { type SourceBlock } from './sourcemap';
import { stripLatexComments } from './comment';

/** Literal graphical resources only; no TeX expansion, shell, URL, or macro execution. */
export interface GraphicSpec {
  id:string; filename:string; caption?:string; width?:number; widthPx?:number; heightPx?:number;
  angle?:number; scale?:number; page:number; trim?:{left:number;bottom:number;right:number;top:number}; clip:boolean;
}
export interface FigureView {graphics:GraphicSpec[];caption?:string;reason?:string}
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
const cache=new WeakMap<SourceBlock,FigureView>();
/** Scan the exact immutable source of a figure block. Subfigure wrappers and
 * captions are associated with their contained images; no caption is sent to AI. */
export function figureView(block:SourceBlock):FigureView{
  if(block.kind!=='figure')return{graphics:[]};
  const hit=cache.get(block);if(hit)return hit;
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
        if(c.name==='begin'&&/^(?:tikzpicture|pgfpicture|picture|axis|circuitikz)$/.test(name)){embedded=true;continue;}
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
  const result:FigureView={graphics,caption};
  if(embedded)result.reason=graphics.length?'仅呈现可直接引用的局部图像；内嵌 TikZ/PGF 组合结构不自动执行或编译。':'内嵌 TikZ/PGF 图不自动执行或编译；可将其导出为 PDF、SVG 或 PNG 后用 includegraphics 引用。';
  else if(!graphics.length)result.reason='未找到可直接解析的本地图像引用；复杂绘图命令和动态路径保留在英文源码。';
  cache.set(block,result);return result;
}
