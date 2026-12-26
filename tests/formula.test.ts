import {test} from "node:test";
import assert from "node:assert/strict";
import {parseSource,hashText} from "../src/core/sourcemap";
import {formulaTargets,validateFormulaEdit} from "../src/core/formula";
import {validateRevision} from "../src/core/safety";
const uri="file:///synthetic.tex";
function at(t:string,tex:string){
 for(const b of parseSource(t,uri)){
   const f=formulaTargets(b).find(x=>x.tex===tex);
   if(f)return {b,f};
 }
 assert.fail("Expected editable formula "+tex);
}
function edit(t:string,old:string,replacement:string){
 const {b,f}=at(t,old);
 return validateFormulaEdit(t,b,f.id,replacement);
}
test("inline dollars expose exact kernel and only selected duplicate atom changes",()=>{
 const t="First $x+1$ and second $x+1$ remain.\\cite{key}\r\n\r\nUnchanged.";
 const b=parseSource(t,uri)[0];
 const fs=formulaTargets(b);assert.equal(fs.length,2);assert.equal(fs[0].tex,"x+1");
 assert.equal(fs[0].display,false);assert.notEqual(fs[0].id,fs[1].id);
 const r=validateFormulaEdit(t,b,fs[1].id,"y+2");
 assert.equal(r.result,"First $x+1$ and second $y+2$ remain.\\cite{key}\r\n\r\nUnchanged.");
 assert.equal(r.edits.length,1);assert.equal(t.slice(r.edits[0].start,r.edits[0].end),"x+1");
});
test("formula nested in text wrapper; wrappers, numeric data, labels and prose remain exact",()=>{
 const t="Text \\textbf{value \\(a+b\\)} is 74.9\\% and \\ref{r}.";
 const r=edit(t,"a+b","\\frac{a}{b}+\\sum_{i=1}^{n}x_i");
 assert.equal(r.result,t.replace("a+b","\\frac{a}{b}+\\sum_{i=1}^{n}x_i"));
});
test("all supported standalone delimiters preserve outer bytes including CRLF and padding",()=>{
 for(const [open,close] of [["$$","$$"],["\\[","\\]"],["\\begin{equation}","\\end{equation}"],["\\begin{equation*}","\\end{equation*}"]]){
  const t="Before.\r\n\r\n"+open+" \r\n  x=y \r\n "+close+"\r\n\r\nAfter.";
  const {b,f}=at(t,"x=y");
  assert.equal(f.id,"display");assert.equal(f.display,true);
  const r=validateFormulaEdit(t,b,f.id,"x=\\frac{y}{z}");
  assert.equal(r.result,t.replace("x=y","x=\\frac{y}{z}"));
 }
});
test("equation trailing label, tag, reference and comment immutably survive explicit formula update",()=>{
 const t="\\begin{equation}\r\n  M(q)=2qhds.\r\n  \\label{eq:workspace} % untouched note\r\n  \\tag{1}\\eqref{eq:previous}\r\n\\end{equation}\r\n";
 const {b,f}=at(t,"M(q)=2qhds.");
 assert.equal(f.tex,"M(q)=2qhds.");
 const r=validateFormulaEdit(t,b,f.id,"M(q)=\\frac{q}{2}");
 assert.equal(r.result,t.replace("M(q)=2qhds.","M(q)=\\frac{q}{2}"));
});
test("align row punctuation and labels/comments remain exact, UI LF normalized to document CRLF",()=>{
 const old="a&=b \\\\[1pt]\r\n  c&=d";
 const t="\\begin{align}\r\n  "+old+"\r\n  \\label{math:a} % keep\r\n\\end{align}\r\n";
 const r=edit(t,old,"a&=\\sqrt{b} \\\\[1pt]\n  c&=d+1");
 assert.equal(r.result,t.replace(old,"a&=\\sqrt{b} \\\\[1pt]\r\n  c&=d+1"));
 for(const bad of ["a=b \\\\[1pt]\n c&=d","a&=b \\\\[2pt]\n c&=d","a&=b \n c&=d","a&=b \\\\[1pt]\n c&=d &e"]){
  assert.throws(()=>edit(t,old,bad),/Unsafe formula edit/);
 }
});
test("unsafe formulas (unknown commands, interspersed labels/refs/comments, malformed) readonly",()=>{
 for(const t of [
  "An $\\unknown{x}$ expression.",
  "An $\\frac{x}$ expression.",
  "An $x^{y$ expression.",
  "An $x+\\ref{eq:z}+z$ expression.",
  "\\begin{align}\na&=b \\label{r} \\\\\nc&=d\\end{align}",
  "\\begin{equation}\nx+y % comment\n+z\n\\end{equation}",
  "\\begin{equation}\\begin{array}{cc}x&y\\end{array}\\end{equation}",
  "\\begin{equation} x+\\write18{bad}\\end{equation}",
  "An $\\left(x$ expression.",
  "An $x^$ expression.",
  "An $x+\\begin{array}{c}a\\end{array}$ expression."
 ])assert.equal(parseSource(t,uri).flatMap(formulaTargets).length,0,t);
});
test("explicit formula edit rejects command execution, source escapes, malformed and dangerous controls",()=>{
 const t="A $x+1$ formula and text.";
 const attacks=["x$ another","\\(x\\)","\\[x\\]","x\\end{equation}","\\begin{document}x","\\input{bad}","\\include{bad}","\\write18{bad}","\\openout1","\\read1","\\special{bad}","\\def\\x{1}","\\newcommand{\\x}{1}","\\csname input\\endcsname","\\catcode37=12","\\char36","\\expandafter\\input","\\href{host}{x}","^^5cinput","x% comment","x#1","x\\label{new}","x\\eqref{new}","\\frac{x}","\\frac{x}{y","{x","x}","\\left(x","x\\right)","x_","x^","x&y","x\\\\y","x\u0000","x\u202e","x\n+y"];
 for(const a of attacks)assert.throws(()=>edit(t,"x+1",a),/Unsafe formula edit/,a);
});
test("stale block/hash or forged formula id/atom offset rejected; ordinary prose cannot rewrite formula",()=>{
 const t="First $x+1$ and other $y$ words.";
 const {b,f}=at(t,"x+1");
 assert.throws(()=>validateFormulaEdit(t.replace("x+1","x+9"),b,f.id,"x+2"),/Stale/);
 assert.throws(()=>validateFormulaEdit(t,{...b,rawHash:hashText("forged")},f.id,"x+2"),/Stale/);
 assert.throws(()=>validateFormulaEdit(t,{...b,atoms:b.atoms.map(a=>a.id===f.id?{...a,start:a.start+1}:a)},f.id,"x+2"),/Forged/);
 assert.throws(()=>validateFormulaEdit(t,b,"display","x+2"),/readonly/);
 assert.throws(()=>validateRevision(t,b,[{slotId:f.id,expectedOldText:"x+1",replacement:"y"}]),/Unsafe revision/);
});
test("unchanged explicit formula returns no edits; standard Greek, operations, brackets accepted",()=>{
 const t="Compare $x+1$.";
 assert.deepEqual(edit(t,"x+1","x+1"),{edits:[],result:t});
 const f="\\left[\\frac{\\alpha_i+\\sqrt{\\beta}}{\\mathrm{M}}\\right)\\leq\\sum_{k=1}^{N}x_k+\\infty";
 const r=edit(t,"x+1",f);
 assert.equal(r.result,t.replace("x+1",f));
});
test("actual synthetic R17 workspace example formula targets are exposed and label preserved",()=>{
 const t="The workspace is $M_1(q)=2qhds$. For $q=16{,}384$, an illustrative value is $64$ MiB. % preserve\r\n\r\n\\begin{equation}\r\n  M_{\\mathrm{all}}(q)=L M_1(q).\r\n  \\label{eq:workspace}\r\n\\end{equation}";
 const fs=parseSource(t,uri).flatMap(formulaTargets);
 assert.equal(fs.length,4);
 const r=edit(t,"M_{\\mathrm{all}}(q)=L M_1(q).","M_{\\mathrm{all}}(q)=2L M_1(q).");
 assert.equal(r.result,t.replace("M_{\\mathrm{all}}(q)=L M_1(q).","M_{\\mathrm{all}}(q)=2L M_1(q)."));
});


test("formulaTargets returns fresh UI clones and rejects malformed display paragraph breaks",()=>{
 const t="Compare $x+y$.";
 const b=parseSource(t,uri)[0],first=formulaTargets(b);
 first[0].tex="mutated UI target";first.pop();
 assert.deepEqual(formulaTargets(b),[{id:b.atoms.find(a=>a.kind==="math")!.id,tex:"x+y",display:false}]);
 const display="\\[x=y\\]";
 assert.throws(()=>edit(display,"x=y","x\n\n+y"),/Unsafe formula edit/);
 assert.equal(edit(t,"x+y","x\\not\\in A+b\\bmod c").result,"Compare $x\\not\\in A+b\\bmod c$.");
});

