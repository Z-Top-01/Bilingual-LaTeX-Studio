import { test } from "node:test";
import assert from "node:assert/strict";
import { parseSource,modelText } from "../src/core/sourcemap";
import { documentMacros,projectDisplayMacros,oneArgMathTemplate } from "../src/core/macros";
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
 "\\newcommand{\\foo}{\\foo}","\\newcommand{\\foo}{\\textup{\\input{private}}}",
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


test("declared unary math aliases are display-only, support nested arguments and bounded aliases",()=>{
 const source=doc([
  "\\newcommand{\\ve}[1]{\\bm{#1}}",
  "\\newcommand{\\wv}[1]{\\widehat{\\ve{#1}}}",
  "\\DeclareRobustCommand{\\fmt}[1]{\\mathbf{\\tilde{#1}}}",
  "\\DeclareMathOperator{\\diag}{diag}",
  "\\newcommand{\\rankop}{\\operatorname{rank}}"
 ].join("\n"),"A formula $\\wv{A_{i}}+\\ve x+\\diag(A)$ stays locked.");
 const m=documentMacros(source);
 assert.equal(m["ve#1"],"{\\boldsymbol{#1}}");assert.ok(!Object.hasOwn(m,"ve"));
 assert.equal(m["wv#1"],"{\\widehat{{\\boldsymbol{#1}}}}");
 assert.equal(m["fmt#1"],"{\\mathbf{\\tilde{#1}}}");
 assert.equal(m["diag#0"],"{\\operatorname{diag}}");assert.equal(m["rankop#0"],"{\\operatorname{rank}}");
 assert.equal(projectDisplayMacros("\\ve{A_{i}}+\\ve x+\\ve\\alpha",m,true),"{\\boldsymbol{A_{i}}}+{\\boldsymbol{x}}+{\\boldsymbol{\\alpha}}");
 assert.equal(projectDisplayMacros("\\wv{\\ve{x}}",m,true),"{\\widehat{{\\boldsymbol{{\\boldsymbol{x}}}}}}");
 assert.equal(projectDisplayMacros("\\ve{\\frac{x}{y}}",m,true),"{\\boldsymbol{\\frac{x}{y}}}");
 assert.equal(projectDisplayMacros("\\diag(A)+\\rankop{}",m,true),"{\\operatorname{diag}}(A)+{\\operatorname{rank}}");
 assert.equal(projectDisplayMacros("\\ve{x}",m,false),"\\ve{x}");
 assert.equal(projectDisplayMacros("\\ve",m,true),"\\ve");
 assert.equal(projectDisplayMacros("\\ve\\frac{x}{y}",m,true),"\\ve\\frac{x}{y}");
 assert.equal(projectDisplayMacros("\\unknown{x}",m,true),"\\unknown{x}");
 const block=parse(source).find(b=>b.editable)!;
 const old=parse(source.replace("\\newcommand{\\ve}[1]{\\bm{#1}}","% disabled alias")).find(b=>b.editable)!;
 assert.equal(modelText(block),modelText(old));
 assert.deepEqual(block.atoms.map(a=>[a.id,a.kind,a.text]),old.atoms.map(a=>[a.id,a.kind,a.text]));
 assert.ok(block.atoms.some(a=>a.kind==="math"&&a.text.includes("\\wv")));
});
test("unary display aliases reject active bodies, unsupported arity, cycles and redefinitions",()=>{
 for(const preamble of [
  "\\newcommand{\\ve}[1]{\\input{#1}}",
  "\\newcommand{\\ve}[1]{\\boldsymbol{#1}#1}",
  "\\newcommand{\\ve}[1]{\\boldsymbol{#2}}",
  "\\newcommand{\\ve}[2]{\\boldsymbol{#1}}",
  "\\newcommand{\\ve}[1][x]{\\boldsymbol{#1}}",
  "\\newcommand{\\ve}[1]{\\ve{#1}}",
  "\\newcommand{\\ve}[1]{\\wv{#1}}\n\\newcommand{\\wv}[1]{\\ve{#1}}",
  "\\newcommand{\\ve}[1]{\\bm{#1}}\n\\renewcommand{\\bm}[1]{#1}",
  "\\newcommand{\\ve}[1]{\\boldsymbol{#1}}\n\\RenewCommandCopy{\\ve}{\\relax}",
  "\\newcommand{\\ve}[1]{\\boldsymbol{#1}}\n\\expandafter\\def\\csname ve\\endcsname#1{}",
  "\\newcommand{\\ve}[1]{\\boldsymbol{#1}}\n\\renewcommand{\\ve}[1]{#1}",
  "\\newcommand{\\ve}[1]{\\BeginAccSupp{method=hex,unicode,ActualText=0041}\\mathbf{#1}\\EndAccSupp{}}",
  "% \\newcommand{\\ve}[1]{\\boldsymbol{#1}}"
 ]){
  const m=documentMacros(doc(preamble,"$\\ve{x}$"));
  assert.ok(!Object.hasOwn(m,"ve#1"),preamble);
  assert.equal(projectDisplayMacros("\\ve{x}",m,true),"\\ve{x}");
 }
 assert.equal(projectDisplayMacros("\\ve{x}",{"ve#1":"{\\input{#1}}"},true),"\\ve{x}");
 assert.equal(projectDisplayMacros("\\diag",{"diag#0":"{\\operatorname{\\input{x}}}"},true),"\\diag");
 assert.equal(projectDisplayMacros("\\diag",documentMacros(doc("","$\\diag$")),true),"\\diag");
});


test("literal unary declaration variants normalize only safe undelimited math definitions",()=>{
 for(const pre of [
  "\\renewcommand{\\ve}[1]{\\boldsymbol{#1}}",
  "\\newcommand\\ve[1]{\\boldsymbol{#1}}",
  "\\def\\ve#1{\\boldsymbol{#1}}",
  "\\newcommand{\\ve}[1]{\\ensuremath{\\boldsymbol{#1}}}",
  "\\def\\ve #1{\\ensuremath{\\bm{#1}}}"
 ]){
  const m=documentMacros(doc(pre,"$\\ve{x}$"));
  assert.equal(m["ve#1"],"{\\boldsymbol{#1}}",pre);
  assert.equal(projectDisplayMacros("\\ve{x}",m,true),"{\\boldsymbol{x}}",pre);
 }
 for(const pre of [
  "\\def\\ve#1,{\\boldsymbol{#1}}",
  "\\def\\ve#1 {\\boldsymbol{#1}}",
  "\\def\\ve#1#2{\\boldsymbol{#1}}",
  "\\gdef\\ve#1{\\boldsymbol{#1}}",
  "\\edef\\ve#1{\\boldsymbol{#1}}",
  "\\xdef\\ve#1{\\boldsymbol{#1}}",
  "\\newcommand\\ve[1][x]{\\boldsymbol{#1}}",
  "\\newcommand\\ve[2]{\\boldsymbol{#1}}",
  "\\def\\ve#1{\\boldsymbol{#1}}\n\\renewcommand{\\ve}[1]{\\bm{#1}}",
  "\\newcommand{\\ve}[1]{\\ensuremath{\\boldsymbol{#1}}}\n\\renewcommand{\\ensuremath}[1]{#1}",
  "\\newcommand{\\ve}[1]{\\ensuremath{\\boldsymbol{#1}}\\input{bad}}"
 ]){
  const m=documentMacros(doc(pre,"$\\ve{x}$"));
  assert.ok(!Object.hasOwn(m,"ve#1"),pre);
 }
});


test("mixed-arity graph adds only math-only zero aliases and retains legacy bare values",()=>{
 const pre=[
  "\\newcommand{\\fmt}[1]{\\boldsymbol{#1}}",
  "\\newcommand{\\accentalias}{\\dot{\\fmt{x}}}",
  "\\newcommand{\\doublealias}{\\vec{\\accentalias}}",
  "\\newcommand{\\mix}[1]{\\widehat{\\doublealias+\\fmt{#1}}}",
  "\\newcommand{\\legacy}{\\mathbf{A}}",
  "\\newcommand{\\LabelName}{\\textup{Static label}}"
 ].join("\n");
 const source=doc(pre,"A formula $\\accentalias+\\doublealias+\\mix{y}+\\legacy$ stays locked.");
 const m=documentMacros(source);
 assert.equal(m["fmt#1"],"{\\boldsymbol{#1}}");
 assert.equal(m["accentalias#0"],"{\\dot{{\\boldsymbol{x}}}}");
 assert.equal(m["doublealias#0"],"{\\vec{{\\dot{{\\boldsymbol{x}}}}}}");
 assert.ok(m["mix#1"]?.includes("{#1}"));
 assert.equal(m.legacy,"{\\mathbf{A}}");assert.equal(m.LabelName,"Static label");
 assert.ok(!Object.hasOwn(m,"accentalias")&&!Object.hasOwn(m,"doublealias")&&!Object.hasOwn(m,"legacy#0"));
 assert.equal(projectDisplayMacros("\\accentalias+\\doublealias",m,true),m["accentalias#0"]+"+"+m["doublealias#0"]);
 assert.equal(projectDisplayMacros("\\accentalias",m,false),"\\accentalias");
 const b=parse(source).find(b=>b.editable)!;
 const old=parse(source.replace("\\newcommand{\\fmt}[1]{\\boldsymbol{#1}}","% disabled alias")).find(b=>b.editable)!;
 assert.equal(modelText(b),modelText(old));
 assert.deepEqual(b.atoms.map(a=>[a.id,a.kind,a.text]),old.atoms.map(a=>[a.id,a.kind,a.text]));
 assert.ok(!parse(doc(pre,"A \\accentalias{} outside math.")).some(b=>b.editable));
});

test("literal newif flag declaration does not evaluate conditions or unlock earlier bare prose aliases",()=>{
 const pre=[
  "\\newif\\ifshowfigure",
  "\\showfigurefalse",
  "\\newcommand{\\placeholder}{\\ifshowfigure x\\else y\\fi}",
  "\\newcommand{\\fmt}[1]{\\boldsymbol{#1}}",
  "\\newcommand{\\accentalias}{\\dot{\\fmt{x}}}",
  "\\newcommand{\\legacy}{\\mathbf{A}}",
  "\\DeclareMathOperator{\\rankop}{rank}"
 ].join("\n");
 const m=documentMacros(doc(pre,"$\\accentalias+\\legacy+\\rankop(A)$"));
 assert.deepEqual(Object.keys(m).sort(),["accentalias#0","fmt#1","legacy#0","rankop#0"].sort());
 assert.equal(m["legacy#0"],"{\\mathbf{A}}");
 assert.equal(projectDisplayMacros("\\legacy",m,false),"\\legacy");
 assert.ok(!parse(doc(pre,"A \\legacy{} prose alias.")).some(b=>b.editable));
 for(const bad of [
  "\\ifshowfigure\n\\newcommand{\\other}{x}\n\\fi",
  "\\iftrue\n\\newcommand{\\other}{x}\n\\fi",
  "\\begingroup\n\\newcommand{\\other}{x}\n\\endgroup",
  "\\renewcommand{\\showfigurefalse}{\\relax}",
  "\\newcommand{\\ifshowfigure}{\\relax}",
  "\\newif\\ifshowfigure",
  "\\newif\\iftrue",
  "\\newcommand{\\wrapper}{\\newif\\ifnested}",
  "\\renewcommand{\\newif}[1]{#1}",
  "\\expandafter\\def\\csname fmt\\endcsname#1{#1}"
 ]){
  const macros=documentMacros(doc(pre+"\n"+bad,"$\\fmt{x}$"));
  assert.ok(!Object.hasOwn(macros,"fmt#1")&&!Object.hasOwn(macros,"accentalias#0"),bad);
 }
});

test("new mixed zero and unary graph does not follow unverified transitive aliases",()=>{
 const fmt="\\newcommand{\\fmt}[1]{\\boldsymbol{#1}}";
 const zero="\\newcommand{\\accentalias}{\\dot{\\fmt{x}}}";
 for(const pre of [
  zero,
  fmt+"\n"+zero+"\n\\renewcommand{\\fmt}[1]{#1}",
  fmt+"\n"+zero+"\n\\RenewCommandCopy{\\fmt}{\\relax}",
  fmt+"\n"+zero+"\n\\renewcommand{\\dot}[1]{#1}",
  fmt+"\n"+zero+"\n\\newcommand{\\accentalias}{x}",
  "\\newcommand{\\fmt}[1]{\\widehat{\\accentalias+#1}}\n"+zero,
  "\\newcommand{\\fmt}[1]{\\boldsymbol{#1}}\\n\\newcommand{\\accentalias}{\\fmt{\\input{private}}}".replace("\\n","\n"),
  fmt+"\n\\newcommand{\\accentalias}{\\fmt}",
  fmt+"\n\\newcommand{\\accentalias}{\\fmt{x}}\\n\\newcommand{\\accentalias}{\\fmt{y}}".replace("\\n","\n"),
  "\\newcommand{\\legacy}{\\boldsymbol{x}}\n\\RenewCommandCopy{\\legacy}{\\relax}\n"+fmt+"\n\\newcommand{\\accentalias}{\\fmt{\\legacy}}",
  "\\newcommand{\\legacy}{\\boldsymbol{x}}\n\\renewcommand{\\boldsymbol}[1]{#1}\n"+fmt+"\n\\newcommand{\\accentalias}{\\fmt{\\legacy}}"
 ]){
  const m=documentMacros(doc(pre,"$\\accentalias$"));
  assert.ok(!Object.hasOwn(m,"accentalias#0"),pre);
 }
 for(const forged of ["{\\input{x}}","{\\boldsymbol{#1}}","{\\unknown{x}}","{\\operatorname{\\input{x}}}"]){
  assert.equal(projectDisplayMacros("\\accentalias",{"accentalias#0":forged},true),"\\accentalias");
 }
});


test("advanced static display signatures preserve finite mathematical branches and old source identity",()=>{
 const pre=String.raw`\newcommand{\ve}[1]{\boldsymbol{#1}}
\newcommand{\normx}[2][2]{\left\lVert #2\right\rVert_{#1}}
\newcommand{\nested}[1]{\normx[\infty]{\ve{#1}}}
\newcommand{\triple}[3]{\frac{#1+#2}{#3}}
\newcommand{\unitx}[2]{#1\,\mathrm{#2}}
\newcommand{\eqtagx}[1]{\tag{#1}}
\newcommand{\highlight}[1]{\colorbox{yellow!25}{$\displaystyle #1$}}
\NewDocumentCommand{\seq}{s O{n} m}{\IfBooleanTF{#1}{\left(#3_{#2}\right)_{#2\geq 1}}{(#3_{#2})_{#2\geq 1}}}
\NewDocumentCommand{\given}{m m}{#1\,\mid\,#2}
\NewDocumentCommand{\optional}{m o}{#1\IfValueT{#2}{+#2}}
\NewDocumentCommand{\paren}{d() m}{#2\IfValueT{#1}{+#1}}
\NewDocumentCommand{\defaultparen}{D(){x} m}{#1+#2}
\DeclarePairedDelimiter{\absx}{\lvert}{\rvert}
\def\rawvec#1{\boldsymbol{#1}}
\let\aliasvec\rawvec
\def\delimited#1/#2;{\frac{#1}{#2}}`;
 const m=documentMacros(doc(pre,"$x$"));
 const pairs=[
  [String.raw`\normx{x}`,/\\rVert_\{\{2\}\}/],
  [String.raw`\nested{x}`,/\\boldsymbol.*\\infty/],
  [String.raw`\triple{a}{b}{c}`,/\\frac/],
  [String.raw`\seq{x}`,/\(\{x\}_\{\{n\}\}\)/],
  [String.raw`\seq*[i]{x}`,/\\left.*\{i\}/],
  [String.raw`\given{a}{b}`,/\\mid/],
  [String.raw`\optional{x}`,/\{x\}/],
  [String.raw`\optional{x}[y]`,/\+\{y\}/],
  [String.raw`\paren(y){x}`,/\+\{y\}/],
  [String.raw`\defaultparen{y}`,/\{x\}\+\{y\}/],
  [String.raw`\absx[\big]{x}`,/\\bigl\\lvert/],
  [String.raw`\absx*{x}`,/\\left\\lvert/],
  [String.raw`\aliasvec{x}`,/\\boldsymbol/],
  [String.raw`\delimited a/b;`,/\\frac/],
  [String.raw`\unitx{3}{ms}`,/\\mathrm/],
  [String.raw`\eqtagx{A1}`,/\\tag\{A1\}/],
  [String.raw`\highlight{x+1}`,/\\displaystyle/]
 ] as const;
 for(const [raw,expect] of pairs){const rendered=projectDisplayMacros(raw,m,true);assert.notEqual(rendered,raw,raw);assert.match(rendered,expect,raw);}
 for(const raw of [String.raw`\absx[\input]{x}`,String.raw`\normx{\write{x}}`,String.raw`\eqtagx{\input{x}}`,String.raw`\seq*[i]`])assert.equal(projectDisplayMacros(raw,m,true),raw);
 assert.equal(projectDisplayMacros(String.raw`\normx{x}`,m,false),String.raw`\normx{x}`);
 assert.ok(!oneArgMathTemplate(m,"normx"));
});

test("advanced templates remain conservative on generated names, expansion-time definitions, forward aliases and forged unsafe rules",()=>{
 for(const pre of [
  String.raw`\newcommand{\danger}[2]{\input{#1}#2}`,
  String.raw`\newcommand{\danger}[2]{\frac{#1}{#2}}\renewcommand{\frac}[2]{#1}`,
  String.raw`\edef\danger#1/#2;{\frac{#1}{#2}}`,
  String.raw`\newcommand{\danger}[2]{\danger{#1}{#2}}`,
  String.raw`\newcommand{\danger}[2]{\frac{#1}{#2}}
\renewcommand{\danger}[2]{#1+#2}`,
  String.raw`\let\danger\future
\newcommand{\future}[1]{\boldsymbol{#1}}`
 ]){
  const m=documentMacros(doc(pre,"$x$"));assert.ok(!Object.keys(m).some(k=>k.startsWith("danger#")),pre);
 }
 const forged={"danger#spec":JSON.stringify({args:[{k:"m"}],body:String.raw`\input{#1}`})};
 assert.equal(projectDisplayMacros(String.raw`\danger{x}`,forged,true),String.raw`\danger{x}`);
});

test("comment-offset alignment preserves advanced declarations and exact math-only identity",()=>{
 const pre=String.raw`\documentclass{article}
% A sufficiently long comment before declarations, intentionally shifted in legacy scanner.
\newcommand{\RR}{\mathbb{R}}
\DeclareMathOperator*{\argmin}{arg\,min}
% additional line before highlight
\newcommand{\highlight}[1]{\colorbox{yellow!25}{$\displaystyle #1$}}
\newcommand{\opaque}[1]{#1}
\NewDocumentCommand{\given}{m m}{#1\,\mid\,#2}`;
 const m=documentMacros(doc(pre,"$x$"));
 assert.ok(Object.hasOwn(m,"highlight#spec"));assert.ok(Object.hasOwn(m,"given#spec"));assert.ok(Object.hasOwn(m,"opaque#spec"));
 const raw=String.raw`\highlight{\argmin_{x\in\RR^n} f(x)}`;
 const shown=projectDisplayMacros(raw,m,true);
 assert.match(shown,/\\displaystyle.*\\operatorname\*.*\\mathbb/);
 assert.doesNotMatch(shown,/\\highlight|\\argmin|\\RR\b/);
 assert.equal(projectDisplayMacros(String.raw`\opaque{x_i+\alpha}`,m,true),"{{x_i+\\alpha}}");
 assert.equal(projectDisplayMacros(String.raw`\opaque{plain text}`,m,false),String.raw`\opaque{plain text}`);
 assert.equal(projectDisplayMacros(String.raw`\opaque{\input{bad}}`,m,true),String.raw`\opaque{\input{bad}}`);
 assert.equal(projectDisplayMacros(String.raw`X\in A\given E)`,m,true),String.raw`X\in A\given E)`);
 assert.ok(!oneArgMathTemplate(m,"opaque"));
});
