import { stripLatexComments, hasLatexComments } from "./comment";
import { parseSource, hashText, type SourceBlock } from "./sourcemap";
import { formulaTargets } from "./formula";
import type { ValidatedRevision } from "./safety";
import {visualContext,visualColor,visualDisplayText,type VisualContext} from "./visualText";

type Align = "left"|"center"|"right";
type Rule = "top"|"mid"|"hline"|"bottom";
export interface TableColumn {align:Align;leftRule?:boolean;rightRule?:boolean}
export interface TableCell {id:string;tex:string;editable:boolean;colspan:number;rowspan:number;col:number;align?:Align;reason?:string;background?:string;displayTex?:string}
export interface TableRow {cells:TableCell[];background?:string;ruleBefore?:Rule;ruleAfter?:Rule;partialRules?:Array<{start:number;end:number;kind:"cline"|"cmidrule"}>;partialRulesAfter?:Array<{start:number;end:number;kind:"cline"|"cmidrule"}>}
export interface TableView {id:string;caption?:string;displayCaption?:string;environment:string;style:"booktabs"|"grid"|"plain";columns:TableColumn[];rows:TableRow[];reason?:string}
interface CellLocation extends TableCell {start:number;end:number;wholeStart:number;wholeEnd:number}
interface RowLocation extends Omit<TableRow,"cells">{cells:CellLocation[]}
interface LocatedTable extends Omit<TableView,"rows">{rows:RowLocation[];start:number;end:number}
type Command={name:string;end:number;word:boolean};
type Group={start:number;end:number;after:number};
type Env={name:string;start:number;end:number;begin:boolean};
const CONTAINERS=new Set(["table","table*","threeparttable","sidewaystable","wraptable","adjustbox","center","minipage"]);
const TABULAR=new Set(["tabular","tabular*","tabularx","longtable","xltabular","tabulary"]);
const OPAQUE=new Set(["verbatim","verbatim*","Verbatim","lstlisting","minted","comment","tikzpicture","pgfpicture","tablenotes"]);
const MAX_COLUMNS=128,MAX_ROWS=2000,MAX_CELL=16384,MAX_DEPTH=48;
function fail(s:string):never{throw new Error("Unsafe table edit: "+s);}
function why(s:string):never{throw new Error(s);}
function ws(t:string,i:number,end=t.length){while(i<end&&/[ \t\r\n]/.test(t[i]))i++;return i;}
function commentEnd(t:string,i:number,end=t.length){let j=i+1;while(j<end&&t[j]!=="\r"&&t[j]!=="\n")j++;if(j<end&&t[j]==="\r")j++;if(j<end&&t[j]==="\n")j++;return j;}
function trivia(t:string,i:number,end=t.length){for(i=ws(t,i,end);i<end&&t[i]==="%";i=ws(t,commentEnd(t,i,end),end)){}return i;}
function command(t:string,i:number,end=t.length):Command|undefined{
 if(t[i]!=="\\"||i+1>=end)return undefined;
 if(/[A-Za-z@]/.test(t[i+1])){let j=i+2;while(j<end&&/[A-Za-z@]/.test(t[j]))j++;if(j<end&&t[j]==="*")j++;return {name:t.slice(i+1,j),end:j,word:true};}
 return {name:t[i+1],end:i+2,word:false};
}
function verbEnd(t:string,c:Command,end:number):number|undefined{
 const d=t[c.end];if(!d||/\s/.test(d))return undefined;
 const j=t.indexOf(d,c.end+1);return j>=0&&j<end&&!/[\r\n]/.test(t.slice(c.end+1,j))?j+1:undefined;
}
function mathEnd(t:string,i:number,end:number):number|undefined{
 const pairs=[["$$","$$"],["\\[","\\]"],["\\(","\\)"],["$","$"]];
 const pair=pairs.find(([a])=>t.startsWith(a,i));if(!pair)return undefined;
 for(let j=i+pair[0].length;j<end;){
  if(t[j]==="%"){j=commentEnd(t,j,end);continue;}
  if(t.startsWith(pair[1],j))return j+pair[1].length;
  if(t[j]==="\\"){const c=command(t,j,end);if(!c)return undefined;j=c.end;continue;}
  j++;
 }return undefined;
}
function group(t:string,i:number,end=t.length,open="{",close="}"):Group|undefined{
 if(t[i]!==open)return undefined;
 let d=1;
 for(let j=i+1;j<end;){
  if(t[j]==="%"){j=commentEnd(t,j,end);continue;}
  if(t[j]==="$"||t.startsWith("\\(",j)||t.startsWith("\\[",j)){const z=mathEnd(t,j,end);if(!z)return undefined;j=z;continue;}
  if(t[j]==="\\"){const c=command(t,j,end);if(!c)return undefined;if(c.name==="verb"||c.name==="verb*"){const z=verbEnd(t,c,end);if(!z)return undefined;j=z;}else j=c.end;continue;}
  if(open==="["&&t[j]==="{"){const g=group(t,j,end);if(!g)return undefined;j=g.after;continue;}
  if(t[j]===open&&++d>MAX_DEPTH)return undefined;
  if(t[j]===close&&--d===0)return {start:i+1,end:j,after:j+1};
  j++;
 }return undefined;
}
function required(t:string,i:number,end=t.length):Group{const g=group(t,trivia(t,i,end),end);if(!g)why("缺少或不完整的 LaTeX 参数");return g;}
function optional(t:string,i:number,end=t.length):Group|undefined{
 const j=trivia(t,i,end);if(t[j]!=="[")return undefined;const g=group(t,j,end,"[","]");if(!g)why("不完整的可选参数");return g;
}
function raw(t:string,g:Group){return t.slice(g.start,g.end);}
function envAt(t:string,i:number,end=t.length):Env|undefined{
 const c=command(t,i,end);if(!c||c.name!=="begin"&&c.name!=="end")return undefined;
 const g=group(t,trivia(t,c.end,end),end);if(!g)return undefined;const name=raw(t,g);
 if(!/^[A-Za-z][A-Za-z0-9*_-]*$/.test(name))return undefined;
 return{name,start:i,end:g.after,begin:c.name==="begin"};
}
function opaqueEnd(t:string,e:Env,end:number):Env|undefined{
 const needle="\\end{"+e.name+"}";
 if(e.name==="tablenotes"){
  // tablenotes has prose, not verbatim; use general matcher below when possible.
  return undefined;
 }
 for(let i=e.end;i<end;){
  const j=commentEnd(t,i,end),line=t.slice(i,j);if(line.trim()===needle){const p=i+line.indexOf(needle);return {name:e.name,start:p,end:p+needle.length,begin:false};}i=j;
 }return undefined;
}
function advance(t:string,i:number,end:number):number{
 if(t[i]==="%")return commentEnd(t,i,end);
 if(t[i]==="$"||t.startsWith("\\(",i)||t.startsWith("\\[",i)){const j=mathEnd(t,i,end);if(j===undefined)why("未闭合数学内容");return j;}
 if(t[i]==="{"){const g=group(t,i,end);if(!g)why("未闭合的内容分组");return g.after;}
 if(t[i]==="\\"){const c=command(t,i,end);if(!c)why("不完整的 LaTeX 命令");if(c.name==="verb"||c.name==="verb*"){const j=verbEnd(t,c,end);if(!j)why("不完整的 verbatim 内容");return j;}return c.end;}
 return i+1;
}
function matchEnv(t:string,e:Env,end=t.length):Env|undefined{
 if(OPAQUE.has(e.name)&&["verbatim","verbatim*","Verbatim","lstlisting","minted","comment"].includes(e.name))return opaqueEnd(t,e,end);
 const stack=[e.name];
 for(let i=e.end;i<end;){
  if(t[i]==="\\"){const x=envAt(t,i,end);if(x){if(x.begin){
    if(OPAQUE.has(x.name)&&["verbatim","verbatim*","Verbatim","lstlisting","minted","comment"].includes(x.name)){const c=opaqueEnd(t,x,end);if(!c)return undefined;i=c.end;continue;}
    if(stack.length>=MAX_DEPTH)return undefined;stack.push(x.name);
   }else {if(stack.pop()!==x.name)return undefined;if(!stack.length)return x;}i=x.end;continue;}}
  i=advance(t,i,end);
 }return undefined;
}
function columnSpec(spec:string,depth=0,tabulary=false,context:VisualContext=visualContext()):TableColumn[]{
 if(depth>8)why("列规格嵌套过深");
 const cols:TableColumn[]=[];let pendingRule=false,pendingAlign:Align|undefined;
 function add(align:Align,left=false,right=false){
  const c:TableColumn={align:pendingAlign??align};pendingAlign=undefined;
  if(pendingRule||left)c.leftRule=true;if(right)c.rightRule=true;
  if((pendingRule||left)&&cols.length)cols[cols.length-1].rightRule=true;
  pendingRule=right;cols.push(c);
  if(cols.length>MAX_COLUMNS)why("列数超出安全限制");
 }
 for(let i=trivia(spec,0);i<spec.length; i=trivia(spec,i)){
  const ch=spec[i++];
  if(ch==="|"){pendingRule=true;if(cols.length)cols[cols.length-1].rightRule=true;continue;}
  if(ch==="l"||ch==="c"||ch==="r"){add(ch==="l"?"left":ch==="c"?"center":"right");continue;}
  if(Object.hasOwn(context.columns,ch)){i=required(spec,i).after;add(context.columns[ch]);continue;}
  if(tabulary&&/^[LCRJ]$/u.test(ch)){add(ch==="C"?"center":ch==="R"?"right":"left");continue;}
    if(ch==="p"||ch==="m"||ch==="b"){
   i=required(spec,i).after;add("left");continue;
  }
  if(ch==="X"||ch==="S"){
   const g=optional(spec,i);if(g)i=g.after;add(ch==="S"?"right":"left");continue;
  }
  if(ch==="@"||ch==="!"||ch===">"||ch==="<"){
   const g=required(spec,i);i=g.after;
   if(ch===">"){const value=raw(spec,g);if(/\\centering\b/u.test(value))pendingAlign="center";else if(/\\raggedleft\b/u.test(value))pendingAlign="right";else if(/\\raggedright\b/u.test(value))pendingAlign="left";}
   continue;
  }
  if(ch==="*"){
   const n=required(spec,i),inner=required(spec,n.after);i=inner.after;
   const ns=raw(spec,n).trim();if(!/^[1-9]\d{0,2}$/.test(ns))why("无效的重复列数");
   const repeated=columnSpec(raw(spec,inner),depth+1,tabulary,context);
   const count=Number(ns);if(count*repeated.length+cols.length>MAX_COLUMNS)why("重复列数超出安全限制");
   for(let k=0;k<count;k++)for(const c of repeated)add(c.align,!!c.leftRule,!!c.rightRule);
   continue;
  }
  why("未支持的 LaTeX 列规格："+ch);
 }
 if(pendingRule&&cols.length)cols[cols.length-1].rightRule=true;
 if(!cols.length)why("未找到有效列规格");
 return cols;
}
type Found={env:Env;close:Env;caption?:string};
function captionAt(t:string,c:Command,end:number):{caption:string;end:number}{
 let j=c.end;const opt=optional(t,j,end);if(opt)j=opt.after;
 if(c.name.replace(/\*$/,"")==="captionof")j=required(t,j,end).after;
 const opt2=optional(t,j,end);if(opt2)j=opt2.after;
 const cap=required(t,j,end);
 return{caption:raw(t,cap).trim(),end:cap.after};
}
/** Traverse recognized container regions and known visual wrappers only. Do not invent
 * tables hidden in arbitrary macro arguments. */
function findTables(t:string,start:number,end:number,out:Found[],captions:string[],depth=0):void{
 if(depth>12)why("表格容器嵌套过深");
 for(let i=start;i<end;){
  if(t[i]==="\\"){
   const e=envAt(t,i,end);
   if(e?.begin){
    const cl=matchEnv(t,e,end);if(!cl)why("未闭合表格环境");
    if(TABULAR.has(e.name)){out.push({env:e,close:cl});i=cl.end;continue;}
    if(CONTAINERS.has(e.name)){findTables(t,e.end,cl.start,out,captions,depth+1);i=cl.end;continue;}
    i=cl.end;continue;
   }
   const c=command(t,i,end);
   if(c&&["caption","caption*","captionof","captionof*"].includes(c.name)){
    const cap=captionAt(t,c,end);captions.push(cap.caption);i=cap.end;continue;
   }
   // Common table-size wrappers: unlike unknown macros we know which argument is content.
   if(c&&["resizebox","resizebox*","scalebox"].includes(c.name)){
    let j=c.end;const a=required(t,j,end);j=a.after;
    if(c.name.startsWith("resizebox"))j=required(t,j,end).after;
    else{const opt=optional(t,j,end);if(opt)j=opt.after;}
    const body=required(t,j,end);findTables(t,body.start,body.end,out,captions,depth+1);i=body.after;continue;
   }
  }
  i=advance(t,i,end);
 }
}
function tableHeader(t:string,e:Env,close:Env,context:VisualContext):{columns:TableColumn[];body:number}{
 let i=e.end;
 if(e.name==="tabular*"||e.name==="tabularx"||e.name==="xltabular"||e.name==="tabulary")i=required(t,i,close.start).after;
 const pos=optional(t,i,close.start);if(pos)i=pos.after;
 const spec=required(t,i,close.start);
 return {columns:columnSpec(raw(t,spec),0,e.name==="tabulary",context),body:spec.after};
}
function kernelBounds(t:string,start:number,end:number):{start:number;end:number;interiorComment:boolean}{
 // Leading/trailing whitespace and complete comments are immutable. An interior comment
 // makes a cell readonly instead of relocating its protected bytes.
 const s=trivia(t,start,end);
 let tail=end;while(tail>s&&/[ \t\r\n]/.test(t[tail-1]))tail--;
 let firstComment=-1;
 for(let i=s;i<tail;){
  if(t[i]==="%"){firstComment=i;break;}
  if(t[i]==="\\"){const c=command(t,i,tail);if(!c)break;i=c.end;continue;}
  i++;
 }
 if(firstComment>=0){
  if(trivia(t,firstComment,end)!==end)return {start:s,end:tail,interiorComment:true};
  tail=firstComment;while(tail>s&&/[ \t\r\n]/.test(t[tail-1]))tail--;
 }
 return {start:s,end:Math.max(s,tail),interiorComment:false};
}
function mathSafe(tex:string):boolean{
 const sample="Safe context "+tex+" end.";
 const blocks=parseSource(sample,"file:///synthetic-table-math.tex");
 const targets=blocks.flatMap(formulaTargets);
 // math formula validation must cover the complete inner contents, with no removed
 // label/comment suffix; otherwise a cell would expose a hidden protected construct.
 const open=tex.startsWith("$$")?2:tex.startsWith("\\(")||tex.startsWith("\\[")?2:1;
 const close=open;
 return targets.length===1&&targets[0].tex===tex.slice(open,tex.length-close).trim();
}
const CELL_TEXT_ONE=new Set(["textbf","textit","emph","textnormal","textrm","textsf","texttt","textsl","textsc","textup","underline","mbox","num","unit","textsuperscript","textsubscript"]);
const CELL_TEXT_TWO=new Set(["SI","qty","numrange"]);
const CELL_NOARG=new Set(["bfseries","itshape","rmfamily","sffamily","ttfamily","upshape","normalfont","LaTeX","TeX","ldots","dots","quad","qquad","enspace","textemdash","textendash","textellipsis","textasciitilde","textbackslash"]);
const CELL_SYMBOL=new Set(["&","%","_","$","#","{","}"," ",",",";",":","!","-","/","|"]);
function safeCellKernel(t:string):boolean{
 if(t.length>MAX_CELL||/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F-\u009F\u2028\u2029\uFEFF\p{Cf}\p{Cs}]/u.test(t)||t.includes("^^")||/\r(?!\n)|\n[ \t\r]*\n/u.test(t))return false;
 // A comment is a protected source construct; never accept one in newly generated cell text,
 // including between a command and its arguments. Escaped percent is a literal symbol.
 for(let i=0;i<t.length;i++){
  if(t[i]!=="%")continue;
  let slashes=0;for(let j=i-1;j>=0&&t[j]==="\\";j--)slashes++;
  if(slashes%2===0)return false;
 }
 let d=0;
 for(let i=0;i<t.length;){
  const ch=t[i];
  if(ch==="$"||t.startsWith("\\(",i)||t.startsWith("\\[",i)){
   const j=mathEnd(t,i,t.length);if(j===undefined||!mathSafe(t.slice(i,j)))return false;i=j;continue;
  }
  if(ch==="\\"){
   const c=command(t,i);if(!c)return false;
   if(!c.word){if(!CELL_SYMBOL.has(c.name))return false;i=c.end;continue;}
   if(CELL_NOARG.has(c.name)){i=c.end;continue;}
   if(CELL_TEXT_ONE.has(c.name)||CELL_TEXT_TWO.has(c.name)){
    try{let j=c.end;const opt=optional(t,j);if(opt){
     if(!["num","unit","SI","qty","numrange"].includes(c.name)||!safeCellKernel(raw(t,opt)))return false;
     j=opt.after;
    }
     const g=required(t,j);if(!safeCellKernel(raw(t,g)))return false;j=g.after;
     if(CELL_TEXT_TWO.has(c.name)){const b=required(t,j);if(!safeCellKernel(raw(t,b)))return false;j=b.after;}
     i=j;continue;}catch{return false;}
   }
   if(c.name==="ensuremath"){
    try{const g=required(t,c.end);if(!mathSafe("$"+raw(t,g)+"$"))return false;i=g.after;continue;}catch{return false;}
   }
   return false;
  }
  if(ch==="%"||ch==="#"||ch==="&"||ch==="^"||ch==="_"||ch.charCodeAt(0)===96)return false;
  if(ch==="{"&&++d>MAX_DEPTH)return false;
  if(ch==="}"&&--d<0)return false;
  i+=String.fromCodePoint(t.codePointAt(i)!).length;
 }
 return d===0;
}
function cell(t:string,start:number,end:number,offset:number,context:VisualContext):CellLocation{
 const wholeStart=start+offset,wholeEnd=end+offset;
 let k=kernelBounds(t,start,end),colspan=1,rowspan=1,align:Align|undefined,seenCol=false,seenRow=false,background:string|undefined;
 const color=command(t,k.start,k.end);if(color?.name==="cellcolor"){const model=optional(t,color.end,k.end),g=required(t,model?.after??color.end,k.end);background=visualColor(raw(t,g),context,model&&raw(t,model));k=kernelBounds(t,g.after,k.end); }
 const readonly=(reason:string):CellLocation=>({id:"",tex:t.slice(k.start,k.end),editable:false,colspan,rowspan,col:0,align,background,reason,start:k.start+offset,end:k.end+offset,wholeStart,wholeEnd});
 // Exact wrapper grammar; fixed arguments and braces stay outside the editable kernel.
 try{
  for(let depth=0;depth<4;depth++){
   const c=command(t,k.start,k.end);
   if(!c||c.name!=="multicolumn"&&c.name!=="multirow")break;
   let i=c.end;const firstOpt=optional(t,i,k.end);if(firstOpt)i=firstOpt.after;
   const n=required(t,i,k.end);const nText=raw(t,n).trim();i=n.after;
   if(!/^[1-9]\d{0,2}$/.test(nText))why("复杂或无效的跨行/跨列参数");
   const count=Number(nText);if(count>MAX_COLUMNS)why("跨行/跨列参数过大");
   let content:Group;
   if(c.name==="multicolumn"){
    if(seenCol)why("重复的跨列包装");seenCol=true;colspan=count;
    const spec=required(t,i,k.end),columns=columnSpec(raw(t,spec),0,false,context);if(columns.length!==1)why("无效的跨列对齐");
    align=columns[0].align;content=required(t,spec.after,k.end);
   }else{
    if(seenRow)why("重复的跨行包装");seenRow=true;rowspan=count;
    const big=optional(t,i,k.end);if(big)i=big.after;
    const width=required(t,i,k.end);i=width.after;
    const move=optional(t,i,k.end);if(move)i=move.after;
    content=required(t,i,k.end);
   }
   if(trivia(t,content.after,k.end)!==k.end)why("跨行/跨列命令后存在其他内容");
   k=kernelBounds(t,content.start,content.end);
  }
 }catch(e){why(e instanceof Error?e.message:"无效单元格包装");}
 if(k.interiorComment)return readonly("单元格含内部注释，保持只读");
 const tex=t.slice(k.start,k.end);
 if(hasLatexComments(tex)||!safeCellKernel(tex))return readonly("单元格含复杂或受保护 LaTeX，保持只读");
 return {id:"",tex,editable:true,colspan,rowspan,col:0,align,background,start:k.start+offset,end:k.end+offset,wholeStart,wholeEnd};
}
function lineRange(t:string,c:Command,end:number,cols:number):{range:{start:number;end:number;kind:"cline"|"cmidrule"};after:number}{
 let i=c.end;const opt=optional(t,i,end);if(opt)i=opt.after;i=trivia(t,i,end);
 if(c.name==="cmidrule"&&t[i]==="("){const g=group(t,i,end,"(",")");if(!g)why("cmidrule 参数不完整");i=g.after;}
 const g=required(t,i,end),m=/^(\d+)\s*-\s*(\d+)$/.exec(raw(t,g).trim());
 if(!m||Number(m[1])<1||Number(m[2])<Number(m[1])||Number(m[2])>cols)why("表格部分横线范围无效");
 return {range:{start:Number(m[1])-1,end:Number(m[2])-1,kind:c.name as "cline"|"cmidrule"},after:g.after};
}
function parseRows(t:string,start:number,end:number,cols:number,offset:number,context:VisualContext):{rows:RowLocation[];style:"booktabs"|"grid"|"plain";caption?:string;reason?:string}{
 const rows:RowLocation[]=[];let pos=start,cellStart=start;let row:CellLocation[]=[];
 let pending:Rule|undefined,partial:NonNullable<TableRow["partialRules"]>=[],book=false,grid=false,caption:string|undefined,background:string|undefined;
 function finish(cellEnd:number){
  row.push(cell(t,cellStart,cellEnd,offset,context));
  const r:RowLocation={cells:row,background};if(pending)r.ruleBefore=pending;if(partial.length)r.partialRules=partial;
  rows.push(r);if(rows.length>MAX_ROWS)why("表格行数超出安全限制");
  pending=undefined;partial=[];row=[];background=undefined;
 }
 while(pos<end){
  // Rules, caption rows, and comments can occur between rows. Only recognized directives are
  // treated as structure; unknown material stays in the cell and cannot be edited.
  if(!row.length&&trivia(t,cellStart,end)===pos&&t[pos]==="\\"){
   const c=command(t,pos,end);
   if(c){
    const rn:Record<string,Rule>={toprule:"top",midrule:"mid",bottomrule:"bottom",hline:"hline"};
    if(rn[c.name]){
     pending=rn[c.name];book ||= c.name!=="hline";grid ||= c.name==="hline";
     const g=optional(t,c.end,end);pos=g?.after??c.end;cellStart=pos;continue;
    }
    if(c.name==="cline"||c.name==="cmidrule"){
     const g=lineRange(t,c,end,cols);partial.push(g.range);book ||= c.name==="cmidrule";grid ||= c.name==="cline";pos=g.after;cellStart=pos;continue;
    }
    if(c.name==="rowcolor"){const model=optional(t,c.end,end),g=required(t,model?.after??c.end,end);background=visualColor(raw(t,g),context,model&&raw(t,model));pos=g.after;cellStart=pos;continue;}
    if(c.name==="addlinespace"){
     const g=optional(t,c.end,end);pos=g?.after??c.end;cellStart=pos;continue;
    }
    if(["endfirsthead","endhead","endfoot","endlastfoot","noalign","specialrule"].includes(c.name))why("长表重复表头/复杂横线结构暂不支持安全编辑");
    if(["caption","caption*","captionof","captionof*"].includes(c.name)){
     const g=captionAt(t,c,end);caption=g.caption;pos=trivia(t,g.end,end);
     // A longtable caption row may be followed by a label then row delimiter.
     const lab=command(t,pos,end);if(lab?.name==="label")pos=trivia(t,required(t,lab.end,end).after,end);
     const delimiter=command(t,pos,end);if(delimiter&&(delimiter.name==="\\"||delimiter.name==="tabularnewline")){
      let i=delimiter.end;if(t[i]==="*")i++;const spacing=optional(t,i,end);pos=spacing?.after??i;
     }
     cellStart=pos;continue;
    }
   }
  }
  const ch=t[pos];
  if(ch==="%"){pos=commentEnd(t,pos,end);continue;}
  if(ch==="$"||t.startsWith("\\(",pos)||t.startsWith("\\[",pos)){const j=mathEnd(t,pos,end);if(!j)why("表格含未闭合的数学公式");pos=j;continue;}
  if(ch==="{"){const g=group(t,pos,end);if(!g)why("表格含未闭合分组");pos=g.after;continue;}
  if(ch==="}")why("表格含不匹配的右括号");
  if(ch==="&"){row.push(cell(t,cellStart,pos,offset,context));if(row.length>MAX_COLUMNS)why("表格列数异常");pos++;cellStart=pos;continue;}
  if(ch==="\\"){
   const e=envAt(t,pos,end);
   if(e?.begin){const close=matchEnv(t,e,end);if(!close)why("单元格内嵌环境不完整");pos=close.end;continue;}
   const c=command(t,pos,end);if(!c)why("不完整的表格命令");
   if(c.name==="\\"||c.name==="tabularnewline"||c.name==="tabularnewline*"){
    finish(pos);let i=c.end;if(t[i]==="*")i++;const spacing=optional(t,i,end);pos=spacing?.after??i;cellStart=pos;continue;
   }
   if(c.name==="verb"||c.name==="verb*"){const j=verbEnd(t,c,end);if(!j)why("无效 verbatim 命令");pos=j;continue;}
   pos=c.end;continue;
  }
  pos++;
 }
 if(row.length||trivia(t,cellStart,end)!==end)finish(end);
 if(!rows.length)why("没有可识别的数据行");
 if(pending)rows[rows.length-1].ruleAfter=pending;
 if(partial.length)rows[rows.length-1].partialRulesAfter=partial;
 const occupied=new Array<number>(cols).fill(0);
 const sourceRows=rows.map(r=>r.cells.map(c=>({...c})));let overlap=false;
 rows.forEach((r,ri)=>{
  let col=0;const visible:CellLocation[]=[];
  for(const c of r.cells){
   if(col+c.colspan>cols)why("单元格数量超过列规格");
   c.col=col;c.id="r"+(ri+1)+"c"+(col+1);
   if(occupied[col]>ri){
    // LaTeX multirow uses an explicit empty placeholder in each covered physical column.
    if(c.tex.trim()||c.colspan!==1||c.rowspan!==1)overlap=true;
   }else{
    for(let j=col;j<col+c.colspan;j++){
     if(occupied[j]>ri)overlap=true;
     occupied[j]=ri+c.rowspan;
    }
    if(ri+c.rowspan>rows.length)why("跨行单元格伸出表格末行");
    visible.push(c);
   }
   col+=c.colspan;
  }
  if(col!==cols&&!occupied.slice(col).every(end=>end>ri))why("数据行的单元格数量与列规格不一致");
  r.cells=visible;
 });
 if(overlap){
  const reason="表格跨行结构冲突 · 按源码顺序只读预览";
  rows.forEach((r,i)=>{let col=0;r.cells=sourceRows[i].map(c=>{const cell={...c,id:"r"+(i+1)+"c"+(col+1),col,rowspan:1,editable:false,reason};col+=c.colspan;return cell;});});
  return {rows,style:book?"booktabs":grid?"grid":"plain",caption,reason};
 }
 return {rows,style:book?"booktabs":grid?"grid":"plain",caption};
}
function locate(block:SourceBlock,context:VisualContext=visualContext()):LocatedTable[]{
 if(block.kind!=="table")return [];
 const t=block.source,found:Found[]=[],captions:string[]=[];
 try{findTables(t,0,t.length,found,captions);}catch(e){return [{id:"table-1",environment:"table",style:"plain",columns:[],rows:[],reason:e instanceof Error?e.message:"复杂表结构，保持只读",start:block.start,end:block.end}];}
 if(!found.length)return [{id:"table-1",environment:"table",style:"plain",columns:[],rows:[],reason:"没有支持的 tabular/tabular*/tabularx/longtable 数据环境，保持源码只读",start:block.start,end:block.end}];
 return found.map((f,i)=>{
  const id="table-"+(i+1),start=f.env.start+block.start,end=f.close.end+block.start,caption=captions.length===1?captions[0]:captions[i];
  try{
   const header=tableHeader(t,f.env,f.close,context),parsed=parseRows(t,header.body,f.close.start,header.columns.length,block.start,context);
   return {id,environment:f.env.name,caption:parsed.caption??caption,style:parsed.style==="plain"&&header.columns.some(c=>c.leftRule||c.rightRule)?"grid":parsed.style,columns:header.columns,rows:parsed.rows,reason:parsed.reason,start,end};
  }catch(e){return {id,environment:f.env.name,caption,style:"plain",columns:[],rows:[],reason:e instanceof Error?e.message:"不支持的表格结构",start,end};}
 });
}
/** Cell IDs alone can be reused after a parser change. Keep offsets host-side. */
export function editableCellRanges(block:SourceBlock){
 return locate(block).flatMap(t=>t.rows.flatMap(r=>r.cells.filter(c=>c.editable)
  .map(c=>[t.id,c.id,c.start-block.start,c.end-block.start,c.tex])));
}
const views=new WeakMap<SourceBlock,{source:string;hash:string;context?:string;data:TableView[]}>();
function publicView(x:LocatedTable,context:VisualContext):TableView{
 const {start:_s,end:_e,rows,...base}=x;
 return {...base,...(base.caption===undefined?{}:{caption:stripLatexComments(base.caption),displayCaption:visualDisplayText(base.caption,context)}),rows:rows.map(r=>({...r,cells:r.cells.map(({start:_a,end:_b,wholeStart:_c,wholeEnd:_d,...c})=>({...c,tex:stripLatexComments(c.tex),displayTex:visualDisplayText(c.tex,context)}))}))};
}
export function tableViews(block:SourceBlock,documentText?:string):TableView[]{
 if(!block||block.kind!=="table"||typeof block.source!=="string")return [];
 if(documentText!==undefined){const prior=views.get(block);if(prior?.context===documentText&&prior.source===block.source&&prior.hash===block.rawHash)return JSON.parse(JSON.stringify(prior.data));const context=visualContext(documentText),baseline=locate(block);const data=locate(block,context).map((t,i)=>{const v=publicView(t,context);if(baseline[i]?.reason||JSON.stringify(baseline[i]?.columns)!==JSON.stringify(t.columns))for(const row of v.rows)for(const cell of row.cells){cell.editable=false;cell.reason??="Custom column definition: display-only until exact context-bound draft identity is supported.";}return v;});views.set(block,{source:block.source,hash:block.rawHash,context:documentText,data});return JSON.parse(JSON.stringify(data));}
 let v=views.get(block);
 if(!v||v.context!==undefined||v.source!==block.source||v.hash!==block.rawHash){v={source:block.source,hash:block.rawHash,data:locate(block).map(t=>publicView(t,visualContext()))};views.set(block,v);}
 return JSON.parse(JSON.stringify(v.data)) as TableView[];
}
function sameBlock(a:SourceBlock,b:SourceBlock,shift:number):boolean{
 return a.kind===b.kind&&a.source===b.source&&a.rawHash===b.rawHash&&a.start+shift===b.start&&a.end+shift===b.end&&a.editable===b.editable;
}
function canon(source:string,claim:SourceBlock):{block:SourceBlock;all:SourceBlock[];index:number}{
 if(!claim||claim.kind!=="table"||!Number.isSafeInteger(claim.start)||!Number.isSafeInteger(claim.end)||claim.start<0||claim.end>source.length||claim.end<=claim.start)fail("invalid table source range");
 const actual=source.slice(claim.start,claim.end);
 if(actual!==claim.source||hashText(actual)!==claim.rawHash)fail("stale table source");
 const all=parseSource(source,claim.uri),index=all.findIndex(b=>b.kind==="table"&&b.id===claim.id&&b.start===claim.start&&b.end===claim.end&&b.rawHash===claim.rawHash);
 if(index<0)fail("table is no longer a canonical source block");
 const block=all[index];
 if(JSON.stringify(block.atoms)!==JSON.stringify(claim.atoms)||JSON.stringify(block.slots)!==JSON.stringify(claim.slots))fail("forged table mapping");
 return {block,all,index};
}
function sameMeta(a:LocatedTable,b:LocatedTable):boolean{
 return a.id===b.id&&a.environment===b.environment&&a.caption===b.caption&&a.style===b.style&&a.reason===b.reason&&JSON.stringify(a.columns)===JSON.stringify(b.columns)&&a.rows.length===b.rows.length;
}
function sameCellShape(a:CellLocation,b:CellLocation):boolean{
 return a.id===b.id&&a.col===b.col&&a.colspan===b.colspan&&a.rowspan===b.rowspan&&a.align===b.align&&a.background===b.background;
}
export function validateTableCellEdit(source:string,claim:SourceBlock,tableId:string,cellId:string,newTex:string):ValidatedRevision{
 if(typeof source!=="string"||typeof tableId!=="string"||typeof cellId!=="string"||typeof newTex!=="string"||newTex.length>MAX_CELL)fail("invalid cell edit");
 const {block,all,index}=canon(source,claim),oldTables=locate(block,visualContext(source)),tab=oldTables.find(t=>t.id===tableId);
 if(!tab||tab.reason)fail("table has unsupported or readonly structure");
 const baseline=locate(block).find(t=>t.id===tableId);if(!baseline||baseline.reason||JSON.stringify(baseline.columns)!==JSON.stringify(tab.columns))fail("custom column declaration is display-only");
 const target=tab.rows.flatMap(r=>r.cells).find(c=>c.id===cellId);
 if(!target||!target.editable)fail("cell is missing or readonly");
 if(newTex.trim()!==newTex||/\r(?!\n)/u.test(newTex))fail("cell text must be trimmed");
 let replacement=newTex.replaceAll("\r\n","\n");
 if(target.tex.includes("\r\n")||(!target.tex.includes("\n")&&source.includes("\r\n")))replacement=replacement.replaceAll("\n","\r\n");
 if(!safeCellKernel(replacement))fail("unsafe or malformed cell content");
 if(replacement===target.tex)return {result:source,edits:[]};
 const result=source.slice(0,target.start)+replacement+source.slice(target.end),delta=replacement.length-(target.end-target.start);
 const nextAll=parseSource(result,block.uri);
 if(nextAll.length!==all.length)fail("cell edit changes document block structure");
 for(let i=0;i<all.length;i++)if(i!==index&&!sameBlock(all[i],nextAll[i],i>index?delta:0))fail("unrelated source block changed");
 const nextBlock=nextAll[index];
 if(nextBlock.kind!=="table"||nextBlock.start!==block.start||nextBlock.end!==block.end+delta)fail("table boundary changed");
 const nextTables=locate(nextBlock,visualContext(result));
 if(oldTables.length!==nextTables.length)fail("table count changed");
 let verified=false;
 for(let ti=0;ti<oldTables.length;ti++){
  const a=oldTables[ti],b=nextTables[ti];if(!sameMeta(a,b))fail("table caption, rule or column structure changed");
  for(let ri=0;ri<a.rows.length;ri++){
   const x=a.rows[ri],y=b.rows[ri];
   if(x.background!==y.background||x.ruleBefore!==y.ruleBefore||x.ruleAfter!==y.ruleAfter||JSON.stringify(x.partialRules)!==JSON.stringify(y.partialRules)||JSON.stringify(x.partialRulesAfter)!==JSON.stringify(y.partialRulesAfter)||x.cells.length!==y.cells.length)fail("table row structure changed");
   for(let ci=0;ci<x.cells.length;ci++){
    const c=x.cells[ci],n=y.cells[ci];if(!sameCellShape(c,n))fail("table span or cell alignment changed");
    if(a.id===tableId&&c.id===cellId){
     const sameKernel=replacement.length?n.start===target.start&&n.end===target.end+delta:n.start===n.end&&n.start>=target.start&&n.start<=c.wholeEnd+delta;
     if(!n.editable||n.tex!==replacement||!sameKernel||n.wholeStart!==c.wholeStart||n.wholeEnd!==c.wholeEnd+delta)fail("cell does not reparse to exact target content");verified=true;
    }else{
     const shift=c.wholeStart>=target.wholeEnd?delta:0;
     if(c.tex!==n.tex||c.editable!==n.editable||c.reason!==n.reason||c.start+shift!==n.start||c.end+shift!==n.end||c.wholeStart+shift!==n.wholeStart||c.wholeEnd+shift!==n.wholeEnd)fail("unrelated cell content or source mapping changed");
    }
   }
  }
 }
 if(!verified)fail("selected cell not found after edit");
 return {result,edits:[{start:target.start,end:target.end,text:replacement}]};
}

