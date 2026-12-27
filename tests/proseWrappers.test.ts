import {test} from 'node:test';
import {strict as assert} from 'node:assert';
import {readFileSync,readdirSync} from 'node:fs';
import {parseSource,modelText} from '../src/core/sourcemap';
import {validateRevision} from '../src/core/safety';
import {stripLatexComments} from '../src/core/comment';

const parse=(s:string)=>parseSource(s,'file:///journal.tex');
const rev='\\newcommand{\\rev}[1]{\\textcolor{red}{#1}}';
const doc=(s:string,pre='')=>pre+'\r\n\\begin{document}\r\n'+s+'\r\n\\end{document}';
function verifyEdit(s:string){
  const blocks=parse(s),b=blocks.find(x=>x.slots.some(a=>a.text.includes('Exactword')));
  assert.ok(b?.editable,'missing prose range');
  const slot=b.slots.find(a=>a.text.includes('Exactword'))!;
  assert.equal(slot.start+slot.text.indexOf('Exactword'),s.indexOf('Exactword'));
  const change={slotId:slot.id,expectedOldText:'Exactword',replacement:'Improved result'};
  assert.equal(validateRevision(s,b,[change]).result,s.replace('Exactword','Improved result'));
  assert.throws(()=>validateRevision(s,b,[{...change,replacement:'\\input{unsafe}'}]));
  assert.doesNotMatch(modelText(b),/SECRET|https:|\\textcolor|\\cite|12\.34|red!50|\\rev/);
}

test('localized argument extraction never serializes the AST or edits presentation arguments',()=>{
 for(const w of [
  'textcolor[rgb]{0,0,1}{\\emph{Exactword} $x$}',
  'fcolorbox{red!50}{blue}{Exactword}', 'colorbox{red}{Exactword}',
  'href{https://example.org/SECRET}{Exactword}', 'texorpdfstring{Exactword}{SECRET}',
  'makebox[3cm][l]{Exactword}', 'hl{Exactword}', 'sout{Exactword}', 'uline{Exactword}',
  'uwave{Exactword}', 'mbox{Exactword}', 'rev{\\textbf{Exactword}}'
 ])verifyEdit(doc('中文 😀 Our \\'+w+' was 12.34 \\cite{SECRET}. % SECRET\r\nNext line.',rev));
 verifyEdit(doc('\\section{A \\rev{Exactword} title}',rev));
 verifyEdit(doc('\\begin{quotation}\n\\rev{Exactword}\n\\end{quotation}',rev));
});

test('unsupported and ambiguous wrappers stay opaque',()=>{
  for(const definition of [
    '', '% '+rev,rev+'\n'+rev,rev+'\n\\def\\rev#1{bad}',rev+'\n\\renewcommand{\\rev}[1]{bad}',
    '\\iffalse\n'+rev+'\n\\fi','\\begingroup\n'+rev+'\n\\endgroup',
    '\\newcommand{\\outer}{\n'+rev+'\n}',rev.replace('red','\\input{secret}'),
    rev.replace('#1','#1#1'),rev.replace('textcolor','unknown'),rev.replace('[1]','[2]')
  ])assert.ok(!parse(doc('A \\rev{PRIVATE} sentence.',definition)).some(x=>x.editable),definition);
  for(const text of ['\\todo{PRIVATE}','\\textcolor{red}{\\unknown{PRIVATE}}','\\hl[secret]{PRIVATE}',
    '\\begin{mybox}PRIVATE\\end{mybox}','\\textcolor{red}{'+ 'P'.repeat(8300)+'}'])
    assert.ok(parse(doc(text)).every(x=>!x.editable),text.slice(0,30));
  assert.ok(parse(doc('\\begin{quote}PRIVATE\\end{quote}','\\renewenvironment{quote}{}{}')).every(x=>!x.editable));
  assert.ok(parse(doc('\\hl{PRIVATE}','\\renewcommand{\\hl}[1]{\\input{#1}}')).every(x=>!x.editable));
  const b=parse(doc('Read \\footnote{PRIVATE} this.')).find(x=>x.editable)!;
  assert.doesNotMatch(modelText(b),/PRIVATE/);
});

test('journal matrix: local edits, opaque environments and read-only recovery after broken syntax',()=>{
  const dir='tests/fixtures/journal/';
  const names=readdirSync(dir).filter(f=>f.endsWith('.tex'));
  assert.ok(names.length>=7);
  for(const file of names){
    const src=readFileSync(dir+file,'utf8');
    const make=(body:string)=>src.replace('\\begin{document}',()=>rev+'\n\\begin{document}')
      .replace('\\end{document}',()=>'\n\n'+body+'\n\n\\section{BlsTest}\nTailword remains.\n\\end{document}');
    for(const good of ['A \\textcolor{red}{Exactword} today.', 'A \\rev{Exactword} today.',
      '\\begin{quote}\nExactword\n\\end{quote}'])verifyEdit(make(good));
    const unknown=parse(make('\\begin{mybox}[width=3cm]\nPRIVATE\n\\end{mybox}'));
    assert.ok(unknown.some(b=>!b.editable&&b.presentation?.role==='localPreview'&&b.presentation.text==='PRIVATE'));
    assert.ok(unknown.some(b=>b.editable&&b.source.includes('Tailword')));
    for(const bad of ['Cost $x today.', 'This \\emph{is new.', '\\begin{mybox}\nText.', '\\begin{quote}Text.\\end{center}']){
      const s=make(bad),blocks=parse(s);
      assert.ok(blocks.every(b=>!b.editable&&!b.slots.length),file);
      const tail=blocks.find(b=>b.source.includes('Tailword'))!;
      assert.equal(tail.kind,'recovery');
      assert.ok(!tail.source.includes(bad));
      assert.throws(()=>validateRevision(s,tail,[]));
      for(const b of blocks)assert.equal(s.slice(b.start,b.end),b.source);
    }
  }
});

test('recovery keeps comment environments intact, excludes the preamble and reports the cause',()=>{
 const s=doc('Before.\n\nCost $x.\n\n\\begin{comment}\nPRIVATE\n\n\\section{PRIVATE}\n\\end{comment}\n\n\\section{Results}\nTailword.',rev);
 const blocks=parse(s).filter(b=>b.kind==='recovery');
 assert.match(blocks[0].reason!,/数学/);
 assert.doesNotMatch(blocks.map(b=>stripLatexComments(b.source)).join(''),/PRIVATE|newcommand/);
 assert.ok(blocks.at(-1)?.source.includes('Tailword'));
 assert.ok(parse(s.replace('$x','$x$')).some(b=>b.editable&&b.source.includes('Tailword')));
});

test('dynamic names and definitions disable optional wrappers, real comments do not',()=>{
  for(const dynamic of [
    '\\expandafter\\def\\csname textcolor\\endcsname#1#2{ignored}',
    '\\expandafter\\renewcommand\\csname textcolor\\endcsname[2]{ignored}',
    '\\def\\csname textcolor\\endcsname#1#2{ignored}',
    '\\let\\textcolor\\secret', '\\renewcommand{\\textcolor}[2]{ignored}',
    '\\% \\renewcommand{\\textcolor}[2]{ignored}',
    '\\renewcommand% join\n{\\textcolor}[2]{ignored}'
  ]){
    const parsed=parse(doc('Test \\textcolor{red}{PRIVATE} text.\n\nUnrelated prose.',dynamic));
    assert.ok(!parsed.some(b=>b.editable&&modelText(b).includes('PRIVATE')),dynamic);
    assert.ok(parsed.some(b=>b.editable&&b.source.includes('Unrelated prose.')));
  }
  const pre='% \\renewcommand{\\textcolor}[2]{ignored}\r\n% \\csname rev\\endcsname\r\n'+rev+
    '\r\n\\begin{comment}\r\n\\renewcommand{\\rev}[1]{ignored}\r\n\\end{comment}';
  verifyEdit(doc('A \\rev{\\textcolor{red}{Exactword}} claim.',pre));
  verifyEdit(doc('A \\textcolor{red}{Exactword} result.','% \\renewcommand{\\textcolor}[2]{ignored}'));
  verifyEdit(doc('\\begin{quote}\nExactword\n\\end{quote}','% \\renewenvironment{quote}{}{}'));
});

test('181 extra characters near the start cannot exhaust the budget of an unrelated paragraph',()=>{
  const wrapper=(n:number)=>'\\hl{'+ 'a'.repeat(n-5)+'}';
  const paper=(delta:number)=>doc(wrapper(6549+delta)+'\n\n'+(wrapper(6549)+'\n\n').repeat(39)+'A \\textcolor{red}{Exactword} sentence.');
  for(const delta of [0,181]){
    const b=parse(paper(delta)).find(x=>x.source.includes('Exactword'))!;
    assert.equal(b.editable,true);
    assert.deepEqual(b.slots.map(s=>s.text),['A','Exactword','sentence.']);
  }
});

test('both ends of a transparent environment must retain their ordinary meaning',()=>{
 for(const env of ['quote','quotation','verse']){
   for(const def of [
    '\\renewcommand{\\end'+env+'}{\\relax}',
    '\\let\\end'+env+'\\relax',
    '\\def\\end'+env+'{\\relax}',
    '\\RenewCommandCopy{\\end'+env+'}{\\relax}',
    '\\AtEndEnvironment{'+env+'}{\\relax}',
    '\\AddToHook{env/'+env+'/end}{\\relax}',
    '\\expandafter\\def\\csname end'+env+'\\endcsname{\\relax}'
   ]){
    const s=doc('\\begin{'+env+'}PRIVATE\\end{'+env+'}\n\nUnrelated prose.',def);
    const blocks=parse(s);
    assert.ok(!blocks.some(b=>b.editable&&modelText(b).includes('PRIVATE')),def);
    assert.ok(blocks.some(b=>b.editable&&b.source.includes('Unrelated prose.')));
    assert.ok(blocks.every(b=>s.slice(b.start,b.end)===b.source));
   }
   verifyEdit(doc('\\begin{'+env+'}Exactword\\end{'+env+'}','% \\let\\end'+env+'\\relax'));
 }
});

test('wrapper discovery masks genuine literal examples, never treats uncertain executable regions as literal',()=>{
 const sample='\\csname name\\endcsname \\renewcommand{\\textcolor}[2]{ignored} \\let\\endquote\\relax';
 const prose='A \\textcolor{red}{Exactword} claim.';
 for(const literal of [
   '\\verb|'+sample+'|','\\verb*|'+sample+'|','\\lstinline|'+sample+'|',
   '\\begin{verbatim}\r\n'+sample+'\r\n\\end{verbatim}',
   '\\begin{verbatim*}\r\n'+sample+'\r\n\\end{verbatim*}',
   '\\begin{lstlisting}\r\n'+sample+'\r\n\\end{lstlisting}',
   '\\begin{minted}{tex}\r\n'+sample+'\r\n\\end{minted}'
 ]){
   verifyEdit(doc(literal+'\r\n\r\n'+prose));
   verifyEdit(doc(literal+'\r\n\r\n\\begin{quote}Exactword\\end{quote}'));
 }
 for(const [pre,body] of [
   ['\\renewcommand{\\verb}[1]{#1}','\\verb|'+sample+'|'],
   ['\\renewenvironment{verbatim}{}{}','\\begin{verbatim}\n'+sample+'\n\\end{verbatim}'],
   ['\\let\\endverbatim\\relax','\\begin{verbatim}\n'+sample+'\n\\end{verbatim}'],
   ['\\lstset{escapeinside={(*@}{@*)}}','\\begin{lstlisting}\n'+sample+'\n\\end{lstlisting}'],
   ['', '\\begin{lstlisting}[escapeinside={(*@}{@*)}]\n'+sample+'\n\\end{lstlisting}'],
   ['', '\\begin{alltt}\n'+sample+'\n\\end{alltt}'],
   ['', '\\string \\verb|'+sample+'|'],
   ['', '\\def\\verb#1{#1}'],
   ['', '\\verb|unterminated']
 ]){
   const blocks=parse(doc(body+'\n\n'+prose,pre));
   assert.ok(!blocks.some(b=>b.editable&&modelText(b).includes('Exactword')),pre+' '+body);
 }
});

test('precise 33-wrapper budget crossing preserves every untouched block mapping',()=>{
 const first='\\textcolor{red}{UniqueAnchor '+'a'.repeat(7910)+'}';
 const other='\\textcolor{red}{'+'a'.repeat(7923)+'}';
 const s=doc([first,...Array(32).fill(other)].join('\r\n\r\n'));
 const blocks=parse(s), b=blocks.find(b=>b.editable)!;
 const slot=b.slots.find(s=>s.text.includes('UniqueAnchor'))!;
 const replacement='UniqueAnchor'+'a'.repeat(181);
 const result=validateRevision(s,b,[{slotId:slot.id,expectedOldText:'UniqueAnchor',replacement}]).result;
 assert.equal(result,s.replace('UniqueAnchor',replacement));
 const next=parse(result);
 const relative=(b:ReturnType<typeof parse>[number])=>[b.kind,b.rawHash,b.editable,b.slots.map(s=>[s.id,s.start-b.start,s.end-b.start,s.text]),b.atoms.map(a=>[a.id,a.start-b.start,a.end-b.start,a.kind,a.text])];
 assert.equal(blocks.filter(b=>b.editable).length,33);
 assert.equal(next.filter(b=>b.editable).length,33);
 for(const old of blocks.filter(x=>x!==b)){
   const shifted=next.find(n=>n.start===old.start+(old.start>=b.end?181:0));
   assert.ok(shifted);
   assert.deepEqual(relative(shifted),relative(old));
 }
});

test("proven custom islands preserve exact code/ref/default/delimiters and allow ordinary surrounding slots",()=>{
 const pre=String.raw`\newcommand{\statusx}[2][Default label]{\textbf{#1}: #2}
\newcommand{\codeword}[1]{\texttt{#1}}
\newcommand{\refx}[1]{Equation~\ref{#1}}
\def\splittext#1|#2;{\textbf{#1}: #2}
\NewDocumentCommand{\startext}{s m}{\IfBooleanTF{#1}{\textbf{#2}}{\emph{#2}}}`;
 const body=String.raw`The identifier \codeword{private\_identifier} remains unchanged. \statusx{Visible sentence}. \statusx[Explicit phrase]{Further evidence}. \refx{eq:private}. \splittext First phrase|Second sentence; \startext*{Critical result}.`;
 const s=doc(body,pre),b=parse(s).find(b=>b.editable&&b.source.includes("private"))!;
 assert.ok(b);for(const p of [...b.slots,...b.atoms])assert.equal(s.slice(p.start,p.end),p.text);
 const mt=modelText(b);for(const hidden of ["private_identifier","private\\_identifier","eq:private","Default label","\\splittext","\\startext"])assert.ok(!mt.includes(hidden),hidden);
 for(const visible of ["Visible sentence","Explicit phrase","Further evidence","First phrase","Second sentence","Critical result"])assert.ok(mt.includes(visible),visible);
 const slot=b.slots.find(x=>x.text==="Visible sentence")!;
 const r=validateRevision(s,b,[{slotId:slot.id,expectedOldText:slot.text,replacement:"Clear evidence"}]);
 assert.equal(r.result,s.replace("Visible sentence","Clear evidence"));
});
test("conditional text proof only exposes common visible parameters and explicit tested optionals",()=>{
 const pre=String.raw`\NewDocumentCommand{\chooser}{s m m}{\IfBooleanTF{#1}{\textbf{#2}}{\emph{#3}}}
\NewDocumentCommand{\optionaltxt}{m o}{#1\IfValueT{#2}{ (#2)}}
\newcommand{\statusx}[2][Default]{\textbf{#1}: #2}`;
 const s=doc(String.raw`Public text. \chooser*{Branch alpha}{Private branch beta}. \optionaltxt{Visible argument}[Explicit optional]. \statusx{\unknown{opaque secret}}. Outside text.`,pre);
 const b=parse(s).find(b=>b.editable&&b.source.includes("Public text"))!;
 assert.ok(b);const mt=modelText(b);
 for(const v of ["Private branch beta","Branch alpha","opaque secret","Default"])assert.ok(!mt.includes(v),v);
 assert.ok(mt.includes("Public text")&&mt.includes("Visible argument")&&mt.includes("Explicit optional")&&mt.includes("Outside text"));
});
test("finite display-key values only, exact key syntax; unsafe or reassigned key panel never exposes secret value",()=>{
 const pre=String.raw`\ExplSyntaxOn
\keys_define:nn { demo / panel } { title .tl_set:N = \l_demo_title_tl, note .tl_set:N = \l_demo_note_tl }
\NewDocumentCommand{\panel}{m}{\group_begin: \keys_set:nn { demo / panel } {#1} \textbf{\tl_use:N \l_demo_title_tl}:~\tl_use:N \l_demo_note_tl \group_end:}
\ExplSyntaxOff`;
 const source=doc(String.raw`\panel{title={Readable name},note={Visible note {locked group}}}`,pre);
 const b=parse(source).find(b=>b.editable&&b.source.includes("\\panel"))!;
 assert.ok(b);const mt=modelText(b);
 assert.ok(mt.includes("Readable name")&&mt.includes("Visible note"));assert.ok(!mt.includes("title=")&&!mt.includes("locked group"));
 const slot=b.slots.find(x=>x.text==="Readable name")!;
 assert.equal(validateRevision(source,b,[{slotId:slot.id,expectedOldText:slot.text,replacement:"Clear name"}]).result,source.replace("Readable name","Clear name"));
 for(const body of [String.raw`\panel{title={Secret \input{file}},note={Visible}}`,String.raw`\panel{unknown={Secret value},note={Visible}}`]){
  assert.ok(!parse(doc(body,pre)).some(b=>b.editable&&b.slots.some(s=>s.text.includes("Secret"))),body);
 }
 const redefined=pre+"\n"+String.raw`\let\panel\relax`;
 assert.ok(!parse(doc(String.raw`\panel{title={Private text},note={Visible}}`,redefined)).some(b=>b.editable&&b.slots.some(s=>s.text.includes("Private text"))));
});
