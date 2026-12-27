import test from 'node:test';import assert from 'node:assert/strict';
import {parseSource} from '../src/core/sourcemap';
import {scanMacroCompatibility,autoMacroPreview} from '../src/core/macroCompatibility';
const uri='file:///synthetic/literal-compat.tex';
test('literal custom environments retain titles and actual body order, conditional declarations stay opaque, verbatim literal',()=>{
 const text=String.raw`\documentclass{article}
\newenvironment{reviewbox}[1][Observation]{\begin{quote}\textbf{#1.}\ }{\end{quote}}
\NewDocumentEnvironment{boxedresult}{O{Result}}{%
 \begin{center}\begin{minipage}{0.9\linewidth}\color{accent}\textbf{#1.}\ }{%
 \end{minipage}\end{center}}
\iffalse
\newenvironment{unsafe}[1][Ignored]{\begin{quote}\textbf{#1.}\ }{\end{quote}}
\fi
\begin{document}
\begin{reviewbox}[Custom title]
Neutral body and $x$.
\end{reviewbox}
\begin{reviewbox}Neutral default body.\end{reviewbox}
\begin{boxedresult}[Custom box]
Before.
\[x+y\]
After.
\end{boxedresult}
\begin{unsafe}Do not assume.\end{unsafe}
\begin{verbatim}
\fake{Do not execute} % keep literal
\end{verbatim}
\end{document}`;
 const b=parseSource(text,uri);
 assert.deepEqual(b.filter(x=>x.presentation?.localTitle).map(x=>x.presentation?.text),['Custom title','Observation','Custom box']);
 assert.ok(b.some(x=>x.kind==='paragraph'&&x.source.includes('Neutral body')));
 const i=b.findIndex(x=>x.presentation?.text==='Custom box');assert.equal(b[i+1].kind,'paragraph');assert.equal(b[i+2].kind,'math');assert.equal(b[i+3].kind,'paragraph');
 assert.ok(b.some(x=>!x.editable&&x.source.includes('Do not assume')));
 const code=b.find(x=>x.presentation?.literalCode);assert.match(code?.presentation?.text??'',/\\fake\{Do not execute\} % keep literal/);
 assert.ok(b.every((x,j)=>j===0||b[j-1].end<=x.start));
});
test('static display-only xparse, delimited text, simple gdef and boolean, local labels, key value fallback',()=>{
 const text=String.raw`\newcommand{\systemname}{Original Name}
\NewDocumentCommand{\startext}{s m}{\IfBooleanTF{#1}{\textbf{#2}}{\emph{#2}}}
\NewDocumentCommand{\optmix}{O{Default policy} m o}{\textbf{#1}: #2\IfValueT{#3}{ (#3)}}
\NewDocumentCommand{\parenx}{d() m}{\IfValueT{#1}{\textit{#1}: }#2}
\def\splittext#1|#2;{\textbf{#1}: #2}
\gdef\globalword{Global sample notice}
\newif\ifrobust
\robusttrue
\newcommand{\branchx}{\ifrobust Robust operation\else Reduced operation\fi}
\ExplSyntaxOn
\keys_define:nn { neutral / panel } { title .tl_set:N = \l_tmpa_tl, title .initial:n = { Default~title }, note .tl_set:N = \l_tmpb_tl, note .initial:n = { Default~note } }
\NewDocumentCommand{\keypanel}{m}{\group_begin: \keys_set:nn { neutral / panel } {#1} \textbf{\tl_use:N \l_tmpa_tl}:~\tl_use:N \l_tmpb_tl \group_end:}
\ExplSyntaxOff
\begin{document}
\startext{Neutral}, \startext*{Sample}. \optmix{Ordinary body}. \optmix[Alternative]{Body}[Note]. \parenx(Neutral title){Text}. \splittext A|B; \globalword.
\branchx. {\renewcommand{\systemname}{Local Name}\systemname{} is local.} Outside \systemname{}.
\keypanel{title={Neutral, sample},note={A {nested phrase}}}.
\end{document}`;
 const s=scanMacroCompatibility(text);const values=(name:string)=>s.occurrences.filter(o=>o.name===name).map(o=>autoMacroPreview(s,o)?.text?.trim());
 assert.deepEqual(values('startext'),['Neutral','Sample']);assert.deepEqual(values('optmix'),['Default policy: Ordinary body','Alternative: Body (Note)']);assert.deepEqual(values('parenx'),['Neutral title: Text']);assert.deepEqual(values('splittext'),['A: B']);assert.deepEqual(values('globalword'),['Global sample notice']);assert.deepEqual(values('branchx'),['Robust operation']);assert.deepEqual(values('systemname'),['Local Name','Original Name']);assert.deepEqual(values('keypanel'),['title: Neutral, sample; note: A nested phrase']);
 assert.ok(s.candidates.find(c=>c.name==='startext')?.ambiguous);assert.ok(s.candidates.find(c=>c.name==='keypanel')?.ambiguous);
 assert.ok(parseSource(text,uri).some(b=>b.presentation?.hidden&&b.source==='\\renewcommand{\\systemname}{Local Name}'));
 const changed=text.replace('\\branchx.','\\robustfalse \\branchx.');const ns=scanMacroCompatibility(changed);assert.equal(autoMacroPreview(ns,ns.occurrences.find(o=>o.name==='branchx')!),undefined);
});
test('declared theorem titles and optional headings once; native brands, nested fallback typography, escaped code and exact ref token',()=>{
 const text=String.raw`\documentclass{article}
\newtheorem{theorem}{Theorem}[section]
\newtheorem{definition}[theorem]{Definition}
\newtheorem{claimz}{Claim}
\newcommand{\wordz}[1]{\textbf{#1}}
\providecommand{\fallbackz}[1]{#1}
\newcommand{\codez}[1]{\texttt{#1}}
\newcommand{\refz}[1]{Equation~\ref{#1}}
\begin{document}
\LaTeX{} and \textbackslash; \wordz{Nested \fallbackz{useful phrase} inside}; \codez{sample\_key}; \refz{eq:sample}.
\begin{claimz}[Exact heading]Neutral statement.\end{claimz}
\begin{definition}[Other title]Definition body.\end{definition}
\end{document}`;
 const s=scanMacroCompatibility(text),p=(n:string)=>autoMacroPreview(s,s.occurrences.find(o=>o.name===n)!);
 assert.ok(!s.candidates.some(c=>['LaTeX','textbackslash'].includes(c.name)));
 assert.equal(p('wordz')?.text,'Nested useful phrase inside');assert.equal(p('codez')?.text,'sample_key');
 assert.deepEqual(p('refz')?.segments,[{kind:'text',text:'Equation '},{kind:'reference',text:'\\ref{eq:sample}'}]);
 assert.ok(s.candidates.find(c=>c.name==='fallbackz')?.ambiguous);assert.ok(s.candidates.find(c=>c.name==='refz')?.ambiguous);
 const bs=parseSource(text,uri);assert.deepEqual(bs.filter(b=>b.presentation?.localTitle).map(b=>b.presentation?.text),['Claim (Exact heading)','Definition (Other title)']);
 assert.ok(bs.some(b=>b.kind==='paragraph'&&b.source==='Neutral statement.'));
 const altered=text.replace('\\providecommand{\\fallbackz}[1]{#1}','\\providecommand{\\fallbackz}[1]{#1}\\renewcommand{\\fallbackz}[1]{Changed #1}');
 const bad=scanMacroCompatibility(altered);assert.equal(autoMacroPreview(bad,bad.occurrences.find(o=>o.name==='wordz')!),undefined);
});
test('finite static named dispatch displays exact known literal only, rejected on late/redefined/unknown/hostile mapping',()=>{
 const decl=String.raw`\expandafter\def\csname mode@fast\endcsname{Neutral mode}`,dispatch=String.raw`\newcommand{\dynamicmode}[1]{\csname mode@#1\endcsname}`,open='\\begin{document}',close='\\end{document}',use='\\dynamicmode{fast}';
 const preview=(t:string)=>{const s=scanMacroCompatibility(t);const c=s.candidates.find(c=>c.name==='dynamicmode');if(c)assert.ok(c.ambiguous);const o=s.occurrences.find(o=>o.name==='dynamicmode');return o&&autoMacroPreview(s,o)?.text;};
 assert.equal(preview([decl,dispatch,open,use,close].join('\n')),'Neutral mode');
 for(const t of [
 [dispatch,open,decl,use,close].join('\n'),
 [decl,decl.replace('Neutral mode','Changed mode'),dispatch,open,use,close].join('\n'),
 [decl,dispatch,open,'\\dynamicmode{unknown}',close].join('\n'),
 [decl.replace('Neutral mode','\\input{hidden}'),dispatch,open,use,close].join('\n'),
 [decl,dispatch,open,use,'\\dynamicmode{unknown}',close].join('\n'),
 [decl,dispatch,open,'\\let\\dynamicmode\\other',use,close].join('\n')
 ])assert.equal(preview(t),undefined,t);
});
