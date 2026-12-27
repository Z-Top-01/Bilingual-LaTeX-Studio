import {test} from "node:test";
import assert from "node:assert/strict";
import {scanMacroCompatibility,validateMacroRule,matchingMacroRule,occurrenceAt,previewMacroOccurrence,projectMacroMath,deriveMacroEditTargets,validateMacroArgumentEdit,type MacroRuleSpec} from "../src/core/macroCompatibility";
const doc=(pre:string,body:string)=>pre+"\r\n\\begin{document}\r\n"+body+"\r\n\\end{document}";
function approved(source:string,name:string,spec:MacroRuleSpec,context?:string){
 const scan=scanMacroCompatibility(source,context),candidate=scan.candidates.find(c=>c.name===name)!;
 assert.ok(candidate,name);const rule=validateMacroRule(candidate,spec);
 const raw=scan.occurrences.find(o=>o.name===name)!;assert.ok(raw,name);
 const occ=occurrenceAt(scan,raw.start,rule)!;assert.ok(occ);
 return {scan,candidate,rule,occ};
}
test("literal declarations, optional defaults and multiargument math, exact source slices",()=>{
 const s=doc("\\newcommand{\\pair}[3][x]{\\frac{#1+#2}{#3}}","$\\pair{a}{b}+\\pair[y]{c}{d}$");
 const {scan,candidate,rule,occ}=approved(s,"pair",{category:"math",requiredArgs:2,optionalDefault:"x",mathTemplate:"\\frac{#1+#2}{#3}"});
 assert.equal(candidate.suggestedMathTemplate,"\\frac{#1+#2}{#3}");
 assert.deepEqual(occ.args,["x","a","b"]);assert.equal(occ.argRanges?.[0].explicit,false);
 assert.equal(s.slice(occ.start,occ.end),occ.source);
 assert.equal(projectMacroMath("\\pair{a}{b}+\\pair[y]{c}{d}",scan,[rule]),"{\\frac{{x}+{a}}{{b}}}+{\\frac{{y}+{c}}{{d}}}");
 assert.equal(deriveMacroEditTargets(scan,occ,rule).length,2);
 const second=occurrenceAt(scan,scan.occurrences.filter(o=>o.name==="pair")[1].start,rule)!;
 const target=deriveMacroEditTargets(scan,second,rule)[0];
 assert.equal(target.argumentIndex,1);assert.equal(validateMacroArgumentEdit(s,undefined,target,"z").result,s.replace("\\pair[y]","\\pair[z]"));
});
test("undefined preview must be explicitly signed and cannot authorize writeback",()=>{
 const s=doc("","A $\\custom{x}{y}$.");
 const {scan,candidate,rule,occ}=approved(s,"custom",{category:"math",requiredArgs:2,mathTemplate:"\\frac{#1}{#2}"});
 assert.equal(candidate.defined,false);assert.deepEqual(occ.args,["x","y"]);
 assert.equal(projectMacroMath(occ.source,scan,[rule]),"{\\frac{{x}}{{y}}}");
 assert.deepEqual(deriveMacroEditTargets(scan,occ,rule),[]);
 const next=scanMacroCompatibility(doc("\\newcommand{\\custom}[2]{\\frac{#1}{#2}}","$\\custom{x}{y}$")).candidates.find(c=>c.name==="custom")!;
 assert.equal(matchingMacroRule(next,rule),false);
});
test("literal text-format args can be independently edited without altering wrappers or comments",()=>{
 const s=doc("\\newcommand{\\note}[2]{\\textbf{#1} \\emph{#2}}","\\note{First word}{Other word} % PRIVATE\r\n\\note{First word}{Other word}");
 const {scan,candidate,rule,occ}=approved(s,"note",{category:"text-format",requiredArgs:2,textArgs:[1,2]});
 assert.deepEqual(candidate.suggestedTextArgs,[1,2]);
 assert.deepEqual(previewMacroOccurrence(occ,rule).textArgs,["First word","Other word"]);
 const second=occurrenceAt(scan,scan.occurrences.filter(o=>o.name==="note")[1].start,rule)!;
 const target=deriveMacroEditTargets(scan,second,rule)[0];
 const next=validateMacroArgumentEdit(s,undefined,target,"Revised word");
 assert.equal(next.result,s.slice(0,target.start)+"Revised word"+s.slice(target.end));
 assert.equal(next.edits.length,1);assert.ok(next.result.includes("% PRIVATE"));
 assert.throws(()=>validateMacroArgumentEdit(s+" ",undefined,target,"Revised word"),/Stale/);
 assert.throws(()=>validateMacroArgumentEdit(s,undefined,{...target,start:target.start+1},"Revised word"));
 for(const bad of ["Number 42","\\label{x}","$x$","Escape}","% note","https://x"])assert.throws(()=>validateMacroArgumentEdit(s,undefined,target,bad));
});
test("inner editable macro has exact patch, outer shell remains unchanged",()=>{
 const pre="\\newcommand{\\outer}[1]{\\boldsymbol{#1}}\n\\newcommand{\\inner}[1]{\\mathbf{#1}}";
 const s=doc(pre,"$\\outer{\\inner{x}}+\\inner{x}$ \\label{key}");
 const outer=approved(s,"outer",{category:"math",requiredArgs:1,mathTemplate:"\\boldsymbol{#1}"});
 const inner=approved(s,"inner",{category:"math",requiredArgs:1,mathTemplate:"\\mathbf{#1}"});
 assert.deepEqual(deriveMacroEditTargets(outer.scan,outer.occ,outer.rule),[]);
 const target=deriveMacroEditTargets(inner.scan,inner.occ,inner.rule)[0];assert.ok(target);
 const edited=validateMacroArgumentEdit(s,undefined,target,"y+2");
 assert.equal(edited.result,s.replace("\\outer{\\inner{x}}","\\outer{\\inner{y+2}}"));
 assert.equal(projectMacroMath("\\outer{\\inner{x}}",inner.scan,[outer.rule,inner.rule]),"{\\boldsymbol{{{\\mathbf{{x}}}}}}");
});
test("comments, literal examples, ambiguity, dynamic definitions, no guessed semantics",()=>{
 const good=doc("\\newcommand{\\fmt}[1]{\\mathbf{#1}}","% \\fake{Hidden}\r\n\\begin{verbatim}\r\n\\fake{Hidden} \\renewcommand{\\fmt}[1]{ignored}\r\n\\end{verbatim}\r\n$\\fmt{x}$");
 const {scan,candidate}=approved(good,"fmt",{category:"math",requiredArgs:1,mathTemplate:"\\mathbf{#1}"});
 assert.equal(candidate.ambiguous,false);assert.ok(!scan.candidates.some(c=>c.name==="fake"));
 for(const pre of [
 "\\newcommand{\\fmt}[1]{\\mathbf{#1}}\n\\renewcommand{\\fmt}[1]{#1}",
 "\\iftrue\n\\newcommand{\\fmt}[1]{\\mathbf{#1}}\n\\fi",
 "\\newcommand{\\fmt}[1]{\\input{#1}}",
 "\\newcommand{\\fmt}[1]{\\fmt{#1}}",
 "\\newcommand{\\fmt}[1]{\\mathbf{#1}}\n\\renewcommand{\\mathbf}[1]{#1}",
 "\\newcommand{\\fmt}[1]{\\mathbf{#1}}\n\\expandafter\\def\\csname fmt\\endcsname#1{#1}"
 ]){
  const c=scanMacroCompatibility(doc(pre,"$\\fmt{x}$")).candidates.find(c=>c.name==="fmt")!;
  assert.ok(c.ambiguous,pre);assert.throws(()=>validateMacroRule(c,{category:"math",requiredArgs:1,mathTemplate:"\\mathbf{#1}"}));
 }
});
test("unsafe rule templates, invalid signatures, incomplete explicit args, exact context",()=>{
 const s=doc("","$\\custom{x}$");
 for(const template of ["\\input{#1}","\\href{a}{#1}","\\unknown{#1}","\\mathbf{#2}","\\mathbf{#1","\\frac{#1}{x}^"]){
  assert.throws(()=>approved(s,"custom",{category:"math",requiredArgs:1,mathTemplate:template}),template);
 }
 const context=doc("\\newcommand{\\custom}[1]{\\mathbf{#1}}","");
 const x=approved("A $\\custom{x}$.", "custom",{category:"math",requiredArgs:1,mathTemplate:"\\mathbf{#1}"},context);
 assert.equal(x.candidate.defined,true);const target=deriveMacroEditTargets(x.scan,x.occ,x.rule)[0];assert.ok(target);
 assert.equal(validateMacroArgumentEdit(x.scan.text,context,target,"y").result,"A $\\custom{y}$.");
 assert.throws(()=>validateMacroArgumentEdit(x.scan.text,context.replace("mathbf","mathsf"),target,"y"));
});
test("explicit layout and structure are local previews, malformed arguments cannot hide",()=>{
 const s=doc("","A \\custom{hello} B.");
 const x=approved(s,"custom",{category:"layout",requiredArgs:1});
 assert.equal(previewMacroOccurrence(x.occ,x.rule).kind,"hidden");
 assert.equal(x.occ.source,"\\custom{hello}");
 assert.throws(()=>approved(doc("","\\custom"),"custom",{category:"layout",requiredArgs:1}));
 assert.deepEqual(deriveMacroEditTargets(x.scan,x.occ,x.rule),[]);
});

test("combined project context consumes local declaration copies by multiset, never hides true duplicates",()=>{
 const pre="\\newcommand{\\fmt}[1]{\\mathbf{#1}}";
 const root=doc(pre,"$\\fmt{x}$"),child="$\\fmt{y}$";
 const context=root+"\n"+child;
 const r=approved(root,"fmt",{category:"math",requiredArgs:1,mathTemplate:"\\mathbf{#1}"},context);
 assert.equal(r.candidate.ambiguous,false);assert.ok(deriveMacroEditTargets(r.scan,r.occ,r.rule).length);
 const c=approved(child,"fmt",{category:"math",requiredArgs:1,mathTemplate:"\\mathbf{#1}"},context);
 assert.equal(c.candidate.ambiguous,false);
 const duplicate=scanMacroCompatibility(root,pre+"\n"+pre+"\n\\begin{document}\n$\\fmt{x}$\n\\end{document}").candidates.find(x=>x.name==="fmt")!;
 assert.equal(duplicate.ambiguous,true);
 const conflict=scanMacroCompatibility(root,doc(pre.replace("mathbf","mathsf"),"")).candidates.find(x=>x.name==="fmt")!;
 assert.equal(conflict.ambiguous,true);
 const missing=scanMacroCompatibility(root,doc("","")).candidates.find(x=>x.name==="fmt")!;
 assert.equal(missing.ambiguous,true);
});
test("undefined fingerprints are explicit signature shaped, not argument content",()=>{
 const s=doc("","$\\custom[a]{x}$"),spec={category:"math" as const,requiredArgs:1,optionalDefault:"z",mathTemplate:"\\frac{#1}{#2}"};
 const x=approved(s,"custom",spec);
 const same=scanMacroCompatibility(s.replace("[a]{x}","[b]{y}")).candidates.find(c=>c.name==="custom")!;
 assert.equal(matchingMacroRule(same,x.rule),true);
 for(const replacement of ["{x}","[a]{x}{y}","[a]x","[a]{x}+\\custom{x}"]){
  const changed=scanMacroCompatibility(s.replace("[a]{x}",replacement)).candidates.find(c=>c.name==="custom")!;
  assert.equal(matchingMacroRule(changed,x.rule),false,replacement);
 }
 assert.equal(projectMacroMath("\\custom[a]x",x.scan,[x.rule]),"\\custom[a]x");
 assert.equal(projectMacroMath("\\custom[a]{x}{y}",x.scan,[x.rule]),"\\custom[a]{x}{y}");
 assert.equal(projectMacroMath("\\custom{y}",x.scan,[x.rule]),"\\custom{y}");
 assert.equal(projectMacroMath("\\custom[b]{y}",x.scan,[x.rule]),"{\\frac{{b}}{{y}}}");
 assert.throws(()=>validateMacroRule(x.candidate,{...spec,requiredArgs:2}));
});
test("zero literal text/inert layout are suggestions and never editable arguments",()=>{
 const s=doc("\\newcommand{\\note}{Static label}\n\\newcommand{\\blank}{}","\\note \\blank");
 const n=approved(s,"note",{category:"text",requiredArgs:0,textArgs:[],label:"Static label"});
 assert.equal(n.candidate.suggestedLabel,"Static label");assert.equal(previewMacroOccurrence(n.occ,n.rule).text,"Static label");
 assert.deepEqual(deriveMacroEditTargets(n.scan,n.occ,n.rule),[]);
 const b=approved(s,"blank",{category:"layout",requiredArgs:0});assert.equal(b.candidate.suggestedCategory,"layout");
 assert.equal(previewMacroOccurrence(b.occ,b.rule).kind,"hidden");
});
test("writeback math proof covers each editable argument independently; unsafe current source is readonly",()=>{
 const s=doc("\\newcommand{\\mix}[2]{\\mathbf{#1}#2}","$\\mix{x}{y}$");
 const x=approved(s,"mix",{category:"math",requiredArgs:2,mathTemplate:"\\mathbf{#1}#2"});
 assert.deepEqual(deriveMacroEditTargets(x.scan,x.occ,x.rule).map(t=>t.argumentIndex),[1]);
 const t=deriveMacroEditTargets(x.scan,x.occ,x.rule)[0];
 assert.throws(()=>validateMacroArgumentEdit(s,undefined,t,"x^"));
 assert.throws(()=>validateMacroArgumentEdit(s,undefined,t,"\\input{x}"));
 const y=approved(doc("\\newcommand{\\note}[1]{\\textbf{#1}}","\\note{Data 42}"),"note",{category:"text-format",requiredArgs:1,textArgs:[1]});
 assert.deepEqual(deriveMacroEditTargets(y.scan,y.occ,y.rule),[]);
});


test("zero text label omits textArgs safely; indexed lookups still reject fabricated positions",()=>{
 const s=doc("\\newcommand{\\note}{Static label}","\\note / \\note");
 const x=approved(s,"note",{category:"text",requiredArgs:0,label:"Static label"});
 assert.deepEqual(x.rule.textArgs,[]);
 assert.equal(previewMacroOccurrence(x.occ,x.rule).text,"Static label");
 assert.throws(()=>validateMacroRule(x.candidate,{category:"text",requiredArgs:0,label:" "}));
 assert.throws(()=>validateMacroRule(x.candidate,{category:"text-format",requiredArgs:0,label:"Static label"}));
 const y=approved(doc("\\newcommand{\\fmt}[1]{\\textbf{#1}}","\\fmt{hello}"),"fmt",{category:"text",requiredArgs:1,textArgs:[1]});
 assert.throws(()=>validateMacroRule(y.candidate,{category:"text",requiredArgs:1,label:"Label"}));
 assert.equal(occurrenceAt(x.scan,x.occ.start+1,x.rule),undefined);
 const other=x.scan.occurrences.filter(o=>o.name==="note")[1];
 assert.equal(occurrenceAt(x.scan,other.start,x.rule)?.source,"\\note");
});


test("literal arithmetic parameters gain authority only inside exact canonical math ranges",()=>{
 const pre="\\newcommand{\\four}[4]{#1+#2+#3+#4}";
 const spec={category:"math" as const,requiredArgs:4,mathTemplate:"#1+#2+#3+#4"};
 for(const body of [
  "$\\four{a}{b}{c}{d}$",
  "\\[\\four{a}{b}{c}{d}\\]",
  "\\begin{equation}\\four{a}{b}{c}{d}\\label{eq:one}\\end{equation}",
  "$\\boldsymbol{\\four{a}{b}{c}{d}}$"
 ]){
  const s=doc(pre,body),x=approved(s,"four",spec),ts=deriveMacroEditTargets(x.scan,x.occ,x.rule);
  assert.deepEqual(ts.map(t=>t.argumentIndex),[1,2,3,4],body);
  const edited=validateMacroArgumentEdit(s,undefined,ts[2],"z+2");
  assert.equal(edited.result,s.replace("{a}{b}{c}{d}","{a}{b}{z+2}{d}"));
 }
 for(const body of ["The \\four{a}{b}{c}{d} text.","$\\text{\\four{a}{b}{c}{d}}$","\\[x\\tag{\\four{a}{b}{c}{d}}\\]","\\[x\\label{\\four{a}{b}{c}{d}}\\]"]){
  const x=approved(doc(pre,body),"four",spec);
  assert.deepEqual(deriveMacroEditTargets(x.scan,x.occ,x.rule),[],body);
 }
 const other=approved(doc("\\newcommand{\\dup}[2]{#1+#1+#2}","$\\dup{x}{y}$"),"dup",{category:"math",requiredArgs:2,mathTemplate:"#1+#1+#2"});
 assert.deepEqual(deriveMacroEditTargets(other.scan,other.occ,other.rule),[]);
 const optional=approved(doc("\\newcommand{\\pair}[2][a]{#1+#2}","$\\pair[x]{y}+\\pair{z}$"),"pair",{category:"math",requiredArgs:1,optionalDefault:"a",mathTemplate:"#1+#2"});
 assert.deepEqual(deriveMacroEditTargets(optional.scan,optional.occ,optional.rule).map(t=>t.argumentIndex),[1,2]);
 const second=occurrenceAt(optional.scan,optional.scan.occurrences.filter(o=>o.name==="pair")[1].start,optional.rule)!;
 assert.deepEqual(deriveMacroEditTargets(optional.scan,second,optional.rule).map(t=>t.argumentIndex),[2]);
});
test("explicit structure label prefixes literal raw occurrence without authorizing edits",()=>{
 const x=approved(doc("","\\panel{literal}"),"panel",{category:"structure",requiredArgs:1,label:"Panel"});
 assert.equal(previewMacroOccurrence(x.occ,x.rule).text,"Panel\n\\panel{literal}");
 assert.deepEqual(deriveMacroEditTargets(x.scan,x.occ,x.rule),[]);
});

import {autoMacroPreview} from "../src/core/macroCompatibility";
import {parseSource,verbatimLiteral,modelText} from "../src/core/sourcemap";
test("rich static text wrapper splits exact Chinese prose and projected nested math without granting argument authority",()=>{
 const pre=String.raw`\newcommand{\ve}[1]{\boldsymbol{#1}}
\newcommand{\termx}[1]{\textbf{#1}}
\newcommand{\inner}[1]{\textit{#1}}`;
 const body=String.raw`Before. \termx{中文文字 \inner{neutral text} $\dot{\ve{x}}_{i,j}$。} After.

Literal \verb|\ve| and \verb*+\notDeclared+.`;
 const source=doc(pre,body),scan=scanMacroCompatibility(source);
 const occ=scan.occurrences.find(o=>o.name==="termx")!,p=autoMacroPreview(scan,occ)!;
 assert.equal(p.kind,"structure");assert.deepEqual(p.segments?.map(s=>s.kind),["text","text","text","math","text"]);
 assert.ok(p.segments?.every(s=>s.argumentIndex===undefined&&Number.isInteger(s.sourceStart)&&Number.isInteger(s.sourceEnd)));
 const math=p.segments!.find(s=>s.kind==="math")!;assert.match(math.text,/\\boldsymbol/);assert.doesNotMatch(math.text,/\\ve\b/);
 assert.equal(source.slice(math.sourceStart,math.sourceEnd),String.raw`$\dot{\ve{x}}_{i,j}$`);
 assert.ok(p.segments?.some(s=>s.text==="neutral text"&&s.format==="italic"));
 const rule=validateMacroRule(scan.candidates.find(c=>c.name==="termx")!,{category:"text-format",requiredArgs:1,textArgs:[1]});
 assert.deepEqual(deriveMacroEditTargets(scan,occ,rule),[]);
 const blocks=parseSource(source,"file:///neutral.tex");
 const block=blocks.find(b=>b.editable&&b.source.includes("\\termx{"))!;
 assert.ok(block.atoms.some(a=>a.kind==="math"&&a.text===source.slice(math.sourceStart,math.sourceEnd)));
 assert.ok(modelText(block).includes("[[LOCK_"));
 assert.ok(!scan.occurrences.some(o=>o.name==="notDeclared"));
 assert.equal(scan.occurrences.filter(o=>o.name==="ve").length,1);
 const verbs=blocks.flatMap(b=>b.atoms.filter(a=>a.kind==="verbatim"));
 assert.deepEqual(verbs.map(a=>verbatimLiteral(a.text)),["\\ve","\\notDeclared"]);
 assert.equal(verbatimLiteral(String.raw`\verb|x| trailing`),undefined);
});
test("rich display fails closed for unsafe controls and redefined nested formatter",()=>{
 for(const [pre,arg] of [
  ["",String.raw`safe \input{file}`],
  ["",String.raw`safe $\unknown{x}$`],
  [String.raw`\renewcommand{\textit}[1]{\input{#1}}`,String.raw`safe \textit{x}`]
 ]){
  const s=doc(String.raw`\newcommand{\termx}[1]{\textbf{#1}}`+"\n"+pre,String.raw`\termx{`+arg+"}"),scan=scanMacroCompatibility(s);
  const o=scan.occurrences.find(o=>o.name==="termx")!;assert.ok(o);assert.equal(autoMacroPreview(scan,o),undefined);
 }
});
