import {test} from "node:test";
import assert from "node:assert/strict";
import {parseSource,hashText} from "../src/core/sourcemap";
import {validateRevision} from "../src/core/safety";
const uri="file:///fixture.tex";
const fixture=String.raw`\section{Introduction}\label{sec:example}
Our method significantly reduces overhead while retaining accuracy and 74.9\%.
% author note
Another line with $x_i$ and \cite{ref}.

Duplicate paragraph.

Duplicate paragraph.

\begin{figure}
\includegraphics{data.pdf}
\caption{A \textbf{clear caption}.}
\label{fig:data}
\end{figure}`.replaceAll("\n","\r\n");
const find=(t:string,word:string)=>{const b=parseSource(t,uri).find(b=>b.slots.some(s=>s.text.includes(word)))!;assert.ok(b);return b;};
const change=(t:string,oldText:string,replacement:string)=>{const b=find(t,oldText);const s=b.slots.find(s=>s.text.includes(oldText))!;return validateRevision(t,b,[{slotId:s.id,expectedOldText:oldText,replacement}]);};
test("minimal deletion preserves CRLF and all unrelated source",()=>{
 const r=change(fixture,"significantly ","");
 assert.equal(r.result,fixture.replace("significantly ",""));assert.equal(r.edits.length,1);
 assert.equal(fixture.slice(r.edits[0].start,r.edits[0].end),"significantly ");
});
test("heading edits preserve wrappers; figure captions no longer enter prose editing",()=>{
 const r=change(fixture,"Introduction","Background");
 assert.equal(r.result,fixture.replace("Introduction","Background"));
 const figure=parseSource(fixture,uri).find(b=>b.kind==="figure")!;
 assert.ok(figure.source.includes("clear caption"));assert.equal(figure.editable,false);
 assert.throws(()=>validateRevision(fixture,figure,[{slotId:"s1",expectedOldText:"clear caption",replacement:"precise caption"}]),/Unsafe revision/);
});
test("blocks with duplicate substrings reject ambiguous edits; repeated block safely by exact range",()=>{
 const t="repeat repeat prose";
 assert.throws(()=>change(t,"repeat","different"),/ambiguous/);
 const b=parseSource("Same paragraph.\r\n\r\nSame paragraph.",uri)[1];
 const s=b.slots[0];const r=validateRevision("Same paragraph.\r\n\r\nSame paragraph.",b,[{slotId:s.id,expectedOldText:"Same",replacement:"Second"}]);
 assert.equal(r.result,"Same paragraph.\r\n\r\nSecond paragraph.");
});
test("stale and spoofed blocks rejected even with fabricated hash/slot",()=>{
 const b=find(fixture,"Introduction");
 assert.throws(()=>validateRevision(fixture.replace("Introduction","Background"),b,[{slotId:"s1",expectedOldText:"Introduction",replacement:"Changed"}]),/stale/);
 const spoof={...b,slots:[{id:"s1",start:0,end:8,text:"\\section"}]};
 assert.throws(()=>validateRevision(fixture,spoof,[{slotId:"s1",expectedOldText:"\\section",replacement:"Changed"}]),/slot or atom/);
 const forged={...b,source:"Changed",rawHash:hashText("Changed")};
 assert.throws(()=>validateRevision(fixture,forged,[]),/stale/);
});
test("malicious replacement or overlap cannot change protected material",()=>{
 for(const v of ["\\label{evil}","1.2","$a$","{","new\nline","%", "[[LOCK_a1]]","¹","x^5","\\write18","x_y","x#","x&","<","="]){
  assert.throws(()=>change(fixture,"Introduction",v),/Unsafe revision/);
 }
 const b=find(fixture,"significantly");const s=b.slots.find(s=>s.text.includes("significantly"))!;
 assert.throws(()=>validateRevision(fixture,b,[{slotId:s.id,expectedOldText:"significantly",replacement:"clearly"},{slotId:s.id,expectedOldText:"significantly reduces",replacement:"improves"}]),/overlapping/);
});
test("property: 1000 deterministic small revisions retain exact immutable source",()=>{
 for(let i=0;i<1000;i++){
  const t=String.raw`\section{Heading}\label{a}`+"\r\n"+String.raw`Our method significantly improves results by 74.9\% under $G-r$ and \cite{ref}.`+"\r\n% comment "+i+"\r\n\r\nAnother paragraph.\r\n";
  const r=change(t,"significantly ",i%2?"substantially ":"");
  assert.equal(r.result,t.replace("significantly ",i%2?"substantially ":""));
  const b=find(t,"significantly");const s=b.slots.find(s=>s.text.includes("significantly"))!;
  assert.throws(()=>validateRevision(t,b,[{slotId:s.id,expectedOldText:"significantly",replacement:"\\input{payload}"}]));
 }
});



test("generated fixture variants preserve all locks and unchanged source",()=>{
 const nums=["74.9\\%","1,071~ms","Qwen2.5-7B","-1.35","95\\% CI","1e-3","７．９％","1,000 samples"];
 const contexts=[
  ["Our method ","significantly improves results"],
  ["An approach ","\\textbf{significantly improves results}"],
  ["\\section{","significantly improves results}"],
  ["\\subsection{","\\emph{significantly improves results}}"],
 ];
 for(let i=0;i<1000;i++){
  const nl=i%3===0?"\r\n":"\n";
  const [prefix,suffix]=contexts[i%contexts.length];
  const n=nums[(i*7)%nums.length];
  // Put numeric evidence with the tested prose only when not editing a title/caption argument.
  const extra=i%4<2?" with "+n+" and $G-r$ "+(i%2?"\\cite{r}":"\\label{r}")+".":"";
  const t=prefix+suffix+extra+nl+"% unchanged comment "+i+nl+nl+"Repeated prose."+nl+nl+"Repeated prose.";
  const b=find(t,"significantly");
  const slot=b.slots.find(s=>s.text.includes("significantly "))!;
  const replacement=i%7===0?"":"clearly ";
  const r=validateRevision(t,b,[{slotId:slot.id,expectedOldText:"significantly ",replacement}]);
  assert.equal(r.result,t.replace("significantly ",replacement));
  assert.equal(r.edits.length,1);
 }
});


