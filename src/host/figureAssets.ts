import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import { createHash,randomUUID } from 'node:crypto';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { literalGraphicPath,type GraphicSpec,type GraphicsContext } from '../core/figures';

const run=promisify(execFile);
const MAX_BYTES=64*1024*1024,MAX_PDF_BYTES=128*1024*1024,MAX_SVG_BYTES=16*1024*1024;
const EXT=new Set(['.png','.jpg','.jpeg','.svg','.pdf','.webp','.gif','.bmp']);
export interface ResolvedGraphic {
  id:string; alt:string; caption?:string; width?:number; widthPx?:number; heightPx?:number; angle?:number; page?:number;
  crop?:{left:number;top:number;right:number;bottom:number}; assetPath?:string; reason?:string;
  origin?:'project'|'texlive-template'; placeholder?:boolean;
  reasonCode?:'missing'|'unsafe'|'unsupported'|'invalid'|'render-failed';
}
type FoundGraphic={file:string;roots:string[];origin:'project'|'texlive-template'};
type LocateResult={found:FoundGraphic}|{reasonCode:'missing'|'unsafe'|'unsupported';template?:boolean};
/** Fixed names of ordinary TeX Live mwe image fixtures. No other TEXMF search
 * is performed, and no user-supplied path is used to discover an install root. */
const MWE_NAMES=new Set([
  'example-image','example-image-a','example-image-b','example-image-c',
  'example-image-10x16','example-image-16x10','example-image-16x9','example-image-1x1',
  'example-image-4x3','example-image-9x16','example-image-a3','example-image-a3-landscape',
  'example-image-a4','example-image-a4-landscape','example-image-a4-numbered','example-image-a5',
  'example-image-a5-landscape','example-image-empty','example-image-golden','example-image-golden-upright',
  'example-image-letter','example-image-letter-landscape','example-image-letter-numbered','example-image-plain',
  'example-grid-100x100bp','example-grid-100x100pt'
]);
const MWE_EXT=new Set(['.pdf','.png','.jpg']);
function mweStem(literal:string):string|undefined{
  if(literal!==path.basename(literal)||literal.includes('/')||literal.includes('\\'))return undefined;
  const ext=path.extname(literal).toLowerCase(),stem=ext?literal.slice(0,-ext.length):literal;
  return MWE_NAMES.has(stem)&&(!ext||MWE_EXT.has(ext))?stem:undefined;
}
/** Only an installed distribution layout around a trusted PATH kpsewhich is
 * considered. We do not execute kpsewhich or honor user TEXINPUTS/TEXMF variables:
 * arbitrary local/user trees would defeat the private project-root boundary. */
async function installedMweDirectory(projectRoots:string[]):Promise<string|undefined>{
  const exe=await availableTool(['kpsewhich'],projectRoots);
  if(!exe)return undefined;
  const arch=path.dirname(exe),bin=path.dirname(arch),install=path.dirname(bin);
  const candidates:string[]=[];
  if(path.basename(bin).toLowerCase()==='bin'&&/^\d{4}$/u.test(path.basename(install))&&
      path.basename(path.dirname(install)).toLowerCase()==='texlive')
    candidates.push(install);
  // Debian/Ubuntu package installation has the same distribution fixture layout.
  if(process.platform==='linux'&&same(path.dirname(exe),'/usr/bin'))candidates.push('/usr/share/texlive');
  for(const candidate of candidates){
    try{
      const trusted=await fs.realpath(candidate);
      if(projectRoots.some(root=>same(root,trusted)||inside(root,trusted)))continue;
      const distribution=await fs.realpath(path.join(trusted,'texmf-dist'));
      if(!inside(trusted,distribution)||!(await fs.stat(path.join(distribution,'web2c','texmf.cnf'))).isFile())continue;
      const dir=await fs.realpath(path.join(distribution,'tex','latex','mwe'));
      if(!inside(distribution,dir)||!(await fs.stat(dir)).isDirectory()||
          !same(dir,path.join(distribution,'tex','latex','mwe')))continue;
      return dir;
    }catch{/* no known installed mwe package */}
  }
  return undefined;
}
type Dimensions={width:number;height:number;pxPerPtX?:number;pxPerPtY?:number};
function hash(data:Buffer|string){return createHash('sha256').update(data).digest('hex');}
function inside(root:string,target:string){const rel=path.relative(root,target);return rel!==''&&!path.isAbsolute(rel)&&rel!=='..'&&!rel.startsWith('..'+path.sep);}
function same(a:string,b:string){return process.platform==='win32'?a.toLowerCase()===b.toLowerCase():a===b;}
function inRoots(target:string,roots:string[]){return roots.some(root=>inside(root,target));}
async function realRoots(roots:string[]):Promise<string[]>{
  const result:string[]=[];for(const root of roots){if(!path.isAbsolute(root))continue;try{const p=await fs.realpath(root);if((await fs.stat(p)).isDirectory()&&!result.some(x=>same(x,p)))result.push(p);}catch{}}
  return result;
}
function png(b:Buffer):boolean{return b.length>=24&&b.subarray(0,8).equals(Buffer.from([137,80,78,71,13,10,26,10]));}
function safeSvg(data:Buffer):boolean{
  if(data.length>MAX_SVG_BYTES)return false;let s:string;
  try{s=new TextDecoder('utf-8',{fatal:true}).decode(data);}catch{return false;}
  if(!/^\s*(?:<\?xml[\s\S]*?\?>\s*)?(?:<!--[\s\S]*?-->\s*)*<svg\b/i.test(s)||/<!DOCTYPE|<!ENTITY|<\s*(?:script|foreignObject|iframe|object|embed|audio|video)\b|\son[a-z]+\s*=|@import/i.test(s))return false;
  // A copied SVG must be self contained: allow local fragments and embedded
  // raster images only. Never inline it into a document or permit remote links.
  const allowed=(value:string)=>/^#[^\s<>"']+$/u.test(value.trim())||/^data:image\/(?:png|jpeg|gif|webp);base64,[a-z0-9+/=\s]+$/i.test(value.trim());
  for(const m of s.matchAll(/\b(?:xlink:)?href\s*=\s*(["'])([\s\S]*?)\1/gi)){if(!allowed(m[2]))return false;}
  if(/\b(?:xlink:)?href\s*=\s*[^\s"']/i.test(s))return false;
  for(const m of s.matchAll(/url\(\s*(?:(["'])(.*?)\1|([^)]*))\s*\)/gi)){if(!allowed(m[2]??m[3]??''))return false;}
  return true;
}
function imageSignature(ext:string,b:Buffer):boolean{
  if(ext==='.png')return png(b);
  if(ext==='.jpg'||ext==='.jpeg')return b.length>3&&b[0]===255&&b[1]===216&&b[2]===255;
  if(ext==='.pdf')return b.length>8&&b.subarray(0,5).toString('ascii')==='%PDF-';
  if(ext==='.svg')return safeSvg(b);
  if(ext==='.gif')return b.length>=10&&['GIF87a','GIF89a'].includes(b.subarray(0,6).toString('ascii'));
  if(ext==='.bmp')return b.length>=26&&b.subarray(0,2).toString('ascii')==='BM';
  if(ext==='.webp')return b.length>16&&b.subarray(0,4).toString('ascii')==='RIFF'&&b.subarray(8,12).toString('ascii')==='WEBP';return false;
}
function dimensions(ext:string,b:Buffer):Dimensions|undefined{
  if(ext==='.png'&&png(b)){
    const d:Dimensions={width:b.readUInt32BE(16),height:b.readUInt32BE(20)};
    // Natural PNG pixels-per-meter, when present, determines TeX physical trim.
    for(let i=8;i+12<=b.length;){const n=b.readUInt32BE(i);if(n>b.length-i-12)break;const type=b.subarray(i+4,i+8).toString('ascii');if(type==='pHYs'&&n===9&&b[i+16]===1){d.pxPerPtX=b.readUInt32BE(i+8)*0.0254/72;d.pxPerPtY=b.readUInt32BE(i+12)*0.0254/72;break;}if(type==='IDAT')break;i+=12+n;}
    return d.width&&d.height?d:undefined;
  }
  if((ext==='.jpg'||ext==='.jpeg')&&imageSignature(ext,b)){
    let pxPerPtX:number|undefined,pxPerPtY:number|undefined;
    for(let i=2;i+4<b.length;){if(b[i++]!==255)continue;while(b[i]===255)i++;const marker=b[i++];if(marker===0xd9||marker===0xda)break;if(marker===1||marker>=0xd0&&marker<=0xd7)continue;if(i+2>b.length)break;const n=b.readUInt16BE(i);if(n<2||i+n>b.length)break;
      if(marker===0xe0&&n>=16&&b.subarray(i+2,i+7).toString('ascii')==='JFIF\0'){const units=b[i+9],x=b.readUInt16BE(i+10),y=b.readUInt16BE(i+12);if(units===1||units===2){pxPerPtX=x*(units===2?2.54:1)/72;pxPerPtY=y*(units===2?2.54:1)/72;}}
      if([0xc0,0xc1,0xc2,0xc3,0xc5,0xc6,0xc7,0xc9,0xca,0xcb,0xcd,0xce,0xcf].includes(marker)&&n>=8)return{height:b.readUInt16BE(i+3),width:b.readUInt16BE(i+5),pxPerPtX,pxPerPtY};i+=n;
    }
  }
  if(ext==='.gif'&&b.length>=10)return{width:b.readUInt16LE(6),height:b.readUInt16LE(8)};
  if(ext==='.bmp'&&b.length>=26)return{width:Math.abs(b.readInt32LE(18)),height:Math.abs(b.readInt32LE(22))};
  if(ext==='.svg'){
    const head=b.toString('utf8').match(/<svg\b([^>]*)>/i)?.[1]??'';
    const v=/\bviewBox\s*=\s*["'][-\d.e+]+[ ,]+[-\d.e+]+[ ,]+([\d.e+]+)[ ,]+([\d.e+]+)["']/i.exec(head);
    const get=(k:string)=>{const m=new RegExp('\\b'+k+'\\s*=\\s*["\']([\\d.]+)(px|pt|cm|mm|in)?["\']','i').exec(head);if(!m)return undefined;return Number(m[1])*({px:1,pt:4/3,cm:96/2.54,mm:96/25.4,in:96}[m[2]??'px']??1);};
    const w=get('width')??Number(v?.[1]),h=get('height')??Number(v?.[2]);if(Number.isFinite(w)&&Number.isFinite(h)&&w>0&&h>0)return{width:w,height:h};
  }
  return undefined;
}
function baseResult(spec:GraphicSpec):ResolvedGraphic{
  return {id:spec.id,alt:path.basename(spec.filename.replaceAll('\\','/'))||'未解析图像',caption:spec.caption,width:spec.width,widthPx:spec.widthPx,heightPx:spec.heightPx,angle:spec.angle,page:spec.page};
}
function crop(spec:GraphicSpec,d?:Dimensions):ResolvedGraphic['crop']{
  if(!spec.clip||!spec.trim||!d||d.width<=0||d.height<=0)return undefined;
  const x=(d.pxPerPtX||96/72)/d.width,y=(d.pxPerPtY||96/72)/d.height;
  const c={left:spec.trim.left*x,right:spec.trim.right*x,top:spec.trim.top*y,bottom:spec.trim.bottom*y};
  if(Object.values(c).some(v=>!Number.isFinite(v)||v<0)||c.left+c.right>=0.98||c.top+c.bottom>=0.98)return undefined;
  return c;
}
async function availableTool(names:string[],projectRoots:string[]):Promise<string|undefined>{
  // Resolve only exact known executable names on PATH; no shell, CWD search,
  // arbitrary TeX command, or project-local executable will be run.
  const suffix=process.platform==='win32'?'.exe':'';
  for(const name of names)for(const raw of (process.env.PATH??'').split(path.delimiter)){
    const dir=raw.trim().replace(/^"|"$/g,'');if(!path.isAbsolute(dir))continue;
    try{const exe=await fs.realpath(path.join(dir,name+suffix));if(inRoots(exe,projectRoots)||!(await fs.stat(exe)).isFile())continue;return exe;}catch{}
  }return undefined;
}
/** Safe private asset copies; only the copies are added to Webview resource roots. */
export class FigureAssetResolver {
  readonly directory:string;
  private active=0;private waiting:Array<()=>void>=[];
  constructor(private readonly globalDirectory:string){this.directory=path.join(globalDirectory,'figure-assets-v1');}
  private async acquire(){if(this.active>=2)await new Promise<void>(r=>this.waiting.push(r));else this.active++;}
  private release(){const next=this.waiting.shift();if(next)next();else this.active--;}
  private async ensureDirectory(){
    await fs.mkdir(this.directory,{recursive:true,mode:0o700});const s=await fs.lstat(this.directory);
    if(!s.isDirectory()||s.isSymbolicLink()||!inside(await fs.realpath(this.globalDirectory),await fs.realpath(this.directory)))throw new Error('Unsafe private image directory');
  }
  private async publish(name:string,bytes:Buffer):Promise<string>{
    if(!/^[a-f0-9]{64}\.(?:png|jpg|jpeg|svg|gif|webp|bmp)$/.test(name))throw new Error('Invalid derived asset name');
    await this.ensureDirectory();const dest=path.join(this.directory,name);
    const existing=await fs.lstat(dest).catch(()=>undefined);
    if(existing){if(!existing.isFile()||existing.isSymbolicLink()||existing.size!==bytes.length)throw new Error('Invalid cached asset');return dest;}
    const temp=path.join(this.directory,'.'+randomUUID()+'.tmp');
    try{const h=await fs.open(temp,'wx',0o600);try{await h.writeFile(bytes);await h.sync();}finally{await h.close();}
      try{await fs.link(temp,dest);}catch(e){if((e as NodeJS.ErrnoException).code!=='EEXIST')throw e;}
      const stat=await fs.lstat(dest);if(!stat.isFile()||stat.isSymbolicLink()||stat.size!==bytes.length)throw new Error('Invalid published asset');return dest;
    }finally{await fs.unlink(temp).catch(()=>{});}
  }
  private async locate(spec:GraphicSpec,sourcePath:string,roots:string[],rootAliases:string[],context:GraphicsContext):Promise<LocateResult>{
    const literal=literalGraphicPath(spec.filename);
    if(!literal||(!path.isAbsolute(literal)&&/^[A-Za-z]:\//u.test(literal)))return {reasonCode:'unsafe'};
    const baseDirs=[path.dirname(sourcePath),...rootAliases,...roots].filter((x,i,a)=>a.findIndex(y=>same(x,y))===i);
    const dirs=[...baseDirs];
    for(const d of context.directories){
      const literalDir=literalGraphicPath(d);if(!literalDir)continue;
      for(const base of baseDirs){
        const q=path.resolve(base,literalDir);
        // Do not inspect a context directory outside the explicit project bounds.
        if([...roots,...rootAliases].some(r=>same(r,q)||inside(r,q))&&!dirs.some(x=>same(x,q))){
          try{
            const real=await fs.realpath(q);
            if(roots.some(r=>same(r,real)||inside(r,real))&&(await fs.stat(real)).isDirectory())dirs.push(real);
          }catch{/* missing or unusable search directory */}
        }
      }
    }
    const ext=path.extname(literal).toLowerCase();
    // Recognized unsupported graphic formats are reported distinctly (e.g. EPS).
    // A dotted stem remains eligible for known safe appended extensions.
    if(['.eps','.ps','.tif','.tiff','.ico','.avif','.heic'].includes(ext))return {reasonCode:'unsupported'};
    const prioritized=[...new Set([...context.extensions.filter(e=>EXT.has(e)),...EXT])];
    const names=EXT.has(ext)?[literal]:prioritized.map(e=>literal+e);
    let checked=false,unsafe=false;
    for(const base of dirs)for(const name of names){
      const candidate=path.resolve(base,name);
      if(!inRoots(candidate,[...roots,...rootAliases]))continue;
      checked=true;
      try{
        const real=await fs.realpath(candidate);
        if(!inRoots(real,roots)){unsafe=true;continue;}
        if(!EXT.has(path.extname(real).toLowerCase())||!(await fs.stat(real)).isFile())continue;
        return {found:{file:real,roots,origin:'project'}};
      }catch{/* no local candidate */}
    }
    if(unsafe||!checked)return {reasonCode:'unsafe'};
    // Project assets win; installation fallback is restricted to bare names of
    // documented mwe fixtures and exact known extensions only.
    if(mweStem(literal)){
      const dir=await installedMweDirectory(roots);
      if(dir){
        for(const name of names){
          if(name!==path.basename(name)||!MWE_EXT.has(path.extname(name).toLowerCase()))continue;
          const candidate=path.join(dir,name);
          try{
            const real=await fs.realpath(candidate);
            if(!same(real,candidate)||!inside(dir,real)||!(await fs.stat(real)).isFile())continue;
            return {found:{file:real,roots:[dir],origin:'texlive-template'}};
          }catch{/* absent fixture variant */}
        }
      }
      return {reasonCode:'missing',template:true};
    }
    return {reasonCode:'missing'};
  }
  private async readVerified(file:string,roots:string[],max:number){
    if(!inRoots(file,roots))throw new Error('Image outside project roots');const h=await fs.open(file,'r');
    try{const stat=await h.stat();if(!stat.isFile()||stat.size<=0||stat.size>max||!inRoots(await fs.realpath(file),roots))throw new Error('Image exceeds bounds');
      const bytes=Buffer.allocUnsafe(stat.size+1);let used=0;while(used<bytes.length){const n=await h.read(bytes,used,bytes.length-used,used);if(!n.bytesRead)break;used+=n.bytesRead;}
      if(used!==stat.size)throw new Error('Image changed during read');return bytes.subarray(0,used);
    }finally{await h.close()}
  }
  private async convertPdf(bytes:Buffer,page:number,roots:string[]):Promise<{assetPath:string;dims?:Dimensions}> {
    await this.ensureDirectory();const name=hash(Buffer.concat([Buffer.from('pdf-raster-v1:'+page+':'),bytes]))+'.png';const output=path.join(this.directory,name);
    const present=await fs.lstat(output).catch(()=>undefined);if(present){if(!present.isFile()||present.isSymbolicLink()||present.size>MAX_BYTES)throw new Error('Invalid cached PDF preview');const data=await fs.readFile(output);const dims=dimensions('.png',data);if(!dims)throw new Error('Invalid PDF preview');return{assetPath:output,dims};}
    const converters=(await Promise.all(['pdftoppm','pdftocairo'].map(n=>availableTool([n],roots)))).filter((x):x is string=>!!x);if(!converters.length)throw new Error('PDF converter unavailable');
    const tmp=await fs.mkdtemp(path.join(this.directory,'pdf-'));const src=path.join(tmp,'input.pdf'),prefix=path.join(tmp,'page'),rendered=prefix+'.png';
    try{
      await fs.writeFile(src,bytes,{flag:'wx',mode:0o600});
      const args=['-png','-f',String(page),'-l',String(page),'-singlefile','-scale-to','1800','-r','144',src,prefix];
      let renderedOK=false;
      for(const converter of converters){try{
        await fs.unlink(rendered).catch(()=>{});
        await run(converter,args,{timeout:18_000,windowsHide:true,maxBuffer:128*1024,cwd:tmp});
        const st=await fs.stat(rendered);if(!st.isFile()||!st.size||st.size>MAX_BYTES)continue;renderedOK=true;break;
      }catch{/* The second installed local converter can be used if the first is unavailable. */}}
      if(!renderedOK)throw new Error('PDF render failed');
      const st=await fs.stat(rendered);if(!st.isFile()||!st.size||st.size>MAX_BYTES)throw new Error('Invalid PDF render');
      const data=await fs.readFile(rendered);if(!png(data))throw new Error('Invalid PDF render');const dims=dimensions('.png',data);
      const assetPath=await this.publish(name,data);return{assetPath,dims};
    }finally{await fs.unlink(src).catch(()=>{});await fs.unlink(rendered).catch(()=>{});await fs.rmdir(tmp).catch(()=>{});}
  }
  async resolve(spec:GraphicSpec,sourcePath:string,allowedRoots:string[],context:GraphicsContext):Promise<ResolvedGraphic>{
    const base=baseResult(spec);await this.acquire();
    try{
      if(!spec.filename)return {...base,reasonCode:'unsafe',reason:'不支持动态或外部图像路径。'};
      const roots=await realRoots(allowedRoots);
      const aliases=allowedRoots.filter(r=>path.isAbsolute(r)).map(r=>path.resolve(r));
      const result=await this.locate(spec,sourcePath,roots,aliases,context);
      if(!('found' in result)){
        const reason=result.reasonCode==='unsafe'?'图像路径超出当前项目范围，未读取。':
          result.reasonCode==='unsupported'?'该图像格式暂不支持预览；请使用 PDF、PNG、JPEG 或 SVG。':
          result.template?'未找到 TeX Live mwe 示例图；可安装 mwe 宏包，或将同名图像放入项目。':
          '未找到本地图像；请核对文件名及 graphicspath。';
        return {...base,reasonCode:result.reasonCode,reason};
      }
      const {file:actual,roots:assetRoots,origin}=result.found;
      const template=origin==='texlive-template';
      const resolved:ResolvedGraphic={...base,origin,...(template?{placeholder:true}:{}),
        ...(template&&spec.width===undefined&&spec.widthPx===undefined&&spec.heightPx===undefined?{widthPx:360}:{})};
      const ext=path.extname(actual).toLowerCase(),data=await this.readVerified(actual,assetRoots,ext==='.pdf'?MAX_PDF_BYTES:ext==='.svg'?MAX_SVG_BYTES:MAX_BYTES);
      if(!imageSignature(ext,data))return {...resolved,reasonCode:'invalid',reason:ext==='.svg'?'SVG 含外部或活动内容，无法安全预览。':'图像内容与扩展名不匹配。'};
      if(ext==='.pdf'){
        try{const {assetPath,dims}=await this.convertPdf(data,spec.page,roots);return {...resolved,assetPath,crop:crop(spec,dims)};}
        catch{return {...resolved,reasonCode:'render-failed',reason:'PDF 页无法预览；请核对页码及本地 Poppler 转换工具。'};}
      }
      const assetPath=await this.publish(hash(data)+ext,data),dims=dimensions(ext,data);return {...resolved,assetPath,crop:crop(spec,dims)};
    }catch{return {...base,reasonCode:'invalid',reason:'图像读取失败，原文件未修改。'};}
    finally{this.release();}
  }
}
