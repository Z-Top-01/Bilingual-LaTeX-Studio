import {test} from "node:test";
import assert from "node:assert/strict";
import {parseSource,modelText} from "../src/core/sourcemap";
import {validateRevision} from "../src/core/safety";
import {figureView} from "../src/core/figures";
const uri="file:///synthetic-academic-template.tex";
const parse=(text:string)=>parseSource(text,uri);
test("publisher running headers and corresponding author metadata stay protected; indentation permits prose",()=>{
 const t="\\begin{document}\r\n\\authormark{Synthetic Author}\r\n\\titlemark{Short title}\r\n\\corres{Correspondence to Example \\email{mail@example.invalid}}\r\n\\indent This is an independently editable paragraph.\r\n\\end{document}";
 const blocks=parse(t);
 for(const cmd of ["authormark","titlemark"]){const b=blocks.find(b=>b.source.startsWith("\\"+cmd))!;assert.equal(b.kind,"structure");assert.equal(b.presentation?.hidden,true);assert.equal(b.editable,false);}
 const correspondence=blocks.find(b=>b.source.startsWith("\\corres"))!;assert.equal(correspondence.kind,"affiliation");assert.equal(correspondence.editable,false);
 const p=blocks.find(b=>b.editable&&b.source.includes("independently"))!;assert.ok(p.atoms.some(a=>a.text==="\\indent"&&a.kind==="structure"));
 assert.ok(!modelText(p).includes("\\indent"));
 const slot=p.slots.find(s=>s.text.includes("independently"))!;
 assert.equal(validateRevision(t,p,[{slotId:slot.id,expectedOldText:"independently",replacement:"locally"}]).result,t.replace("independently","locally"));
});
test("percent-suppressed local layout group exposes separate contributions without losing any protected bytes",()=>{
 const t="Introductory text ends here.\\par\r\n{%\r\n\\parindent=0pt\r\n\\parskip=0pt\r\n\\emergencystretch=0.8em\r\n\\noindent\\hangindent=1.5em\\hangafter=1 First synthetic contribution with \\cite{demo}.\\par\r\n\\noindent\\hangindent=1.5em\\hangafter=1 Second synthetic contribution.\\par\r\n}\r\n\r\nFollowing paragraph.";
 const blocks=parse(t),first=blocks.find(b=>b.editable&&b.source.includes("First synthetic"))!,second=blocks.find(b=>b.editable&&b.source.includes("Second synthetic"))!;
 assert.ok(first&&second);assert.notEqual(first.id,second.id);
 for(const b of blocks)assert.equal(t.slice(b.start,b.end),b.source);
 assert.ok(blocks.some(b=>b.kind==="structure"&&b.presentation?.hidden&&b.source.includes("\\parindent")));
 assert.ok(blocks.some(b=>b.kind==="comment"&&b.source.includes("%")));
 const slot=first.slots.find(s=>s.text.includes("synthetic"))!;
 const revised=validateRevision(t,first,[{slotId:slot.id,expectedOldText:"synthetic",replacement:"illustrative"}]);
 assert.equal(revised.result,t.replace("First synthetic","First illustrative"));
});
test("local setlength float scopes and bare grouped figure/figure* have exact image source",()=>{
 const f="\\begin{figure}[t]\\centering\\includegraphics{synthetic-a.png}\\caption{Synthetic caption}\\label{fig:a}\\end{figure}";
 const g="\\begin{figure*}[t]\\includegraphics{synthetic-b.png}\\caption{Second}\\end{figure*}";
 const t="{\\setlength{\\textfloatsep}{0.5\\baselineskip}"+f+"}\n\n{"+g+"}\n\nFollowing prose.";
 const blocks=parse(t),figures=blocks.filter(x=>x.kind==="figure");
 assert.equal(figures.length,2);assert.deepEqual(figures.map(b=>b.source),[f,g]);assert.ok(figures.every(b=>!b.editable));
 assert.deepEqual(figures.flatMap(b=>figureView(b).graphics.map(g=>g.filename)),["synthetic-a.png","synthetic-b.png"]);
 for(const b of blocks)assert.equal(t.slice(b.start,b.end),b.source);
});
test("empty and literal qedsymbol proof scopes allow prose and independent formula; unknown qedsymbol is not dropped",()=>{
 const common="\\begin{proof}\n\\indent Synthetic proof starts.\n\\begin{equation}x=y\\label{eq:fake}\\end{equation}\nProof concludes.\n\\end{proof}";
 for(const value of ["","$\\square$","\\(\\blacksquare\\)","\\ensuremath{\\square}"]){
  const t="{\\renewcommand{\\qedsymbol}{"+value+"}"+common+"}",blocks=parse(t);
  assert.ok(blocks.some(b=>b.editable&&b.source.includes("Synthetic proof starts.")),value);
  assert.equal(blocks.filter(b=>b.kind==="math").length,1);
  assert.ok(blocks.some(b=>b.kind==="structure"&&b.source.includes("\\renewcommand")));
 }
 const bare="{\\begin{proof}\\renewcommand{\\qedsymbol}{$\\square$}\nProof body.\n\\end{proof}}";
 assert.ok(parse(bare).some(b=>b.editable&&b.source.includes("Proof body.")));
 const hostile="{\\renewcommand{\\qedsymbol}{\\input{private}}"+common+"}";
 assert.ok(parse(hostile).every(b=>!b.editable));
});
test("only standalone verified groups transparent; unknown macro arguments and malformed scope stay protected",()=>{
 const f="\\begin{figure}\\includegraphics{synthetic.png}\\end{figure}";
 for(const t of ["\\unknown{"+f+"}","\\unknown\n\n{"+f+"}","{\\setlength{\\unknown}{\\input{private}}"+f+"}","{"+f+" Extra text.}"]){
  assert.equal(parse(t).filter(b=>b.kind==="figure").length,0,t);
 }
});
test("literal unique top-level custom theorem declaration recognized, dynamic or repeated declaration fails closed",()=>{
 const body="\\begin{document}\n\\begin{claim}[Synthetic note]\nA synthetic assertion.\n\\end{claim}\n\\end{document}";
 const base="\\newtheorem{claim}{Claim}\n"+body;
 assert.ok(parse(base).some(b=>b.editable&&b.source.includes("A synthetic assertion")));
 for(const pre of ["\\newtheorem{claim}{Claim}\n\\renewenvironment{claim}{}{}\n","\\newtheorem{claim}{Claim}\n\\newtheorem{claim}{Other}\n","\\iffalse\n\\newtheorem{claim}{Claim}\n\\fi\n","\\newcommand{\\wrapper}{\\newtheorem{claim}{Claim}}\n"]){
  assert.ok(!parse(pre+body).some(b=>b.editable&&b.source.includes("A synthetic assertion")),pre);
 }
});
