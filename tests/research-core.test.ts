import {test} from "node:test";
import assert from "node:assert/strict";
import {mergeRevision} from "../src/core/merge";
import {checkScientificConsistency} from "../src/core/consistency";
import {lintLatex} from "../src/core/lint";
import {parseSource} from "../src/core/sourcemap";
import {validateInsertRichParagraph,validateDeleteRichParagraph,validateInsertParagraph,validateDeleteParagraph} from "../src/core/structure";
import {tableViews,validateTableCellEdit} from "../src/core/table";
const uri="file:///synthetic.tex";
test("three-way disjoint prose on same slot or different blocks retains independent scientific value",()=>{
 const base="Alpha unique block with zebra suffix.\r\n\r\nLatency is 10 ms.";
 const current=base.replace("Alpha","Bravo").replace("10 ms","11 ms");
 const proposed=base.replace("zebra","tiger");
 const result=mergeRevision(base,current,proposed,uri);
 assert.equal(result.status,"merged");if(result.status==="merged")assert.equal(result.result,current.replace("zebra","tiger"));
});
test("three-way overlapping, repeated, protected, injected or topology changes conflict without partial merge",()=>{
 const base="A zebra statement.\n\nA separate result is 10 ms.";
 for(const [current,prop] of [
 [base.replace("zebra","lion"),base.replace("zebra","tiger")],
 [base.replace("separate","different"),base.replace("10 ms","20 ms")],
 [base.replace("separate","different"),base.replace("zebra","\\input{x}")],
 [base+"\n\nA new block.",base.replace("zebra","tiger")]
 ])assert.equal(mergeRevision(base,current,prop,uri).status,"conflict");
 const duplicate="Same text.\n\nSame text.";
 assert.equal(mergeRevision(duplicate,duplicate.replace("Same","Other"),duplicate.replace("Same","Changed"),uri).status,"conflict");
});
test("scientific scan reports warning only, equivalent units do not disagree, comments and mathematics ignored",()=>{
 const text="Latency is 100 ms. Latency = 0.1 s. Latency is 200 ms. Accuracy is 120\\%. p = 1.4. CI [4,2].\n% Accuracy is 999\\%\nThe formula $p=9$ is symbolic.";
 const findings=checkScientificConsistency(text,uri);
 assert.equal(findings.filter(x=>x.code==="same-label-value").length,1);
 for(const code of ["bounded-percent","p-value-range","interval-order"])assert.equal(findings.filter(x=>x.code===code).length,1);
 assert.ok(findings.every(x=>x.severity==="warning"&&text.slice(x.start,x.end).length>0));
});
test("lexical lint catches real syntax/labels but not comments, verbatim, escaped %, or cross-project refs as error",()=>{
 const valid="\\begin{document}\nA \\% value and \\verb|{ bad $|. % } $ \\end{broken}\n\\begin{verbatim}\n{ $ bad\n\\end{verbatim}\n\\label{ok} See \\ref{external}. $$x+y$$\n\\end{document}";
 const good=lintLatex(valid,uri);assert.equal(good.filter(x=>x.severity==="error").length,0);assert.ok(good.some(x=>x.code==="reference-not-local"));
 const bad="\\begin{abstract}\nUnclosed { and $x \\label{r}\\label{r}\n\\end{wrong}";
 const issues=lintLatex(bad,uri);for(const code of ["unclosed-brace","unclosed-math","environment-mismatch","duplicate-label"])assert.ok(issues.some(x=>x.code===code),code);
});
test("explicit rich paragraph insertion/deletion supports exact safe inline facts while legacy AI path remains strict",()=>{
 const t="First prose.\r\n\r\nSecond prose.";const b=parseSource(t,uri)[0],newText="Evidence is 12 ms and $x+y$, see \\cite{key}.";
 const r=validateInsertRichParagraph(t,b,newText);
 assert.equal(r.result,"First prose.\r\n\r\n"+newText+"\r\n\r\nSecond prose.");
 const added=parseSource(r.result,uri)[1];
 assert.equal(validateDeleteRichParagraph(r.result,added).result,t);
 assert.throws(()=>validateInsertParagraph(t,b,newText));assert.throws(()=>validateDeleteParagraph(r.result,added));
 for(const bad of ["New \\label{x}.","New % comment","New \\input{x}.","New \\foo{x}.","New $\\input{x}$."]){
  assert.throws(()=>validateInsertRichParagraph(t,b,bad));
 }
});
test("additional width-bearing table environments and textup cells maintain source wrapper",()=>{
 for(const name of ["xltabular","tabulary"]){
  const t="\\begin{"+name+"}{\\textwidth}{ll}\nA & \\textup{Baseline} \\\\\n\\end{"+name+"}";
  const b=parseSource(t,uri)[0],tab=tableViews(b)[0];assert.equal(b.kind,"table");assert.equal(tab.rows.length,1);
  const cell=tab.rows[0].cells[1];assert.ok(cell.editable);
  const revised=validateTableCellEdit(t,b,tab.id,cell.id,"\\textup{New}");
  assert.equal(revised.result,t.replace("Baseline","New"));
 }
});


test("nested aligned/matrix/cases environments retain exact structure and row/column signature",()=>{
 const tex="\\[\\left(\\begin{matrix}a&b\\\\c&d\\end{matrix}\\right)\\]";
 const block=parseSource(tex,uri)[0];
 const {formulaTargets,validateFormulaEdit}=require("../src/core/formula") as typeof import("../src/core/formula");
 const f=formulaTargets(block)[0];assert.ok(f);
 const revised=f.tex.replace("a&b","x&y");
 assert.equal(validateFormulaEdit(tex,block,f.id,revised).result,tex.replace("a&b","x&y"));
 assert.throws(()=>validateFormulaEdit(tex,block,f.id,f.tex.replace("a&b","a&b&z")));
 assert.throws(()=>validateFormulaEdit(tex,block,f.id,f.tex.replace("matrix","array")));
 assert.throws(()=>validateFormulaEdit(tex,block,f.id,f.tex.replace("\\end{matrix}","\\end{cases}")));
 const aligned="\\[\\begin{aligned}[t]x&=y\\\\z&=w\\end{aligned}\\]";
 const q=parseSource(aligned,uri)[0];assert.equal(formulaTargets(q).length,1);
 assert.throws(()=>validateFormulaEdit(aligned,q,"display",formulaTargets(q)[0].tex.replace("[t]","[b]")));
});
