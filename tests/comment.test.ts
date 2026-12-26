import { test } from "node:test";
import assert from "node:assert/strict";
import { stripLatexComments,extractLatexComments,hasLatexComments,latexCommentSpans } from "../src/core/comment";
import { parseSource,modelText } from "../src/core/sourcemap";
import { formulaTargets,validateFormulaEdit } from "../src/core/formula";
import { tableViews,validateTableCellEdit } from "../src/core/table";

test("line comments, escaped percent and consecutive slash parity; original CRLF retained",()=>{
 const t="50\\% and \\\\% hide me\r\nnext % secret\r\nend % tail";
 assert.equal(stripLatexComments(t),"50\\% and \\\\\r\nnext \r\nend ");
 assert.deepEqual(extractLatexComments(t),["% hide me","% secret","% tail"]);
 assert.deepEqual(latexCommentSpans("😀% secret\n"),[{start:2,end:10}]);
 assert.equal(hasLatexComments("50\\%"),false);
});
test("verb and verb* including percent delimiter, verbatim/minted/listing preserve literal percent",()=>{
 const t="\\verb|% literal| \\verb*%100% % invisible\n"+
 "\\begin{verbatim}\n% visible\n\\end{verbatim}\n"+
 "\\begin{minted}{python}\nprint('50%')\n\\end{minted} % outside\n"+
 "\\begin{lstlisting}\n% code\n\\end{lstlisting}\n";
 const n=stripLatexComments(t);
 assert.deepEqual(extractLatexComments(t),["% invisible","% outside"]);
 for(const visible of ["% literal","%100%","% visible","50%","% code"])assert.ok(n.includes(visible),visible);
});
test("comment environment discards all content even a nested fake environment",()=>{
 const t="before\r\n\\begin{comment}\r\nnot a % real note\r\n\\begin{verbatim}\r\nfake\r\n\\end{comment}\r\nafter";
 const n=stripLatexComments(t);
 assert.equal(n,"before\r\n\r\n\r\n\r\n\r\n\r\nafter");
 assert.equal(extractLatexComments(t).length,1);
 assert.equal(stripLatexComments("A\n\\begin{comment}\nsecret"),"A\n\n");
});
test("source mapping retains all exact comments; isolated comment block sends no translation",()=>{
 const t="% private\r\n\r\n\r\nA paragraph % explain only\r\ncontinues.\r\n\r\n\\begin{comment}\r\nanother secret\r\n\\end{comment}\r\n\r\nFinal.";
 const blocks=parseSource(t,"file:///test.tex");
 assert.equal(blocks.filter(x=>x.kind==="comment").length,2);
 for(const b of blocks) assert.equal(t.slice(b.start,b.end),b.source);
 const p=blocks.find(x=>x.editable&&x.source.includes("A paragraph"))!;
 assert.ok(!modelText(p).includes("explain only"));
 assert.ok(p.atoms.some(x=>x.kind==="comment"&&x.text.includes("explain only")));
});
test("formula payload hides comments; interspersed comments read-only, trailing fixed comments preserved",()=>{
 const t="\\begin{equation}\r\nx+y % private\r\n\\label{x}\r\n\\end{equation}";
 const b=parseSource(t,"file:///test.tex")[0];
 const f=formulaTargets(b)[0];assert.equal(f.tex,"x+y");
 assert.equal(validateFormulaEdit(t,b,f.id,"x+z").result,t.replace("x+y","x+z"));
 const inner="\\begin{equation}\nx+% secret\ny\n\\end{equation}";
 assert.equal(formulaTargets(parseSource(inner,"file:///test.tex")[0]).length,0);
});
test("table public caption and readonly interior cells hide comments, other cells editable",()=>{
 const t="\\begin{table}\r\n\\caption{Visible% secret caption\r\ntext}\r\n"+
 "\\begin{tabular}{ll}\r\nA % private cell\r\nB & 71\\% \\\\ % outside\r\n\\end{tabular}\r\n\\end{table}";
 const b=parseSource(t,"file:///test.tex").find(x=>x.kind==="table")!;
 const tab=tableViews(b)[0], [a,c]=tab.rows[0].cells;
 assert.equal(tab.caption,"Visible\r\ntext");
 assert.equal(a.editable,false);
 assert.ok(!a.tex.includes("private"));
 assert.equal(c.tex,"71\\%");assert.ok(c.editable);
 assert.equal(validateTableCellEdit(t,b,tab.id,c.id,"72\\%").result,t.replace("71\\%","72\\%"));
});


test("starred verb and common listing literals preserve percentages",()=>{
 const t=String.raw`\verb*X100%X \lstinline[language=TeX]|80%| % invisible
\begin{alltt}
75% literal
\end{alltt}`;
 assert.equal(extractLatexComments(t).join(""),"% invisible");
 assert.match(stripLatexComments(t),/100%X/);
 assert.match(stripLatexComments(t),/80%\|/);
 assert.match(stripLatexComments(t),/75% literal/);
});