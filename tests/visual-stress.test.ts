import test from 'node:test';
import assert from 'node:assert/strict';
import {parseSource} from '../src/core/sourcemap';
import {tableViews,validateTableCellEdit} from '../src/core/table';
import {figureView} from '../src/core/figures';
const src=String.raw`\documentclass{article}
\newcolumntype{C}[1]{>{\centering\arraybackslash}p{#1}}
\newcolumntype{L}[1]{>{\raggedright\arraybackslash}p{#1}}
\definecolor{sampleblue}{RGB}{40,100,180}
\newcommand{\headx}[1]{\textbf{#1}}
\newcommand{\capx}[1]{\textit{#1}}
\newcommand{\cellx}[2]{\shortstack{#1\\#2}}
\newcommand{\figbox}[1]{\fbox{\parbox{0.8\linewidth}{#1}}}
\begin{document}
\begin{table}
\caption{\capx{Example table}}
\begin{tabular}{C{2cm} L{3cm}}
\toprule
\rowcolor{sampleblue!20} \headx{Header} & Other \\
\midrule
\cellx{First}{Second} & \cellcolor[RGB]{10,20,30} Value \\
\bottomrule
\end{tabular}
\end{table}

\begin{table}
\begin{tabular}{|c|c|}
\hline
\rowcolor{red!20} A & \cellcolor{sampleblue} B \\
\hline
\end{tabular}
\end{table}

\begin{figure}
\figbox{A neutral boxed description.}
\caption{\capx{Example figure}}
\end{figure}

\begin{figure}
\begin{tikzpicture}
\node[draw] (a) {Input};
\node[draw,right=of a] (b) {Output};
\draw[->] (a) -- (b);
\end{tikzpicture}
\end{figure}
\end{document}`;
test('custom literal columns and color/stack/caption preview are readable but custom context stays readonly',()=>{
 const blocks=parseSource(src,'file:///synthetic/visual.tex').filter(b=>b.kind==='table');
 const a=tableViews(blocks[0],src)[0];assert.equal(a.reason,undefined);assert.deepEqual(a.columns.map(c=>c.align),['center','left']);
 assert.equal(a.displayCaption,'Example table');assert.equal(a.rows[0].background,'#d4e0f0');assert.equal(a.rows[0].cells[0].displayTex,'Header');
 assert.equal(a.rows[1].cells[0].displayTex,'First\nSecond');assert.equal(a.rows[1].cells[1].background,'#0a141e');
 assert.ok(a.rows.every(r=>r.cells.every(c=>!c.editable)));
 assert.throws(()=>validateTableCellEdit(src,blocks[0],a.id,a.rows[1].cells[1].id,'Changed'),/display-only|readonly/);
 const b=tableViews(blocks[1],src)[0];assert.equal(b.reason,undefined);assert.equal(b.rows[0].background,'#ffcccc');assert.equal(b.rows[0].cells[1].background,'#2864b4');assert.ok(b.rows[0].cells[1].editable);
 const revision=validateTableCellEdit(src,blocks[1],b.id,b.rows[0].cells[1].id,'Changed');
 assert.equal(revision.result,src.replace('\\cellcolor{sampleblue} B','\\cellcolor{sampleblue} Changed'));assert.equal(revision.edits.length,1);
});
test('fbox/parbox and static declarative TikZ preview preserve visible labels and literal arrow',()=>{
 const blocks=parseSource(src,'file:///synthetic/visual.tex').filter(b=>b.kind==='figure');
 const box=figureView(blocks[0],src);assert.equal(box.displayCaption,'Example figure');assert.deepEqual(box.embedded,[{kind:'box',text:'A neutral boxed description.'}]);
 const diagram=figureView(blocks[1],src).embedded?.[0];assert.equal(diagram?.kind,'diagram');assert.deepEqual(diagram?.nodes,[{id:'n1',label:'Input'},{id:'n2',label:'Output'}]);assert.deepEqual(diagram?.edges,[{from:'n1',to:'n2'}]);
});
test('literal caption prefix, color wrapper, mixed math, optional-width boxed alias and conditional negative',()=>{
 const text=String.raw`\documentclass{article}
\newcommand{\capx}[2]{\textbf{#1}. #2}
\newcommand{\riskcolor}[1]{\textcolor{red!70!black}{#1}}
\newcommand{\mixed}[2]{\textit{#1} ($#2$)}
\newcommand{\figbox}[2][.8\linewidth]{\fbox{\parbox{#1}{\centering #2}}}
\iffalse
\newcommand{\hiddenbox}[1]{\fbox{\parbox{.8\linewidth}{#1}}}
\fi
\begin{document}
\begin{table}
\caption{\capx{Example}{Explanation}}
\begin{tabular}{cc}
\riskcolor{Readable} & \mixed{Symbol}{x+1} \\
\end{tabular}
\end{table}
\begin{figure}
\figbox[.6\linewidth]{Box with $x+1$.}
\caption{\capx{Title}{Detail}}
\end{figure}
\begin{figure}
\hiddenbox{Not a proven definition.}
\end{figure}
\end{document}`;
 const blocks=parseSource(text,'file:///synthetic/extra.tex'),tab=tableViews(blocks.find(b=>b.kind==='table')!,text)[0];
 assert.equal(tab.displayCaption,'Example. Explanation');assert.equal(tab.rows[0].cells[0].displayTex,'Readable');assert.equal(tab.rows[0].cells[1].displayTex,'Symbol ($x+1$)');
 const figs=blocks.filter(b=>b.kind==='figure');assert.equal(figureView(figs[0],text).embedded?.[0].text,'Box with $x+1$.');assert.equal(figureView(figs[0],text).displayCaption,'Title. Detail');assert.equal(figureView(figs[1],text).embedded,undefined);
});
test('inline verb and protected math are not interpreted as visual aliases',async()=>{
 const {visualContext,visualDisplayText}=await import('../src/core/visualText');
 const context=visualContext(src);
 const literal=String.raw`\verb|\headx{Example}| and \(\headx{x}\)`;
 assert.equal(visualDisplayText(literal,context),literal);
});
test('rowspan trailing placeholder may be implicit; real conflicting text remains read-only and visible',()=>{
 const t=String.raw`\begin{table}
\begin{tabular}{lccc}
\multirow{2}{*}{\textbf{Level}} & \multicolumn{2}{c}{Coverage} & \multirow{2}{*}{Check}\\
\cmidrule(lr){2-3}
 & Syntax & Example\\
\end{tabular}
\end{table}`;
 const get=(text:string)=>{const b=parseSource(text,'file:///synthetic/spans.tex').find(x=>x.kind==='table')!;return {b,v:tableViews(b,text)[0]};};
 const {b,v}=get(t);assert.equal(v.reason,undefined);assert.deepEqual(v.rows[1].cells.map(c=>c.col),[1,2]);assert.equal(v.rows[0].cells[2].rowspan,2);
 assert.equal(validateTableCellEdit(t,b,v.id,'r2c3','Changed').result,t.replace('Example','Changed'));
 const u=t.replace('Example\\\\','Example & Status\\\\'),bad=get(u);assert.match(bad.v.reason!,/跨行结构冲突/);assert.ok(bad.v.rows.flatMap(r=>r.cells).some(c=>c.tex==='Status'));assert.ok(bad.v.rows.flatMap(r=>r.cells).every(c=>!c.editable&&c.rowspan===1));
 assert.throws(()=>validateTableCellEdit(u,bad.b,bad.v.id,'r2c4','Changed'),/readonly/);
});
test('static neutral diagram includes math-only middle node and labelled arrows',()=>{
 const t=String.raw`\begin{figure}
\begin{tikzpicture}[>=Stealth, node distance=2.2cm, every node/.style={font=\small}]
\node[draw,rounded corners,fill=blue!8,minimum width=2.1cm,minimum height=0.9cm] (a) {Input data};
\node[draw,rounded corners,fill=green!10,right=of a,minimum width=2.1cm,minimum height=0.9cm] (b) {$T_\theta$};
\node[draw,rounded corners,fill=orange!15,right=of b,minimum width=2.1cm,minimum height=0.9cm] (c) {Output};
\draw[->,thick] (a) -- node[above] {$x\in\mathbb{R}^n$} (b);
\draw[->,thick] (b) -- node[above] {$y\in\mathbb{R}^m$} (c);
\draw[->,dashed] (c.south) .. controls +(0,-1.0) and +(0,-1.0) .. node[below] {note $\eta$} (b.south);
\end{tikzpicture}
\end{figure}`;
 const b=parseSource(t,'file:///synthetic/diagram.tex').find(x=>x.kind==='figure')!,v=figureView(b,t).embedded?.[0];
 assert.equal(v?.nodes?.length,3);assert.equal(v?.nodes?.[1].label,String.raw`$T_\theta$`);assert.equal(v?.edges?.length,3);assert.equal(v?.edges?.[0].label,String.raw`$x\in\mathbb{R}^n$`);
});
