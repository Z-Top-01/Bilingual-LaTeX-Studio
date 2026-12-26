import {test} from "node:test";
import assert from "node:assert/strict";
import {parseSource,modelText,hashText} from "../src/core/sourcemap";

const uri="file:///fixture.tex";
const doc=String.raw`\documentclass{article}
\title[Short]{Safe \textbf{Title}}
\begin{document}
\section{Introduction}\label{sec:intro}
Our method significantly improves P95 TTFT from 1,071~ms to 316~ms and 74.9\%. % keep this comment
See $\alpha_1 + \beta$ and \cite[cf.]{a}.
 
\begin{figure}
\includegraphics[width=.5\linewidth]{plot.pdf}
\caption{A \textbf{clear \emph{plot}} with $x_1$ and \cite{foo}.}
\label{fig:test}
\end{figure}
\begin{equation}
f(x)=x^2
\end{equation}
\begin{itemize}
\item [Custom] First item.
\item Next item.
\end{itemize}
\end{document}`.replaceAll("\n","\r\n");

function assertLossless(text:string){
 const blocks=parseSource(text,uri);
 for(let i=0;i<blocks.length;i++){
   const b=blocks[i];
   assert.equal(b.source,text.slice(b.start,b.end));
   assert.equal(b.rawHash,hashText(b.source));
   if(i)assert.ok(blocks[i-1].end<=b.start);
   const all=[...b.slots,...b.atoms].sort((a,c)=>a.start-c.start);
   if(!all.length){assert.equal(b.source.length,0);continue;}
   assert.equal(all[0].start,b.start);
   assert.equal(all.at(-1)!.end,b.end);
   for(let j=0;j<all.length;j++){
     assert.equal(all[j].text,text.slice(all[j].start,all[j].end));
     if(j)assert.equal(all[j-1].end,all[j].start);
   }
   assert.equal(all.map(x=>x.text).join(""),b.source);
 }
 return blocks;
}
test("CRLF source spans and protected chemistry/mathematics/numeric atoms are lossless",()=>{
 const blocks=assertLossless(doc);
 const heading=blocks.find(b=>b.kind==="heading")!;
 assert.equal(heading.slots[0].text,"Introduction");
 assert.equal(doc.slice(heading.end,heading.end+6),"\\label");
 const p=blocks.find(b=>b.slots.some(s=>s.text.includes("significantly")))!;
 assert.ok(p.atoms.some(a=>a.kind==="number"&&a.text.includes("P95")));
 assert.ok(p.atoms.some(a=>a.kind==="number"&&a.text.includes("1,071")));
 assert.ok(p.atoms.some(a=>a.kind==="comment"&&a.text.includes("keep this comment")));
 assert.ok(p.atoms.some(a=>a.kind==="math"));
 assert.equal(p.source,doc.slice(p.start,p.end));
 assert.ok(modelText(p).includes("[[LOCK_a"));
 assert.ok(!modelText(p).includes("keep this comment"));
});
test("whole figure including caption is readonly; title still supports nested wrappers",()=>{
 const b=assertLossless(doc);
 const title=b.find(x=>x.kind==="title")!;
 assert.deepEqual(title.slots.map(s=>s.text),["Safe","Title"]);
 const figure=b.find(x=>x.kind==="figure")!;
 assert.ok(figure);assert.equal(figure.editable,false);
 assert.ok(figure.source.includes("\\caption{A \\textbf{clear \\emph{plot}}"));
 assert.equal(figure.atoms.length,1);assert.equal(figure.slots.length,0);
 assert.ok(!b.some(x=>x.editable&&x.source.includes("includegraphics")));
 assert.ok(!b.some(x=>x.editable&&x.source.includes("f(x)=x^2")));
 assert.equal(b.filter(x=>x.kind==="list").length,2);
});
test("unsupported macro must make containing block read-only, and complex envs are opaque",()=>{
 const t=String.raw`First \unknownmacro{danger}.
 
Known paragraph.
\begin{minted}{python}
\caption{Do not translate code.}
\end{minted}
\begin{tikzpicture}
\caption{Do not edit TikZ.}
\end{tikzpicture}
`;
 const b=assertLossless(t);
 assert.equal(b[0].editable,false);
 assert.ok(b.some(x=>x.editable&&x.source.includes("Known paragraph")));
 assert.ok(!b.find(x=>x.kind==="caption"));
});
test("duplicate paragraphs obtain distinct deterministic snapshot IDs, not stable identity",()=>{
 const b=parseSource("Identical.\r\n\r\nIdentical.",uri);
 assert.equal(b.length,2);
 assert.notEqual(b[0].id,b[1].id);
 assert.equal(b[0].rawHash,b[1].rawHash);
 assert.deepEqual(b,parseSource("Identical.\r\n\r\nIdentical.",uri));
});
test("malformed/dynamic syntax fails closed",()=>{
 for(const t of [
 String.raw`Broken $x+y`,
 String.raw`Broken \textbf{Prose`,
 String.raw`\begin{figure}Caption\end{table}`,
 String.raw`\catcode37=12 Here is unsafe text.`,
 String.raw`\renewcommand{\section}{broken} A heading.`,
 String.raw`Text_unsafe`
 ])assert.ok(parseSource(t,uri).every(b=>!b.editable),t);
});



test("raw percent starts a comment, Unicode digits and signed values are locked",()=>{
 const t="Measured 74.9% this is a raw comment\r\nNext token a+12 ms and \u{1D7D9} units; ７．９％.";
 const b=assertLossless(t).find(x=>x.editable)!;
 assert.ok(b.atoms.some(a=>a.kind==="comment"&&a.text.includes("raw comment")));
 assert.ok(!b.slots.some(s=>s.text.includes("raw comment")));
 assert.ok(b.atoms.some(a=>a.kind==="number"&&a.text.includes("+12 ms")));
 assert.ok(b.atoms.some(a=>a.kind==="number"&&a.text.includes("\u{1D7D9}")));
 assert.ok(b.atoms.some(a=>a.kind==="number"&&a.text.includes("７．９％")));
});
test("do not interpret heading/caption as editable argument to unrecognized macros",()=>{
 const t="\\unknown\\section{Do not edit}\n\\begin{figure}\n\\unknown\\caption{Do not edit}\n\\end{figure}";
 assert.ok(assertLossless(t).every(b=>!b.editable));
});

