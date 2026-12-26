import { test } from "node:test";
import assert from "node:assert/strict";
import { parseSource,modelText } from "../src/core/sourcemap";
import { documentMacros,projectDisplayMacros } from "../src/core/macros";
import { algorithmViews } from "../src/core/algorithm";
import { validateRevision } from "../src/core/safety";
const doc=(preamble:string,body:string)=>preamble+"\r\n\\begin{document}\r\n"+body+"\r\n\\end{document}";
const parse=(s:string)=>parseSource(s,"file:///synthetic-macros.tex");
test("literal static aliases lock original command bytes and display only known projection",()=>{
 const t=doc("\\newcommand{\\soft}{\\textup{Soft}}\r\n\\newcommand{\\ms}{\\,\\mathrm{ms}}\r\n\\DeclareRobustCommand{\\PredP}{\\BeginAccSupp{method=hex,unicode,ActualText=00500302}\\widehat{P}\\EndAccSupp{}}",
 "The \\soft{} strategy uses $x=4\\ms+\\PredP$.");
 const macros=documentMacros(t);assert.deepEqual(Object.keys(macros),["soft","ms","PredP"]);
 const b=parse(t).find(x=>x.editable)!;
 assert.ok(b.atoms.some(a=>a.text==="\\soft{}"&&a.kind==="command"));
 assert.ok(!modelText(b).includes("Soft"));assert.ok(b.atoms.some(a=>a.kind==="math"&&a.text.includes("\\PredP")));
 assert.equal(projectDisplayMacros("\\soft{} policy",macros),"Soft policy");
 assert.equal(projectDisplayMacros("x=4\\ms+\\PredP",macros,true),"x=4\\,\\mathrm{ms}+\\widehat{P}");
 const slot=b.slots.find(a=>a.text.includes("strategy"))!;
 const revised=validateRevision(t,b,[{slotId:slot.id,expectedOldText:slot.text,replacement:slot.text.replace("strategy","method")}]);
 assert.equal(revised.result,t.replace("strategy","method"));
});
test("generic static literal aliases safe; unknown, argument, repeated, recursion, URL, IO ignored",()=>{
 const good=doc("\\newcommand{\\PolicyName}{\\textup{Baseline method}}\n\\newcommand{\\UnitName}{\\mathrm{cycles}}\n\\newcommand{\\PlainName}{Static Name}",
 "\\PolicyName{} and \\UnitName{} provide \\PlainName{}.");
 const m=documentMacros(good);assert.deepEqual(Object.keys(m),["PolicyName","UnitName","PlainName"]);
 assert.equal(projectDisplayMacros("\\PolicyName{} and \\UnitName",m),"Baseline method and cycles");
 assert.equal(projectDisplayMacros("\\UnitName",m,true),"\\mathrm{cycles}");
 assert.ok(parse(good).some(x=>x.editable));
 for(const bad of [
 "\\newcommand{\\foo}[1]{#1}","\\newcommand{\\foo}{\\foo}","\\newcommand{\\foo}{\\textup{\\input{private}}}",
 "\\newcommand{\\foo}{\\url{https://example.invalid}}","\\newcommand{\\foo}{https://example.invalid}",
 "\\newcommand{\\foo}{\\textup{Good}}\n\\renewcommand{\\foo}{Bad}",
 "\\newcommand{\\foo}{Good}\n\\DeclareMathOperator{\\foo}{later}",
 "\\newcommand{\\outer}{\n\\newcommand{\\foo}{Good}\n}",
 "%\\newcommand{\\foo}{Good}","\\begingroup\n\\newcommand{\\foo}{Good}\n\\endgroup"
 ]){
  const t=doc(bad,"Unknown \\foo{} is here.");
  assert.ok(!Object.hasOwn(documentMacros(t),"foo"),bad);
  assert.ok(parse(t).some(x=>!x.editable&&x.reason?.includes("Unsupported command")),bad);
 }
 const late=doc("\\newcommand{\\foo}{Good}","\\renewcommand{\\foo}{Bad}\nUnknown \\foo{}.");
 assert.ok(!Object.hasOwn(documentMacros(late),"foo"));
 assert.equal(projectDisplayMacros("\\foo",{foo:"\\input{bad}" as string}),"\\foo");
 assert.equal(projectDisplayMacros("\\\\foo",m),"\\\\foo");
});
test("static custom math aliases retain exact source; nested layout conditional does not suppress them",()=>{
 const t=doc(String.raw`\def\layoutonly{\ifx\foo\bar A\else B\fi}
\newcommand{\bVec}{x_i}
\newcommand{\bGreek}{\Theta_j}
\newcommand{\bAccent}{\tilde x_i}
\newcommand{\bBold}{\mathbf{X}}
\newcommand{\bBoldGreek}{\bm{\alpha}}
\newcommand{\bAlias}{\bBold}
\renewcommand{\bConstant}{2.5}
\newcommand{\bMatrix}{\begin{bmatrix}1&0\\0&2\end{bmatrix}}`,String.raw`A synthetic expression $\bVec+\bGreek+\bAccent+\bBold+\bBoldGreek+\bConstant$.
\[\bMatrix\]`);
 const m=documentMacros(t);
 assert.deepEqual(Object.keys(m),['bVec','bGreek','bAccent','bBold','bBoldGreek','bAlias','bConstant','bMatrix']);
 assert.equal(projectDisplayMacros(String.raw`\bVec+\bGreek+\bAccent+\bBold+\bBoldGreek+\bConstant`,m,true),String.raw`{x_{i}}+{\Theta_{j}}+{\tilde{x}_{i}}+{\mathbf{X}}+{\boldsymbol{\alpha}}+{2.5}`);
 assert.equal(projectDisplayMacros(String.raw`\bMatrix`,m,true),String.raw`{\begin{bmatrix}1&0\\0&2\end{bmatrix}}`);
 assert.equal(projectDisplayMacros(String.raw`\bAlias`,m,true),String.raw`{{\mathbf{X}}}`);
 const {formulaTargets}=require('../src/core/formula') as typeof import('../src/core/formula');
 const b=parse(t).find(b=>b.editable&&b.atoms.some(a=>a.kind==='math'))!;
 assert.ok(b);assert.equal(t.slice(b.start,b.end),b.source);
 assert.equal(formulaTargets(b)[0]?.tex,String.raw`\bVec+\bGreek+\bAccent+\bBold+\bBoldGreek+\bConstant`);
 for(const bad of [String.raw`\newcommand{\bad}{\input{hidden}}`,String.raw`\newcommand{\bad}{\mathbf{\href{x}{y}}}`,String.raw`\newcommand{\bad}{\bad}`,String.raw`\newcommand{\bad}[1]{\mathbf{#1}}`,String.raw`\newcommand{\bad}{\begin{array}1&2\end{array}}`,String.raw`\newcommand{\bad}{\begin{bmatrix}1&2\\3\end{bmatrix}}`,String.raw`\iftrue\newcommand{\bad}{x_i}\fi`,String.raw`\newcommand{\bad}{https://example.invalid}`]){
  assert.ok(!Object.hasOwn(documentMacros(doc(bad,'Neutral text.')),'bad'),bad);
 }
 assert.equal(projectDisplayMacros(String.raw`\bad`,{bad:String.raw`{\input{hidden}}`},true),String.raw`\bad`);
 const cycle=doc(String.raw`\newcommand{\cycleA}{\cycleB}
\newcommand{\cycleB}{\cycleA}`,'Neutral text.');assert.equal(Object.keys(documentMacros(cycle)).length,0);
});
test("layout macros isolated, textup remains editable, same-line next prose not poisoned",()=>{
 const t=doc("\\newcommand{\\policy}{\\textup{Baseline}}","\\hypersetup{pdftitle={Example}}\r\n\\section{A \\textup{method}}\r\n\\begingroup\\captionsetup{hypcap=false}\r\n\\setlength{\\itemsep}{2pt}\\small\r\nThe \\policy{} works.\r\n\\endgroup\r\n\\footnotesize\\bibliographystyle{plain}");
 const blocks=parse(t);
 assert.ok(blocks.find(b=>b.kind==="heading")?.editable);
 assert.ok(blocks.some(b=>b.editable&&b.source.includes("works.")));
 assert.ok(blocks.filter(b=>b.kind==="structure").every(b=>b.presentation?.hidden&&!b.editable));
 assert.ok(!blocks.some(b=>b.reason?.includes("Unsupported command")));
});
test("nested and standalone algorithm pseudo-code stays readonly, exact figure outer block remains",()=>{
 const algo="\\begin{algorithm}[H]\n\\caption{Synthetic plan}\\label{alg:demo}\n\\begin{algorithmic}[1]\n\\Require input $x$\n\\Ensure output $y$\n\\schedphase{1}{First phase}\n\\If{$x\\NotEqual 0$}\n\\State $y\\gets\\Call{Step}{x}$ \\Comment{note}\n\\Else\n\\State \\Return $x$\n\\EndIf\n\\end{algorithmic}\n\\end{algorithm}";
 const t=doc("\\DeclareRobustCommand{\\NotEqual}{\\mathrel{\\BeginAccSupp{method=hex,unicode,ActualText=2260}\\ne\\EndAccSupp{}}}",
 "\\begin{figure*}\n\\includegraphics{example}\n\\begin{minipage}{.5\\textwidth}\n"+algo+"\n\\end{minipage}\n\\begin{minipage}{.5\\textwidth}\n"+algo+"\n\\end{minipage}\n\\end{figure*}");
 const b=parse(t).find(x=>x.kind==="figure")!,views=algorithmViews(b);
 assert.equal(views.length,2);assert.equal(t.slice(b.start,b.end),b.source);assert.equal(b.editable,false);
 assert.deepEqual(views[0].lines.map(l=>l.kind),["require","ensure","phase","control","state","control","state","control"]);
 assert.ok(views[0].lines.some(l=>l.text.includes("\\operatorname{Step}")));assert.ok(views[0].lines.some(l=>l.text.includes("\\ne")));
 assert.equal(views[0].caption,"Synthetic plan");assert.equal(views[0].label,"alg:demo");
 const standalone=parse(algo)[0];assert.equal(standalone.kind,"algorithm");assert.equal(standalone.editable,false);assert.equal(algorithmViews(standalone).length,1);
});


test("paired accessibility metadata is display-only, including aligned and no alias registry",()=>{
 const {projectAccessibilityMath}=require("../src/core/macros") as typeof import("../src/core/macros");
 const wrap="\\BeginAccSupp{method=hex,unicode,ActualText=0078003D0079}\r\n\\begin{aligned}x&=y\\\\ z&=w\\end{aligned}\r\n\\EndAccSupp{}";
 const t="\\begin{equation}\r\n"+wrap+"\r\n\\label{eq:synthetic}\r\n\\end{equation}";
 const b=parse(t)[0];assert.equal(b.kind,"math");assert.equal(b.source,t);
 const display=projectDisplayMacros(b.source,undefined,true);
 assert.ok(!display.includes("AccSupp"));assert.ok(!display.includes("ActualText"));
 assert.ok(display.includes("\\begin{aligned}x&=y\\\\ z&=w\\end{aligned}"));
 assert.ok(display.includes("\\label{eq:synthetic}"));
 const {formulaTargets}=require("../src/core/formula") as typeof import("../src/core/formula");
 assert.equal(formulaTargets(b).length,0);
 assert.equal(formulaTargets(parse("\\[x=y\\]")[0]).length,1);
 assert.equal(projectAccessibilityMath("\\BeginAccSupp{method=hex,unicode,ActualText=0078}x\\EndAccSupp{}"),"x");
 for(const malformed of [
 "\\BeginAccSupp{method=hex,unicode,ActualText=007x}x\\EndAccSupp{}",
 "\\BeginAccSupp{method=hex,unicode,ActualText=007800}x\\EndAccSupp{}",
 "\\BeginAccSupp{method=hex,unicode,ActualText=0078}x",
 "\\BeginAccSupp{method=hex,unicode,ActualText=0078}x\\EndAccSupp{nonempty}",
 "\\BeginAccSupp{method=hex,unicode,ActualText=0078}{x\\EndAccSupp{}}",
 "\\verb|\\BeginAccSupp{method=hex,unicode,ActualText=0078}x\\EndAccSupp{}|",
 "%\\BeginAccSupp{method=hex,unicode,ActualText=0078}x\\EndAccSupp{}\n",
 "\\\\BeginAccSupp{method=hex,unicode,ActualText=0078}x\\EndAccSupp{}"
 ])assert.equal(projectAccessibilityMath(malformed),malformed);
});

