import {test} from "node:test";
import assert from "node:assert/strict";
import { parseCompiledReferences,MAX_AUX_BYTES } from "../src/core/references";

test("fresh aux literal labels and natbib citations resolve without evaluating TeX",()=>{
 const t=String.raw`\relax
\newlabel{sec:intro}{{2}{1}{Some text}{section.2}{}}
\newlabel{eq:bound}{{3.1}{5}{}{equation.3.1}{}}
\newlabel{app:extra}{{A.2}{10}{}{appendix.A}{}}
\bibcite{example}{{12}{2025}{{Authors}}{{Authors}}}
\bibcite{another}{3}
\@input{private.aux}
\newlabel{bad}{{\write18{evil}}{1}}
\newlabel{conflict}{{5}{1}}
\newlabel{conflict}{{6}{2}}
\newlabel{bad@cref}{{7}{2}}
`;
 const r=parseCompiledReferences(t);
 assert.deepEqual({...r.labels},{"sec:intro":"2","eq:bound":"3.1","app:extra":"A.2"});
 assert.deepEqual({...r.citations},{example:"12",another:"3"});
});
test("oversized or nonliteral aux is ignored, prototype keys are data only",()=>{
 const r=parseCompiledReferences(String.raw`\newlabel{__proto__}{{1}{2}}
\newlabel{weird}{{<img>}{2}}
\bibcite{bad}{{\danger}{1}}`);
 assert.equal(Object.getPrototypeOf(r.labels),null);assert.equal(r.labels.__proto__,"1");
 assert.equal(r.labels.weird,undefined);assert.equal(r.citations.bad,undefined);
 assert.equal(Object.keys(parseCompiledReferences("a".repeat(MAX_AUX_BYTES+1)).labels).length,0);
});