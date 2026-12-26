export interface ExportImage {data:Buffer;mime:'image/png'|'image/jpeg'|'image/webp';alt?:string}
export interface ExportTable {caption?:string;rows:string[][]}
export interface ExportRow {english:string;chinese?:string;label?:string;images?:ExportImage[];tables?:ExportTable[];preserveSource?:boolean}
const MAX_IMAGE=4*1024*1024,MAX_IMAGES_TOTAL=24*1024*1024,MAX_TEXT=16*1024*1024,MAX_ROWS=10000,MAX_TABLES=200,MAX_TABLE_ROWS=120,MAX_TABLE_COLUMNS=16,MAX_CELL_CHARS=4096;
const escapeHtml=(x:string)=>x.replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]!));
function imageValid(x:ExportImage){const b=x.data;if(!Buffer.isBuffer(b)||b.length>MAX_IMAGE||b.length<12)return false;
 if(x.mime==='image/png')return b.subarray(0,8).equals(Buffer.from([137,80,78,71,13,10,26,10]));
 if(x.mime==='image/jpeg')return b[0]===255&&b[1]===216&&b[2]===255;
 if(x.mime==='image/webp')return b.subarray(0,4).toString('ascii')==='RIFF'&&b.subarray(8,12).toString('ascii')==='WEBP';return false;}
/** Self-contained static side-by-side export. No remote URL, TeX engine, script,
 * inline SVG, untrusted markup, local path, or arbitrary external resource. */
export function renderBilingualHtml(rows:ExportRow[],title='Bilingual LaTeX Studio'):string{
 if(rows.length>MAX_ROWS)throw new Error('Export row limit exceeded');let size=0,images=0,tableCount=0;
 const budget=(x:string)=>{size+=Buffer.byteLength(x,'utf8');if(size>MAX_TEXT)throw new Error('Export text limit exceeded');return escapeHtml(x);};
 const content=rows.map(r=>{

  const figures=(r.images??[]).map(img=>{
   if(!imageValid(img)||images+img.data.length>MAX_IMAGES_TOTAL)return '<p class="missing">[Image omitted / 图像未导出]</p>';
   images+=img.data.length;return '<figure><img alt="'+escapeHtml((img.alt??'').slice(0,1000))+'" src="data:'+img.mime+';base64,'+img.data.toString('base64')+'"></figure>';
  }).join('');
  const tables=(r.tables??[]).map(t=>{
   if(++tableCount>MAX_TABLES)return '<p class="missing">[Table omitted: export limit / 表格超出导出上限]</p>';
   const shown=t.rows.slice(0,MAX_TABLE_ROWS);let clipped=shown.length<t.rows.length;
   const cols=Math.max(1,...shown.map(c=>Math.min(c.length,MAX_TABLE_COLUMNS)));
   const body=shown.map(c=>{if(c.length>MAX_TABLE_COLUMNS)clipped=true;
    const cells=Array.from({length:cols},(_,j)=>{const cell=c[j]??'';if(cell.length>MAX_CELL_CHARS)clipped=true;return '<td>'+budget(cell.slice(0,MAX_CELL_CHARS))+(cell.length>MAX_CELL_CHARS?'…':'')+'</td>';});return '<tr>'+cells.join('')+'</tr>';
   }).join('');
   const cap=t.caption===undefined?'':budget(t.caption.slice(0,2000))+(t.caption.length>2000?'…':'');
   return '<div class="table-block"><table><caption>'+(cap||'Table / 表格')+'</caption><tbody>'+body+'</tbody></table><p class="table-note">[Simplified cell view / 单元格简化展示；合并、结构与格式以原始源码为准]'+(clipped?' [Truncated / 超出限制的部分未展示]':'')+'</p></div>';
  }).join('');
  const preserved=r.preserveSource===true||r.chinese===r.english||(r.chinese===undefined&&!!r.tables?.length);
  const translated=r.chinese===undefined?(preserved?'<span class="retained">[Source retained / 原样保留]</span>':'<span class="missing">[未翻译 / Not translated]</span>'):(preserved?'<span class="retained">[Source retained / 原样保留]</span><br>':'')+budget(r.chinese);
  return '<section class="row">'+(r.label?'<h2>'+budget(r.label)+'</h2>':'')+'<div class="columns"><div lang="en">'+budget(r.english)+'</div><div lang="zh-CN">'+translated+'</div></div>'+tables+figures+'</section>';

 }).join('\n');
 return '<!DOCTYPE html><html lang="zh-CN"><head><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="default-src \'none\'; img-src data:; style-src \'unsafe-inline\'; base-uri \'none\'; form-action \'none\'"><meta name="viewport" content="width=device-width,initial-scale=1"><title>'+escapeHtml(title.slice(0,500))+'</title><style>@page{size:A4;margin:17mm}body{font:15px/1.6 system-ui,sans-serif;color:#162331;max-width:1200px;margin:24px auto;padding:0 18px}h1{font-size:23px;font-weight:650;line-height:1.25;color:#1b334d;border-bottom:2px solid #607d97;padding-bottom:9px;white-space:pre-wrap;overflow-wrap:anywhere}h2{font-size:13px;font-weight:650;color:#34506a;padding:3px 7px;margin:0 0 7px;background:#edf2f7;border-left:3px solid #607d97;white-space:pre-wrap;overflow-wrap:anywhere}.columns{display:grid;grid-template-columns:minmax(0,1fr) minmax(0,1fr);gap:16px}.columns>div{white-space:pre-wrap;overflow-wrap:anywhere;min-width:0}.columns>div+div{border-left:1px solid #ccd3da;padding-left:14px}.row{border-bottom:1px solid #ccd3da;padding:9px 0;orphans:3;widows:3}figure{margin:12px auto;text-align:center;break-inside:avoid}img{max-width:100%;max-height:210mm}.missing{color:#656e78;font-style:italic}.retained{color:#48617b;font-size:.87em;font-style:italic}.table-block{margin:9px 0 4px;max-width:100%}table{width:100%;border-collapse:collapse;table-layout:fixed;font-size:.83em;line-height:1.35}caption{text-align:left;font-weight:650;padding:4px 0;color:#314c63;white-space:pre-wrap;overflow-wrap:anywhere}td{border:1px solid #b5c0cb;vertical-align:top;padding:4px 5px;white-space:pre-wrap;overflow-wrap:anywhere;word-break:break-word}tr:nth-child(even){background:#f3f6f9}tr{break-inside:avoid}.table-note{font-size:.78em;color:#596c7e;margin:4px 0}@media print{body{margin:0;padding:0;font-size:10pt}.columns{gap:8mm}}</style></head><body><h1>'+escapeHtml(title.slice(0,500))+'</h1><div class="columns"><strong>English / 原文</strong><strong>中文 / Translation</strong></div>'+content+'</body></html>';
}

import * as fs from 'node:fs/promises';
import { constants } from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { pathToFileURL } from 'node:url';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
const run=promisify(execFile),MAX_PDF_BYTES=128*1024*1024;
function browserCandidates():string[]{
 if(process.platform==='win32')return ['C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe','C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe','C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe','C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe'];
 if(process.platform==='darwin')return ['/Applications/Google Chrome.app/Contents/MacOS/Google Chrome','/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge','/Applications/Chromium.app/Contents/MacOS/Chromium'];
 return ['/usr/bin/chromium','/usr/bin/chromium-browser','/usr/bin/google-chrome','/usr/bin/microsoft-edge'];
}
async function browser():Promise<string>{for(const exe of browserCandidates()){try{if((await fs.stat(exe)).isFile())return exe;}catch{/* not installed */}}throw new Error('No supported local browser. Export HTML and print locally instead.');}
async function destination(outputPath:string,extension:string){if(!path.isAbsolute(outputPath)||path.extname(outputPath).toLowerCase()!==extension)throw new Error('Choose an absolute '+extension+' output path');
 // No silent overwrite, including symbolic links. A host may ask the user to choose another path.
 try{await fs.lstat(outputPath);throw new Error('Output already exists; choose a new file');}catch(e){if((e as NodeJS.ErrnoException).code!=='ENOENT')throw e;}
}
async function exclusivePublish(source:string,outputPath:string){
 // Copy to a unique temporary file in the target directory, then hard-link it
 // into place atomically with no overwrite, including races after picker confirmation.
 const dir=path.dirname(outputPath),tmp=await fs.mkdtemp(path.join(dir,'.studio-export-'));
 try{const file=path.join(tmp,'complete');await fs.copyFile(source,file,constants.COPYFILE_EXCL);await fs.link(file,outputPath);}finally{await fs.rm(tmp,{recursive:true,force:true});}
}
export async function writeBilingualHtml(rows:ExportRow[],title:string,outputPath:string):Promise<void>{
 await destination(outputPath,'.html');const tmp=await fs.mkdtemp(path.join(os.tmpdir(),'studio-html-'));
 try{const html=path.join(tmp,'document.html');await fs.writeFile(html,renderBilingualHtml(rows,title),{encoding:'utf8',flag:'wx'});await exclusivePublish(html,outputPath);}finally{await fs.rm(tmp,{recursive:true,force:true});}
}
/** Prints only the same CSP-constrained static document in a fresh local browser
 * profile; does not invoke LaTeX, shell, project scripts or the user's browser profile.
 * Network is disabled for document content by CSP; resolver/proxy and browser flags
 * additionally inhibit network activity of the isolated browser instance. */
export async function writeBilingualPdf(rows:ExportRow[],title:string,outputPath:string):Promise<void>{
 await destination(outputPath,'.pdf');const exe=await browser(),tmp=await fs.mkdtemp(path.join(os.tmpdir(),'studio-pdf-'));
 try{
  const html=path.join(tmp,'document.html'),pdf=path.join(tmp,'document.pdf'),profile=path.join(tmp,'profile');
  await fs.writeFile(html,renderBilingualHtml(rows,title),{encoding:'utf8',flag:'wx'});
  await run(exe,['--headless','--disable-gpu','--no-first-run','--no-default-browser-check','--disable-background-networking','--disable-background-mode','--disable-quic','--disable-dns-prefetch','--no-pings','--disable-breakpad','--disable-crash-reporter','--disable-component-update','--disable-sync','--disable-extensions','--disable-features=Translate,MediaRouter,OptimizationHints','--metrics-recording-only','--disable-domain-reliability','--disable-client-side-phishing-detection','--host-resolver-rules=MAP * ~NOTFOUND','--proxy-server=http://127.0.0.1:1','--proxy-bypass-list=<-loopback>','--user-data-dir='+profile,'--no-pdf-header-footer','--print-to-pdf='+pdf,pathToFileURL(html).href],{timeout:45_000,maxBuffer:1024*1024,windowsHide:true,cwd:tmp});
  const st=await fs.stat(pdf);if(!st.isFile()||st.size<8||st.size>MAX_PDF_BYTES)throw new Error('Invalid or oversized PDF output');
  const fd=await fs.open(pdf,'r');try{const b=Buffer.alloc(5);await fd.read(b,0,5,0);if(b.toString('ascii')!=='%PDF-')throw new Error('Invalid PDF header');}finally{await fd.close();}
  await exclusivePublish(pdf,outputPath);
 }catch(e){throw new Error('Local PDF export failed. Export HTML and print locally instead. '+(e instanceof Error?e.message.slice(0,200):''));}
 finally{await fs.rm(tmp,{recursive:true,force:true,maxRetries:4,retryDelay:250}).catch(()=>{});}
}
