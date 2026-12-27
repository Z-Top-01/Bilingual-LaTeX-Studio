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


test("configuration and literal declarations never become reading cards, while nearby content remains",()=>{
 const pre=String.raw`\documentclass{article}
\usetikzlibrary{arrows.meta,positioning}
\graphicspath{{images/}}
\setcitestyle{numbers,square}
\newcommand{\name}{Research name}
\title{A readable title}
\author{Ada Example}
\begin{document}
`;
 const body=String.raw`\begin{abstract}
Abstract evidence.
\end{abstract}
\section{Method}
\graphicspath{{assets/}}
\setcitestyle{numbers}
\usetikzlibrary{calc}
\newcommand*{\other}[1]{\textit{#1}}
\DeclareMathOperator{\rankop}{rank}
\newenvironment{demo}{\begin{quote}}{\end{quote}}
\newtheorem{prop}{Proposition}[section]
Ordinary readable evidence.

\other{Meaningful invocation}

\begin{figure}
\includegraphics{example}
\caption{Visual evidence}
\end{figure}
\[x+y\]
\end{document}
\newcommand{\after}{Never displayed}
`;
 const s=(pre+body).replace(/\n/g,"\r\n"),blocks=parse(s);
 for(const b of blocks)assert.equal(s.slice(b.start,b.end),b.source);
 for(const name of ["usetikzlibrary","graphicspath","setcitestyle","newcommand","DeclareMathOperator","newenvironment","newtheorem"]){
  const declarations=blocks.filter(b=>b.source.includes("\\"+name));
  assert.ok(declarations.length,name);assert.ok(declarations.every(b=>b.presentation?.hidden&&!b.editable),name);
 }
 for(const r of ["title","author","abstract","heading"])assert.ok(blocks.some(b=>b.presentation?.role===r&&!b.presentation.hidden),r);
 assert.ok(blocks.some(b=>b.editable&&b.source.includes("Ordinary readable evidence")));
 assert.ok(blocks.some(b=>!b.presentation?.hidden&&b.source.includes("Meaningful invocation")));
 assert.ok(blocks.some(b=>b.kind==="figure"&&!b.presentation?.hidden));
 assert.ok(blocks.some(b=>b.kind==="math"&&!b.presentation?.hidden));
 const simple=parse("\nIndependent text.").find(b=>b.editable)!;
 const decorated=parse(String.raw`\graphicspath{{assets/}}
`+"Independent text.").find(b=>b.editable)!;
 assert.equal(simple.source,decorated.source);assert.equal(modelText(simple),modelText(decorated));
});
test("non-reading classification does not suppress arbitrary unknown meaningful invocations or malformed declaration",()=>{
 const s=String.raw`\newcommand{\name}{Safe fixed label}
\name{}

\unfamiliar{Meaningful evidence.}

\newcommand{Unexpected declaration target}{Visible fallback}
`;
 const bs=parse(s);
 assert.ok(bs.some(b=>b.presentation?.hidden&&b.source.startsWith("\\newcommand{\\name}")));
 assert.ok(bs.some(b=>!b.presentation?.hidden&&b.source.includes("\\name{}")));
 assert.ok(bs.some(b=>!b.presentation?.hidden&&b.source.includes("Meaningful evidence.")));
 assert.ok(bs.some(b=>!b.presentation?.hidden&&b.source.includes("Visible fallback")));
});

test("literal conditional branches and top-level endinput never feed inactive text to translation",()=>{
 const s=String.raw`\documentclass{article}
\iffalse
\title{Inactive title}
\iftrue
Ignored nested content.
\fi
\else
\title{Visible title}
\fi
\begin{document}
\iffalse
\section{Inactive heading}
% \fi commented delimiter
\else
\section{Visible heading}
Visible paragraph.
\fi

\iftrue
Visible true branch.
\else
Inactive else branch.
\fi

\endinput % ignore tail
Inactive trailing paragraph.
\end{document}
`;
 const bs=parse(s);
 for(const b of bs)assert.equal(s.slice(b.start,b.end),b.source);
 for(const phrase of ["Inactive title","Ignored nested content.","Inactive heading","Inactive else branch.","Inactive trailing paragraph."]){
  assert.ok(bs.some(b=>b.source.includes(phrase)&&b.presentation?.hidden&&!b.editable),phrase);
 }
 for(const phrase of ["Visible title","Visible heading","Visible paragraph.","Visible true branch."]){
  assert.ok(bs.some(b=>b.source.includes(phrase)&&b.editable&&!b.presentation?.hidden),phrase);
 }
 const fragment=parse(String.raw`Local readable phrase.
\endinput
Nonreading tail.
`);
 assert.ok(fragment.some(b=>b.editable&&b.source.includes("Local readable phrase.")));
 assert.ok(fragment.some(b=>b.presentation?.hidden&&b.source.includes("Nonreading tail.")));
});
test("unresolved conditionals remain readonly; comments and literal examples do not create control flow",()=>{
 const body=String.raw`\begin{document}
\ifx\a\b
\section{Unresolved heading}
Unknown branch.
\else
Unknown alternative.
\fi

This text is ordinary.
% \iffalse
Another visible phrase.
\end{document}
`;
 const bs=parse(body);
 assert.ok(bs.some(b=>!b.editable&&!b.presentation?.hidden&&b.source.includes("Unresolved heading")&&b.source.includes("Unknown alternative.")));
 assert.ok(bs.some(b=>b.editable&&b.source.includes("This text is ordinary.")));
 const example=parse(String.raw`\begin{verbatim}
\iffalse
\endinput
\end{verbatim}
After literal block.
`);
 assert.ok(example.some(b=>b.editable&&b.source.includes("After literal block.")));
 const malformed=parse(String.raw`\iffalse
\section{Unclosed}
No proof of selected branch.
`);
 assert.ok(malformed.every(b=>!b.editable));
});

test("explicit bilingual journal frontmatter pairs exact content without translating metadata, preserving body aliases",()=>{
 const pre=String.raw`\documentclass{article}
\title{离散样本的表示与验证}
\entitle{Representation and Verification of Discrete Samples}
\author{林文青}{Wenqing Lin1}{}
\author{陈小竹}{Xiaozhu Chen}{2}
\AuthorMark{林文青，陈小竹}
\affiliation{离散数据实验室}
\enaffiliation{Discrete Data Laboratory}
\abstract{中文摘要：样本值为 $x+1$，见式~\ref{eq:sample}。}
\enabstract{English Abstract: sample value $x+1$, see Eq.~\ref{eq:sample}.}
\keywords{离散样本；数学表示；验证}
\enkeywords{discrete samples; mathematical representation; verification}`;
 const s=(pre+String.raw`
\begin{document}
\maketitle
\section{正常正文}
Independent body paragraph.

Body example \entitle{A body label, not title}.
\end{document}`).replace(/\n/g,"\r\n");
 const b=parse(s);for(const x of b)assert.equal(s.slice(x.start,x.end),x.source);
 const meta=b.filter(x=>x.presentation?.metadata),primary=meta.filter(x=>!x.presentation?.hidden),secondary=meta.filter(x=>x.presentation?.hidden);
 assert.equal(primary.length,6);assert.equal(secondary.length,4);
 assert.ok(meta.every(x=>!x.editable&&x.slots.length===0));
 const title=primary.find(x=>x.presentation?.metadata?.family==="title")!;
 assert.equal(title.presentation?.metadata?.zh,"离散样本的表示与验证");
 assert.equal(title.presentation?.metadata?.en,"Representation and Verification of Discrete Samples");
 assert.equal(title.presentation?.metadata?.sourceLanguage,"zh");
 const authors=primary.filter(x=>x.presentation?.metadata?.family==="authors");
 assert.equal(authors.length,2);assert.equal(authors[0].presentation?.metadata?.sourceLanguage,"shared");
 assert.ok(authors[0].source.endsWith("{Wenqing Lin1}{}"));assert.ok(authors[1].presentation?.metadata?.zh?.endsWith(" 2"));
 assert.ok(b.some(x=>x.source.includes("\\AuthorMark")&&x.presentation?.hidden));
 const abstract=primary.find(x=>x.presentation?.metadata?.family==="abstract")!;
 assert.ok(abstract.presentation?.metadata?.zh?.includes(String.raw`$x+1$`));
 assert.ok(abstract.presentation?.metadata?.en?.includes(String.raw`\ref{eq:sample}`));
 const body=b.find(x=>x.source.includes("A body label, not title"))!;assert.ok(body&&!body.presentation?.metadata&&!body.presentation?.hidden);
 assert.ok(b.some(x=>x.editable&&x.source.includes("Independent body paragraph")));
});
test("complex and unmatched bilingual fields remain visible raw/readable, no guessed semantics or suppressed content",()=>{
 const root=String.raw`\title{示例标题}
\entitle{Example title}
\abstract{普通摘要。}
\enabstract{English \unknown{nonempty content}.}
\enkeywords{An unmatched keyword}
\begin{document}
\section{正文}
Useful body prose.
\end{document}`;
 const bs=parse(root);
 assert.ok(bs.some(b=>b.source.includes("nonempty content")&&!b.presentation?.hidden&&!b.presentation?.metadata));
 assert.ok(bs.some(b=>b.editable&&b.source.includes("普通摘要")));
 const unmatched=bs.find(b=>b.source.includes("An unmatched keyword"))!;assert.equal(unmatched.presentation?.metadata?.paired,false);assert.equal(unmatched.presentation?.metadata?.shared,"An unmatched keyword");
 const arbitrary=parse(String.raw`\title{Only an English title}
\begin{document}
\section{Method}
Meaningful paragraph.

\entitle{A user body macro}
\AuthorMark{Body content}
\end{document}`);
 assert.ok(arbitrary.some(b=>b.editable&&b.source.includes("Only an English title")));
 assert.ok(arbitrary.some(b=>b.source.includes("A user body macro")&&!b.presentation?.hidden&&!b.presentation?.metadata));
 assert.ok(arbitrary.some(b=>b.source.includes("Body content")&&!b.presentation?.hidden));
});
test("paired body frontmatter environments and reversed language order are exact under both layouts",()=>{
 const fixture=(layout:string)=>String.raw`\documentclass[`+layout+String.raw`]{article}
\begin{document}
\begin{frontmatter}
\entitle{English title}
\cntitle{中文标题}
\begin{abstract}
摘要正文 $a<b$。
\end{abstract}
\begin{enabstract}
Abstract text $a<b$.
\end{enabstract}
\end{frontmatter}
\section{Body}
Ordinary content.
\end{document}`;
 for(const layout of ["onecolumn","twocolumn"]){
  const source=fixture(layout),bs=parse(source);for(const b of bs)assert.equal(source.slice(b.start,b.end),b.source);
  const t=bs.find(b=>b.presentation?.metadata?.family==="title"&&!b.presentation.hidden)!;
  assert.equal(t.presentation?.metadata?.sourceLanguage,"en");assert.equal(t.presentation?.metadata?.zh,"中文标题");
  const a=bs.find(b=>b.presentation?.metadata?.family==="abstract"&&!b.presentation.hidden)!;
  assert.ok(a.presentation?.metadata?.zh?.includes("$a<b$"));
  assert.ok(bs.some(b=>b.editable&&b.source.includes("Ordinary content.")));
 }
});
test("locally redefined header aliases and fake declarations in body don't gain paired metadata authority",()=>{
 const redefined=parse(String.raw`\newcommand{\entitle}[1]{\textbf{#1}}
\title{中文标题}
\entitle{English label}
\begin{document}
Ordinary body.
\end{document}`);
 assert.ok(!redefined.some(b=>b.presentation?.metadata));
 const ambiguous=parse(String.raw`\title{中文标题}
\entitle{English one}
\entitle{English two}
\begin{document}
Ordinary body.
\end{document}`);
 assert.ok(!ambiguous.some(b=>b.presentation?.metadata));
});

test("unique literal metadata-storage declarations prove only exact frontmatter call shapes",()=>{
 const source=String.raw`\documentclass{article}
\newcommand{\entitle}[1]{\gdef\StoredEnglishTitle{#1}}
\newcommand{\AuthorMark}[1]{\gdef\StoredMark{#1}}
\renewcommand{\author}[3]{\gdef\StoredAuthorZh{#1}\gdef\StoredAuthorEn{#2}\gdef\StoredAuthorMark{#3}}
\title{示例标题}
\entitle{Example title}
\author{林明}{Ming Lin}{1}
\AuthorMark{林明}
\begin{document}
\section{正文}
Ordinary body.

\entitle{Body title-shaped invocation}
\end{document}`;
 const bs=parse(source);for(const b of bs)assert.equal(source.slice(b.start,b.end),b.source);
 const title=bs.find(b=>b.presentation?.metadata?.family==="title"&&!b.presentation.hidden)!;
 assert.equal(title.presentation?.metadata?.en,"Example title");
 const author=bs.find(b=>b.presentation?.metadata?.family==="authors")!;
 assert.equal(author.presentation?.metadata?.zh,"林明 1");assert.equal(author.presentation?.metadata?.en,"Ming Lin 1");
 assert.ok(bs.some(b=>b.source.startsWith("\\AuthorMark{")&&b.presentation?.hidden));
 assert.ok(bs.some(b=>b.source.includes("Body title-shaped invocation")&&!b.presentation?.metadata&&!b.presentation?.hidden));
});
test("unsafe declared counterpart and redefined English abstract stay visible raw, not paired",()=>{
 for(const declaration of [
  String.raw`\newcommand{\entitle}[1]{\input{#1}}`,
  String.raw`\newcommand{\entitle}[1]{\gdef\StoredTitle{#1}\gdef\StoredOther{#1}}`,
  String.raw`\newcommand{\entitle}[1]{\gdef\StoredTitle{#1}}
\let\entitle\relax`
 ]){
  const source=declaration+String.raw`
\title{示例标题}
\entitle{Explicit fallback content}
\begin{document}
Ordinary body.
\end{document}`,bs=parse(source);
  assert.ok(!bs.some(b=>b.presentation?.metadata?.family==="title"));
  assert.ok(bs.some(b=>b.source==="\\entitle{Explicit fallback content}"&&!b.presentation?.hidden&&!b.editable));
 }
 const redefine=String.raw`\newenvironment{enabstract}{\textbf{Start}}{\textbf{End}}
\title{示例标题}
\entitle{Example title}
\begin{document}
\begin{abstract}
普通摘要。
\end{abstract}
\begin{enabstract}
English abstract content.
\end{enabstract}
\section{正文}
Ordinary body.
\end{document}`,bs=parse(redefine);
 assert.ok(!bs.some(b=>b.presentation?.metadata?.family==="abstract"));
 assert.ok(bs.some(b=>b.source.includes("English abstract content.")&&!b.presentation?.hidden));
});

test("declared two-argument affiliation storage is paired, unproven adjacent groups are not consumed",()=>{
 const base=String.raw`\title{中文标题}
\entitle{English title}
\affiliation{中文研究所}{English Institute}
\begin{document}
Body text.
\end{document}`;
 const declared=String.raw`\renewcommand{\affiliation}[2]{\gdef\StoredInstituteZh{#1}\gdef\StoredInstituteEn{#2}}`+"\n"+base;
 const a=parse(declared).find(b=>b.presentation?.metadata?.family==="affiliations")!;
 assert.equal(a.presentation?.metadata?.zh,"中文研究所");assert.equal(a.presentation?.metadata?.en,"English Institute");assert.ok(a.source.endsWith("{English Institute}"));
 const unknown=parse(base);assert.ok(!unknown.some(b=>b.presentation?.metadata?.family==="affiliations"));
});

test("nested empty author marker is structural, substantive third argument remains raw visible",()=>{
 const s=String.raw`\title{中文标题}
\entitle{English title}
\author{李乙}{Li YI2}{{ }}
\author{王丙}{Wang BING}{Substantive author detail}
\begin{document}
Body paragraph.
\end{document}`,bs=parse(s);
 const b=bs.find(b=>b.presentation?.metadata?.family==="authors")!;
 assert.equal(b.presentation?.metadata?.zh,"李乙");assert.equal(b.presentation?.metadata?.en,"Li YI2");
 assert.ok(b.source.endsWith("{{ }}"));
 assert.ok(bs.some(b=>b.source.endsWith("{Substantive author detail}")&&!b.presentation?.hidden&&!b.presentation?.metadata));
});

import {analyzeMacroHazards,proveMetadataStorage} from "../src/core/macroHazards";
const doc=(pre:string,body:string)=>pre+"\n\\begin{document}\n"+body+"\n\\end{document}";
test("private literal metadata stores do not poison independent body prose and nested math wrappers",()=>{
 const pre=String.raw`\newcommand{\localword}[1]{\textbf{#1}}
\newcommand{\localmix}[2]{\textit{#1} ($#2$)}
\newcommand{\entitle}[1]{\gdef\StoredEnglishTitle{#1}}
\newcommand{\AuthorMark}[1]{\gdef\StoredMark{#1}}
\renewcommand{\author}[3]{\gdef\StoredAuthorZh{#1}\gdef\StoredAuthorEn{#2}\gdef\StoredAuthorMark{#3}}
\title{中文标题}
\entitle{English title}
\author{林明}{Ming Lin}{}
\AuthorMark{林明}`;
 const s=doc(pre,String.raw`A normal \localword{clear phrase}, then \localmix{Visible text}{\epsilon<0.1}. Ordinary evidence.`);
 const h=analyzeMacroHazards(s),p=proveMetadataStorage(s);
 assert.deepEqual([...p.keys()],["entitle","AuthorMark","author"]);assert.equal(h.globalUnsafe,false);assert.ok(h.tainted.has("StoredEnglishTitle")&&!h.tainted.has("localword"));
 const b=parse(s).find(b=>b.editable&&b.source.includes("A normal"))!;
 assert.ok(b&&modelText(b).includes("clear phrase")&&modelText(b).includes("Visible text"));assert.ok(b.atoms.some(a=>a.text.includes(String.raw`\epsilon<0.1`)));
 const role=doc(String.raw`\newcommand{\entitle}[1]{\gdef\@entitle{#1}}
\title{中文标题}
\entitle{English title}`,"Body.");
 assert.ok(proveMetadataStorage(role).has("entitle"));assert.equal(analyzeMacroHazards(role).globalUnsafe,false);
});
test("live storage reads, aliases, collisions and arbitrary global assignment never acquire metadata-storage exemption",()=>{
 const pre=String.raw`\newcommand{\localword}[1]{\textbf{#1}}
\newcommand{\entitle}[1]{\gdef\StoredEnglishTitle{#1}}
\title{中文标题}
\entitle{English title}`;
 for(const tail of [
  String.raw`\StoredEnglishTitle`,
  String.raw`\let\another\StoredEnglishTitle`,
  String.raw`\let\another\entitle{x}`,
  String.raw`\def\alias\entitle{x}`,
  String.raw`\newcommand{\another}{\entitle{x}}`,
  String.raw`\gdef\StoredEnglishTitle{Changed}`,
 ]){
  const s=doc(pre+"\n"+tail,"Body.");assert.ok(!proveMetadataStorage(s).has("entitle"),tail);assert.equal(analyzeMacroHazards(s).globalUnsafe,true,tail);
 }
 for(const declaration of [
  String.raw`\newcommand{\entitle}[1]{\gdef\@title{#1}}`,
  String.raw`\newcommand{\entitle}[1]{\gdef\section{#1}}`,
  String.raw`\newcommand{\other}[1]{\gdef\StoredOther{#1}}`
 ]){
  const s=doc(declaration, String.raw`\entitle{x} \other{x}`);assert.equal(proveMetadataStorage(s).size,0,declaration);assert.equal(analyzeMacroHazards(s).globalUnsafe,true,declaration);
 }
});
