import { test } from "node:test";
import assert from "node:assert/strict";
import { parseSource,modelText } from "../src/core/sourcemap";
import { validateRevision } from "../src/core/safety";
const parse=(s:string)=>parseSource(s,"file:///academic-template-synthetic.tex");
const role=(s:string,r:string)=>parse(s).filter(b=>b.presentation?.role===r);
test("Elsevier frontmatter, empty author/affiliation, placeholders, keywords and appendix",()=>{
 const s="\\documentclass[5p,twocolumn]{elsarticle}\r\n\\begin{document}\r\n\\begin{frontmatter}\r\n\\title[Short]{A safe title\\tnoteref{n}}\r\n\\author[label1]{}\r\n\\affiliation[label1]{organization={}, % private\r\ncity={},country={}}\r\n\\begin{abstract}\r\nOur method preserves history.\r\n\\end{abstract}\r\n\\begin{highlights}\r\n\\item Research highlight 1\r\n\\item We preserve all data.\r\n\\end{highlights}\r\n\\begin{keyword}\r\nCache reuse \\sep Online scheduling\r\n\\PACS 12.34 \\sep 56.78\r\n\\end{keyword}\r\n\\end{frontmatter}\r\n\\section{Introduction}\r\nBody text uses \\cite{paper} and $x+y$.\r\n\\appendix\r\n\\section{Proofs}\r\nAppendix prose.\r\n\\bibliography{refs}\r\n\\end{document}";
 const blocks=parse(s);for(const b of blocks)assert.equal(s.slice(b.start,b.end),b.source);
 assert.ok(role(s,"title")[0].editable);
 assert.ok(role(s,"author")[0].presentation?.hidden);
 assert.ok(role(s,"affiliation")[0].presentation?.hidden);
 assert.ok(role(s,"abstract")[0].editable);
 const highlights=role(s,"highlight");assert.ok(highlights[0].editable&&!highlights[0].presentation?.hidden);assert.ok(highlights[1].editable&&!highlights[1].presentation?.hidden);
 const keyword=role(s,"keywords").find(x=>x.editable)!;assert.ok(keyword.atoms.some(a=>a.text==="\\sep"));assert.ok(role(s,"classification").every(x=>!x.editable));
 assert.deepEqual(role(s,"heading").map(b=>b.presentation?.appendix),[false,true]);
 const body=blocks.find(b=>b.editable&&b.source.includes("Body text"))!;
 assert.ok(body.atoms.some(a=>a.text==="\\cite{paper}"));assert.ok(body.atoms.some(a=>a.kind==="math"));
 const title=role(s,"title")[0],slot=title.slots.find(x=>x.text.includes("safe title"))!;
 const edited=validateRevision(s,title,[{slotId:slot.id,expectedOldText:slot.text,replacement:slot.text.replace("safe","clear")}]);
 assert.equal(edited.result,s.replace("A safe title","A clear title"));
});
test("IEEEtran author blocks, layout macros do not poison adjacent abstract or body",()=>{
 const s="\\documentclass[conference]{IEEEtran}\n\\begin{document}\n\\title{New method}\n\\author{\\IEEEauthorblockN{Alice Researcher}\\IEEEauthorblockA{Example University}}\n\\maketitle\n\\begin{abstract}\nAbstract evidence.\n\\end{abstract}\n\\begin{IEEEkeywords}\nCache, scheduling\n\\end{IEEEkeywords}\n\\section{Method}\nText evidence.\n\\newpage\nFurther evidence.\n\\begin{alignat}{2}\na&=b&\\quad c&=d\n\\end{alignat}\n\\end{document}";
 const author=role(s,"author")[0];assert.ok(!author.editable);assert.match(author.presentation?.text??"",/Alice Researcher.*Example University/);
 assert.ok(role(s,"abstract")[0].editable);assert.ok(role(s,"keywords")[0].editable);
 assert.ok(parse(s).some(b=>b.editable&&b.source.includes("Further evidence")));
 assert.equal(parse(s).filter(b=>b.kind==="math").length,1);
});
test("ACM acmart CCS data and individual publisher declarations isolated; keywords translated",()=>{
 const s="\\documentclass[sigconf]{acmart}\n\\begin{document}\n\\title[Short]{A cache study}\n\\author{Grace Researcher}\n\\affiliation{\\institution{Example University}\\city{City}\\country{Country}}\n\\email{private@example.invalid}\n\\begin{CCSXML}\n<ccs2012><concept>data</concept></ccs2012>\n\\end{CCSXML}\n\\ccsdesc[500]{Computer systems organization}\n\\keywords{KV cache, inference}\n\\maketitle\nA body paragraph.\n\\end{document}";
 assert.equal(role(s,"author")[0].presentation?.text,"Grace Researcher");
 assert.ok(role(s,"author")[1].presentation?.hidden);
 assert.match(role(s,"affiliation")[0].presentation?.text??"",/Example University/);
 assert.ok(role(s,"classification")[0]&&!role(s,"classification")[0].editable);
 assert.ok(role(s,"keywords")[0].editable);
 assert.ok(parse(s).some(b=>b.presentation?.hidden&&b.source.includes("CCSXML")));
 assert.ok(parse(s).some(b=>b.editable&&b.source.includes("A body paragraph")));
});
test("Springer author/affil stars preamble and post title work without macro expansion",()=>{
 const s="\\documentclass{sn-jnl}\n\\title[Short]{A method}\n\\author*[1]{\\fnm{Ada}\\sur{Example}}\n\\affil*[1]{\\orgdiv{Computer Science}\\orgname{Example University}\\orgaddress{\\city{Town}}}\n\\begin{document}\n\\maketitle\n\\abstract{Evidence for the method.}\n\\section{Study}\nMain text.\n\\end{document}";
 assert.equal(role(s,"author")[0].presentation?.text,"Ada Example");
 assert.match(role(s,"affiliation")[0].presentation?.text??"",/Computer Science.*Example University/);
 assert.ok(role(s,"title")[0].editable);
 assert.ok(role(s,"abstract")[0].editable);
 assert.ok(parse(s).some(b=>b.editable&&b.source.includes("Main text")));
});
test("document column options and switches do not change identical body semantic projection",()=>{
 const fixture=(layout:string,sw:string)=>"\\documentclass["+layout+"]{article}\n\\begin{document}\n"+sw+"\n\\section{Method}\nAn independent paragraph with $x+y$ and \\cite{key}.\n\\end{document}";
 const a=parse(fixture("oneside,onecolumn","\\onecolumn")).filter(b=>b.editable);
 const b=parse(fixture("twoside,twocolumn","\\twocolumn")).filter(b=>b.editable);
 assert.deepEqual(a.map(modelText),b.map(modelText));assert.deepEqual(a.map(x=>x.rawHash),b.map(x=>x.rawHash));
});


test("empty graphical abstract hidden; nonempty figure stays visual",()=>{
 const empty=parse("\\begin{graphicalabstract}\n%\\includegraphics{example}\n\\end{graphicalabstract}")[0];
 const filled=parse("\\begin{graphicalabstract}\n\\includegraphics{example}\n\\end{graphicalabstract}")[0];
 assert.equal(empty.presentation?.hidden,true);
 assert.equal(filled.kind,"figure");assert.equal(filled.editable,false);
});
test("nonempty official example content preserved, truly empty metadata hidden",()=>{
 const s="\\begin{frontmatter}\n\\title{}\n\\author{}\n\\affiliation{organization={},city={},country={}}\n\\begin{abstract}\nAbstract text.\n\\end{abstract}\n\\begin{highlights}\n\\item Research highlight 1\n\\item Research highlight 2\n\\end{highlights}\n\\end{frontmatter}";
 assert.ok(role(s,"title").every(b=>b.presentation?.hidden));
 assert.ok(role(s,"author").every(b=>b.presentation?.hidden));
 assert.ok(role(s,"affiliation").every(b=>b.presentation?.hidden));
 for(const b of [...role(s,"abstract"),...role(s,"highlight")])assert.ok(b.editable&&!b.presentation?.hidden);
});


test("explicit two-column frontmatter optional group preserves nested abstract and unknown content",()=>{
 const wrapped="\\begin{document}\n\\twocolumn[\\begin{@twocolumnfalse}\\maketitle\\begin{abstract}Abstract text remains.\\end{abstract}\\end{@twocolumnfalse}]\nBody text.\n\\end{document}";
 const blocks=parse(wrapped),abstract=blocks.find(b=>b.presentation?.role==="abstract")!;
 assert.ok(abstract.editable&&!abstract.presentation?.hidden);assert.match(abstract.source,/Abstract text remains/);
 for(const b of blocks)assert.equal(wrapped.slice(b.start,b.end),b.source);
 const short="\\twocolumn[\\maketitle \\unknown{Complex custom material}]\n\nBody text.";
 const other=parse(short);assert.ok(other.some(b=>!b.editable&&!b.presentation?.hidden&&b.source.includes("Complex custom material")));
 assert.ok(other.some(b=>b.editable&&b.source.includes("Body text")));
});


test("IEEE index text wrapper and ACM teaser retain meaningful abstract/keywords/figure",()=>{
 const ieee="\\begin{document}\n\\IEEEtitleabstractindextext{\\begin{abstract}A real abstract.\\end{abstract}\\begin{IEEEkeywords}Cache, inference\\end{IEEEkeywords}}\n\\IEEEdisplaynontitleabstractindextext\n\\IEEEpeerreviewmaketitle\nBody text.\n\\end{document}";
 assert.ok(role(ieee,"abstract")[0].editable);
 assert.ok(role(ieee,"keywords")[0].editable);
 assert.ok(parse(ieee).some(b=>b.editable&&b.source.includes("Body text")));
 const teaser=parse("\\begin{teaserfigure}\\includegraphics{example}\\caption{Example}\\end{teaserfigure}")[0];
 assert.equal(teaser.kind,"figure");assert.ok(!teaser.editable);
});

