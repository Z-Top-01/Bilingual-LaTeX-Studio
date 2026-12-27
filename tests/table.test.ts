import {test} from "node:test";
import assert from "node:assert/strict";
import {parseSource,hashText} from "../src/core/sourcemap";
import {tableViews,validateTableCellEdit} from "../src/core/table";
import {validateRevision} from "../src/core/safety";
const uri="file:///synthetic-tables.tex";
function block(t:string){const b=parseSource(t,uri).find(b=>b.kind==="table");assert.ok(b);return b;}
function view(t:string){return tableViews(block(t))[0];}
function change(t:string,cellId:string,tex:string,tableId="table-1"){return validateTableCellEdit(t,block(t),tableId,cellId,tex);}
const book="Intro paragraph.\r\n\r\n\\begin{table}[t]\r\n\\centering\r\n\\caption{Example results.}\\label{tab:demo}\r\n\\begin{tabular}{lcr}\r\n\\toprule\r\nModel & Throughput & Quality \\\\ % heading comment\r\n\\midrule\r\nBaseline & 12.34 & 74.9\\% \\\\ % preserve this comment\r\nOurs & 14.25 & 99.0\\% \\\\\r\n\\bottomrule\r\n\\end{tabular}\r\n\\end{table}\r\n\r\nNext paragraph.";
test("float and caption never translated; booktabs data editable, CRLF and label/comment remain exact",()=>{
 const b=block(book);assert.equal(b.editable,false);assert.ok(b.source.includes("\\caption"));
 assert.equal(parseSource(book,uri).filter(x=>x.kind==="table").length,1);
 assert.ok(!parseSource(book,uri).some(x=>x.kind==="caption"&&x.editable));
 const v=view(book);
 assert.equal(v.style,"booktabs");assert.equal(v.caption,"Example results.");assert.equal(v.columns.length,3);assert.equal(v.rows.length,3);
 assert.equal(v.rows[0].ruleBefore,"top");assert.equal(v.rows[1].ruleBefore,"mid");assert.equal(v.rows[2].ruleAfter,"bottom");
 assert.equal(v.rows[1].cells[1].tex,"12.34");assert.equal(v.rows[1].cells[1].editable,true);
 const r=change(book,"r2c2","13.57");
 assert.equal(r.result,book.replace("12.34","13.57"));assert.equal(r.edits.length,1);
 assert.equal(book.slice(r.edits[0].start,r.edits[0].end),"12.34");
 assert.throws(()=>validateRevision(book,b,[{slotId:"s1",expectedOldText:"12.34",replacement:"0"}]),/Unsafe revision/);
});
test("hline, cline, grid columns and alignment; repeated column specs and S",
 ()=>{
 const t="\\begin{tabular}{|l|*{2}{c|}S[table-format=2.2]|}\\hline\nA & B & C & 11.2 \\\\\n\\cline{2-3}\nD & E & F & 17.8 \\\\ \\hline\n\\end{tabular}";
 const v=view(t);
 assert.equal(v.reason,undefined);assert.equal(v.style,"grid");assert.deepEqual(v.columns.map(c=>c.align),["left","center","center","right"]);
 assert.ok(v.columns.every(c=>c.leftRule||c.rightRule));assert.deepEqual(v.rows[1].partialRules,[{start:1,end:2,kind:"cline"}]);
 assert.equal(change(t,"r2c4","21.7").result,t.replace("17.8","21.7"));
});
test("tabularx/tabular*/longtable/threeparttable and wrapped table discovery",
 ()=>{
 for(const env of ["tabular*","tabularx","longtable","tabular"]){
  const args=(env==="tabular*"||env==="tabularx"?"{\\linewidth}":"")+"{p{2cm}m{2cm}b{1cm}"+(env==="tabularx"?"X":"l")+"}";
  const inner="\\begin{"+env+"}"+args+"\nA & B & C & D \\\\\nE & F & G & H\n\\end{"+env+"}";
  const t="\\begin{threeparttable}\n\\caption{A caption.}\n\\resizebox{\\linewidth}{!}{"+inner+"}\n\\end{threeparttable}";
  const v=view(t);assert.equal(v.reason,undefined,t);assert.equal(v.environment,env);assert.equal(v.caption,"A caption.");assert.equal(v.rows.length,2);
  const r=change(t,"r2c3","Revised");assert.equal(r.result,t.replace("G & H","Revised & H"));
 }
});
test("multicolumn/multirow fixed wrappers; covered placeholder not displayed",
 ()=>{
 const t="\\begin{tabular}{lcc}\n\\multicolumn{3}{c}{Heading} \\\\\n\\multirow{2}{*}{Group} & A & 1 \\\\\n & B & 2 \\\\\n\\end{tabular}";
 const v=view(t);assert.equal(v.reason,undefined);assert.equal(v.rows[0].cells[0].colspan,3);assert.equal(v.rows[0].cells[0].align,"center");
 assert.equal(v.rows[1].cells[0].rowspan,2);assert.deepEqual(v.rows[2].cells.map(c=>c.col),[1,2]);
 const r=change(t,"r2c1","Revised");assert.equal(r.result,t.replace("{Group}","{Revised}"));
 const h=change(t,"r1c1","New heading");assert.equal(h.result,t.replace("{Heading}","{New heading}"));
 assert.throws(()=>change(t,"r3c1","Covered"),/Unsafe table edit/);
});
test("math, escaped ampersands, safe textual wrappers, empty entries and duplicate cells",
 ()=>{
 const t="\\begin{tabular}{lcc}\nA \\& B & $\\frac{x}{y}$ & 11 \\\\\nSame & Same &  \\\\\n\\end{tabular}";
 const v=view(t);assert.equal(v.reason,undefined);assert.equal(v.rows[0].cells[0].tex,"A \\& B");assert.equal(v.rows[0].cells[1].editable,true);
 assert.equal(change(t,"r1c2","$\\sqrt{x}$").result,t.replace("$\\frac{x}{y}$","$\\sqrt{x}$"));
 assert.equal(change(t,"r2c2","\\textbf{New}").result,t.replace("Same & Same","Same & \\textbf{New}"));
 const blank=change(t,"r2c3","6.7");assert.equal(blank.result,t.replace("Same & Same &  ","Same & Same &  6.7"));
 const deleted=change(t,"r1c3","");assert.equal(deleted.result,t.replace("& 11 ","&  "));
});
test("cell protected refs, internal comments, unknown macros readonly; other cells independently editable",
 ()=>{
 const t="\\begin{tabular}{lll}\n\\cite{ref} & Unknown \\foo{X} & 1 \\\\\nA % preserve interior\nB & Safe & 2 \\\\\n\\end{tabular}";
 const v=view(t);assert.equal(v.reason,undefined);
 assert.equal(v.rows[0].cells[0].editable,false);assert.equal(v.rows[0].cells[1].editable,false);
 assert.equal(v.rows[1].cells[0].editable,false);assert.equal(v.rows[1].cells[1].editable,true);
 assert.throws(()=>change(t,"r1c1","cite"),/Unsafe table edit/);
 assert.equal(change(t,"r2c3","3").result,t.replace("& 2 ","& 3 "));
});
test("invalid structure does not invent a table; malformed row/unsupported columns/longtable headers readonly",
 ()=>{
 for(const t of [
  "\\begin{tabular}{lc}\nOne cell \\\\\n\\end{tabular}",
  "\\begin{tabular}{Q}\nA\\\\\n\\end{tabular}",
  "\\begin{longtable}{lc}\nA&B\\\\\\endfirsthead\nC&D\\\\\n\\end{longtable}"
 ]){
  const v=view(t);assert.ok(v.reason,t);assert.equal(v.rows.length,0);
  assert.throws(()=>change(t,"r1c1","other"),/Unsafe table edit/);
 }
 const overlap="\\begin{tabular}{lc}\\multirow{2}{*}{A}&B\\\\X&C\\\\\\end{tabular}";
 const retained=view(overlap);assert.match(retained.reason!,/跨行结构冲突/);assert.deepEqual(retained.rows.map(r=>r.cells.map(c=>c.tex)),[["A","B"],["X","C"]]);assert.ok(retained.rows.every(r=>r.cells.every(c=>!c.editable)));
 assert.throws(()=>change(overlap,"r1c1","other"),/Unsafe table edit/);
});
test("row/column/label/IO/unknown/unsafe macros rejected, stale or forged blocks denied",
 ()=>{
 for(const v of ["a&b","a\\\\b","\\multicolumn{3}{c}{x}","\\multirow{2}{*}{x}","\\label{x}","\\cite{r}","\\ref{r}","\\input{secret}","\\write18{x}","\\def\\x{y}","\\begin{table}","$x$ & y","$\\input{x}$","bad%comment","\\textbf%comment\n{x}","\\num[\\input{x}]{1}","\\textbf{x","\\unknown{x}","x#1","x^^5cinput","x\u202e"])assert.throws(()=>change(book,"r2c2",v),/Unsafe table edit/,v);
 const b=block(book);assert.throws(()=>validateTableCellEdit(book.replace("12.34","12.35"),b,"table-1","r2c2","4"),/stale/);
 assert.throws(()=>validateTableCellEdit(book,{...b,rawHash:hashText("wrong")},"table-1","r2c2","4"),/stale/);
 assert.throws(()=>validateTableCellEdit(book,{...b,atoms:[]},"table-1","r2c2","4"),/forged/);
});
test("all figure forms and protected standalone captions are never translated",
 ()=>{
 const src="First prose.\n\n\\includegraphics[width=1in]{image.png}\n\n\\captionof{figure}{Standalone caption}\n\n\\begin{figure*}\\caption{Figure caption}\\begin{subfigure}{.5\\linewidth}\\includegraphics{a.pdf}\\end{subfigure}\\end{figure*}\n\n\\begin{tikzpicture}\\draw (0,0)--(1,1);\\end{tikzpicture}\n\nLast prose.";
 const bs=parseSource(src,uri);
 assert.equal(bs.filter(b=>b.kind==="figure").length,3);
 assert.equal(bs.find(b=>b.kind==="caption")?.editable,false);
 assert.ok(bs.filter(b=>b.kind==="figure").every(b=>!b.editable&&b.slots.length===0));
 assert.equal(bs.filter(b=>b.editable).length,2);
});
test("multiple tabulars retain exact target and old view clone, other table unchanged",
 ()=>{
 const t="\\begin{table}\n\\caption{Two panels}\n\\begin{tabular}{cc}A & B\\\\C & D\\end{tabular}\n\\begin{tabular}{cc}A & B\\\\C & D\\end{tabular}\n\\end{table}";
 const b=block(t),v=tableViews(b);assert.equal(v.length,2);assert.equal(v[1].id,"table-2");
 v[1].rows[0].cells[1].tex="UI mutation";
 assert.equal(tableViews(b)[1].rows[0].cells[1].tex,"B");
 const r=validateTableCellEdit(t,b,"table-2","r1c2","Revised");
 assert.equal(r.result,t.slice(0,t.lastIndexOf("A & B")+4)+"Revised"+t.slice(t.lastIndexOf("A & B")+5));
});


test("partial rules after the final row never move to its upper edge",()=>{
 const t="\\begin{tabular}{cc}A & B\\\\\\cline{2-2}\\end{tabular}";
 const v=view(t);assert.equal(v.reason,undefined);assert.equal(v.rows[0].partialRules,undefined);
 assert.deepEqual(v.rows[0].partialRulesAfter,[{start:1,end:1,kind:"cline"}]);
 assert.equal(change(t,"r1c2","C").result,t.replace("A & B","A & C"));
});

