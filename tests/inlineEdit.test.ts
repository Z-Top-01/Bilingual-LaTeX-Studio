import { test } from "node:test";
import assert from "node:assert/strict";
import { parseSource } from "../src/core/sourcemap";
import { inlineTargets,validateInlineRevision } from "../src/core/inlineEdit";
const parse=(t:string)=>parseSource(t,"file:///inline-test.tex");
test("combined mixed prose, repeated number, formula, citation key, and alias edits are exact",()=>{
 const t="\\newcommand{\\soft}{\\textup{Soft}}\r\n\\newcommand{\\fixed}{\\textup{Fixed}}\r\n\\begin{document}\r\nFirst paragraph.\r\n\r\nA simple \\soft{} policy uses 74.9\\% and 74.9\\% with $x+y$, see \\citep[page]{key}. % keep\r\n\r\nUnrelated paragraph.\r\n\\end{document}";
 const b=parse(t).find(x=>x.editable&&x.source.includes("A simple"))!;
 const targets=inlineTargets(b),num=targets.filter(x=>x.kind==="number");
 assert.equal(num.length,2);
 const f=targets.find(x=>x.kind==="formula")!,r=targets.find(x=>x.kind==="reference")!,term=targets.find(x=>x.kind==="term")!;
 const slot=b.slots.find(s=>s.text.includes("simple"))!;
 const result=validateInlineRevision(t,b,[{slotId:slot.id,expectedOldText:"simple",replacement:"clear"}],[{id:num[1].id,text:"82.1\\%"},{id:f.id,text:"x+z"},{id:r.id,text:"other"},{id:term.id,text:"Fixed"}]);
 assert.equal(result.result,t.replace("simple","clear").replace("\\soft{} policy","\\fixed{} policy").replace("and 74.9\\%","and 82.1\\%").replace("$x+y$","$x+z$").replace("[page]{key}","[page]{other}"));
 assert.equal(result.edits.length,5);
 const next=parse(result.result).find(x=>x.editable&&x.source.includes("A clear"))!;
 assert.deepEqual(next.atoms.map(a=>[a.id,a.kind]),b.atoms.map(a=>[a.id,a.kind]));
});
test("atom edits reject duplicate, injection, malformed key, unknown label definitions and stale source",()=>{
 const t="Some data 12 ms and $x+y$, see \\ref{key}. \\label{protected}";
 const b=parse(t)[0],v=inlineTargets(b),num=v.find(x=>x.kind==="number")!,f=v.find(x=>x.kind==="formula")!,ref=v.find(x=>x.kind==="reference")!;
 for(const text of ["12 ms\\input{bad}","12%%","1\n2","1 & 2","1.0 new command"])assert.throws(()=>validateInlineRevision(t,b,[],[{id:num.id,text}]));
 for(const text of ["x$bad","\\input{x}","\\label{bad}","x%bad"])assert.throws(()=>validateInlineRevision(t,b,[],[{id:f.id,text}]));
 for(const text of ["x,y","x}{z","x% bad","\\foo",""])assert.throws(()=>validateInlineRevision(t,b,[],[{id:ref.id,text}]));
 const label=b.atoms.find(a=>a.text.includes("\\label"))!;
 assert.throws(()=>validateInlineRevision(t,b,[],[{id:label.id,text:"new"}]));
 assert.throws(()=>validateInlineRevision(t,b,[],[{id:num.id,text:"13 ms"},{id:num.id,text:"14 ms"}]));
 assert.throws(()=>validateInlineRevision(t+" more",b,[],[{id:num.id,text:"13 ms"}]));
});
test("standalone formula edit supported, accessibility metadata readonly, symbol same atom",()=>{
 const t="\\[x+y\\]";const b=parse(t)[0],f=inlineTargets(b)[0];
 assert.equal(validateInlineRevision(t,b,[],[{id:f.id,text:"x+z"}]).result,"\\[x+z\\]");
 const protectedFormula="\\[\\BeginAccSupp{method=hex,unicode,ActualText=0078}x\\EndAccSupp{}\\]";
 assert.equal(inlineTargets(parse(protectedFormula)[0]).length,0);
 const prose="A value < threshold.";const p=parse(prose)[0],symbol=inlineTargets(p).find(x=>x.kind==="symbol")!;
 assert.equal(validateInlineRevision(prose,p,[],[{id:symbol.id,text:">"}]).result,"A value > threshold.");
 assert.throws(()=>validateInlineRevision(prose,p,[],[{id:symbol.id,text:"["}]));
});


test("verified local mathematical macro may remain or change inside explicit formula; fake macro rejected",()=>{
 const t="\\newcommand{\\ind}{\\mathbf{1}}\n\\DeclareRobustCommand{\\PredP}{\\BeginAccSupp{method=hex,unicode,ActualText=00500302}\\widehat{P}\\EndAccSupp{}}\n\\begin{document}\nA formula $\\ind+x+\\PredP$ remains.\n\\end{document}";
 const b=parse(t).find(x=>x.editable)!;const f=inlineTargets(b).find(x=>x.kind==="formula")!;
 assert.ok(f);assert.equal(validateInlineRevision(t,b,[],[{id:f.id,text:"\\ind+y+\\PredP"}]).result,t.replace("\\ind+x+\\PredP","\\ind+y+\\PredP"));
 assert.throws(()=>validateInlineRevision(t,b,[],[{id:f.id,text:"\\fake+x"}]));
});


test("friendly numeric percent converts one terminal percent only; original escaped percent stays exact",()=>{
 const t="The result is 74.9\\% for one run.";const b=parse(t)[0],n=inlineTargets(b).find(x=>x.kind==="number")!;
 assert.equal(validateInlineRevision(t,b,[],[{id:n.id,text:"82.1%"}]).result,"The result is 82.1\\% for one run.");
 assert.equal(validateInlineRevision(t,b,[],[{id:n.id,text:"82.1\\%"}]).result,"The result is 82.1\\% for one run.");
 for(const text of ["82%%","1,,2","1,2","1234,567","82% note","82%\\input{x}","82%\\%","82\\%x","82 % comment"])assert.throws(()=>validateInlineRevision(t,b,[],[{id:n.id,text}]));
});


test("legacy roman declaration in existing math is a safe explicit formula kernel",()=>{
 const s="A parameter $M_{\\rm live}(t)$ is here.";const b=parse(s)[0],f=inlineTargets(b).find(x=>x.kind==="formula")!;
 assert.equal(validateInlineRevision(s,b,[],[{id:f.id,text:"M_{\\rm peak}(t)"}]).result,"A parameter $M_{\\rm peak}(t)$ is here.");
});


test("explicit rich full paragraph permits new/delete/move verified formula, number, symbol and citation with one edit",()=>{
 const {validateExplicitRichEdit}=require("../src/core/inlineEdit") as typeof import("../src/core/inlineEdit");
 const t="\\section{Intro}\r\nA measured value is 12 ms and $x+y$, see \\cite{old}.\r\n\r\nOutside stays 10 ms.";
 const b=parse(t).find(x=>x.editable&&x.source.includes("A measured"))!;
 const replacement=b.source.replace("A measured value is 12 ms and $x+y$, see \\cite{old}.","The new $a+b$ and $c=d$ give 20 MiB < 30 MiB, see \\ref{new}.");
 const r=validateExplicitRichEdit(t,b,replacement);
 assert.equal(r.result,t.slice(0,b.start)+replacement+t.slice(b.end));
 assert.deepEqual(r.edits,[{start:b.start,end:b.end,text:replacement}]);
 const next=parse(r.result).find(x=>x.editable&&x.source.includes("The new"))!;
 assert.equal(inlineTargets(next).filter(x=>x.kind==="formula").length,2);
 const empty=next.source.replace("The new $a+b$ and $c=d$ give 20 MiB < 30 MiB, see \\ref{new}.","Plain prose remains.");
 assert.equal(validateExplicitRichEdit(r.result,next,empty).result,r.result.replace(next.source,empty));
});
test("explicit rich whole paragraph rejects injection and existing protected structures/comments/labels",()=>{
 const {validateExplicitRichEdit}=require("../src/core/inlineEdit") as typeof import("../src/core/inlineEdit");
 const t="First plain paragraph.\n\nUnrelated paragraph.",b=parse(t)[0];
 for(const bad of [
  "A \\input{secret}.","A \\label{new}.","A % new comment","A $x\\label{hidden}$.",
  "A \\cite[\\input{secret}]{key}.","A $\\input{secret}$.",
  "A \\begin{equation}x\\end{equation}.","A \\newcommand{\\evil}{x}.",
  "A paragraph.\n\nA second paragraph.","A 1,,2 value.","A \\textbf{unapproved wrapper}.",
  " A leading space.","A trailing space. "
 ])assert.throws(()=>validateExplicitRichEdit(t,b,bad),/Unsafe/,bad);
 for(const old of [
  "An old % comment\nparagraph.","An old \\label{existing} paragraph.",
  "An old $x\\label{existing}$ paragraph.","An old \\cite[\\input{hidden}]{key} paragraph.",
  "An old \\textbf{wrapper} paragraph.","An old \\unknown{x} paragraph."
 ]){const p=parse(old)[0];assert.throws(()=>validateExplicitRichEdit(old,p,"Replacement prose."),/Unsafe/,old);}
 assert.throws(()=>validateExplicitRichEdit(t.replace("First","Changed"),b,"New prose."));
 assert.throws(()=>validateExplicitRichEdit(t,{...b,slots:[]},"New prose."),/Unsafe/);
});

