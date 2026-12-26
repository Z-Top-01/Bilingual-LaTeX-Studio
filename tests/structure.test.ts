import {test} from "node:test";
import assert from "node:assert/strict";
import {parseSource} from "../src/core/sourcemap";
import {validateInsertParagraph,validateDeleteParagraph} from "../src/core/structure";
const uri="file:///paragraphs.tex";
const select=(t:string,idx:number)=>parseSource(t,uri)[idx];

test("insert after a paragraph with CRLF blank separator, leave original source exactly",()=>{
 const t="First ordinary paragraph.\r\n\r\nSecond ordinary paragraph.";
 const b=select(t,0);
 const r=validateInsertParagraph(t,b,"Inserted English prose.");
 assert.equal(r.result,"First ordinary paragraph.\r\n\r\nInserted English prose.\r\n\r\nSecond ordinary paragraph.");
 assert.deepEqual(r.edits,[{start:b.end,end:b.end,text:"\r\n\r\nInserted English prose."}]);
});
test("middle deletion keeps one separator and untouched repeated paragraphs",()=>{
 const t="Same paragraph.\n\nMiddle paragraph.\n\nSame paragraph.";
 const r=validateDeleteParagraph(t,select(t,1));
 assert.equal(r.result,"Same paragraph.\n\nSame paragraph.");
 assert.equal(t.slice(r.edits[0].start,r.edits[0].end),"Middle paragraph.\n\n");
});
test("first or last paragraph at physical document edges can be removed",()=>{
 const t="First text.\r\n\r\nSecond text.\r\n";
 assert.equal(validateDeleteParagraph(t,select(t,0)).result,"Second text.\r\n");
 assert.equal(validateDeleteParagraph(t,select(t,1)).result,"First text.");
});
test("unsafe numeric atoms, commands, comments, math, structure reject deletion",()=>{
 for(const line of ["Protected 74.9\\%.","Protected $x_i$.","Protected \\cite{r}.","Protected % comment\r\ncontinuation.","Protected [group]."]){
  const t="First prose.\r\n\r\n"+line+"\r\n\r\nLast prose.";
  const b=select(t,1);
  assert.throws(()=>validateDeleteParagraph(t,b),/Unsafe/);
 }
});
test("insertion accepts a separate blank boundary but refuses invalid generated prose",()=>{
 const t="First prose with \\cite{r}.\r\n\r\nLast prose.";
 const b=select(t,0);
 assert.equal(validateInsertParagraph(t,b,"New prose.").result,"First prose with \\cite{r}.\r\n\r\nNew prose.\r\n\r\nLast prose.");
 for(const bad of ["Two\nlines","Has 1 number","\\input{x}","$x$","  Leading space","trailing space  ","中文",""]){
  assert.throws(()=>validateInsertParagraph(t,b,bad),/Unsafe/);
 }
});
test("reject stale or forged block, heading, missing or mixed static separator",()=>{
 const t="First prose.\n\nSecond prose.";
 const b=select(t,0);
 assert.throws(()=>validateInsertParagraph(t.replace("First","Other"),b,"New prose."),/Unsafe/);
 assert.throws(()=>validateDeleteParagraph(t,{...b,slots:[]}),/Unsafe/);
 const heading="\\section{Intro}\n\nBody prose.\n\nNext prose.";
 assert.throws(()=>validateInsertParagraph(heading,select(heading,0),"New prose."),/Unsafe/);
 const single="First line.\nSecond line.";
 assert.throws(()=>validateInsertParagraph(single,select(single,0),"New prose."),/Unsafe/);
 const mixed="First line.\r\n\nSecond line.";
 assert.throws(()=>validateInsertParagraph(mixed,select(mixed,0),"New prose."),/Unsafe/);
});
test("reject structure changes touching complex environment or list",()=>{
 const t="First prose.\n\n\\begin{equation}\nx=1\n\\end{equation}\n\nNext prose.";
 assert.throws(()=>validateInsertParagraph(t,select(t,0),"New prose."),/Unsafe/);
 assert.throws(()=>validateDeleteParagraph(t,select(t,0)),/Unsafe/);
 const list="\\begin{itemize}\n\\item First item.\n\\item Second item.\n\\end{itemize}";
 const b=parseSource(list,uri).find(b=>b.kind==="list")!;
 assert.throws(()=>validateInsertParagraph(list,b,"New prose."),/Unsafe/);
});

