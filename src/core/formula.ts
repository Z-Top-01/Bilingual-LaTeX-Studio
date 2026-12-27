import { projectDisplayMacros, oneArgMathTemplate, type DisplayMacros } from "./macros";
import { hasLatexComments } from "./comment";
import { hashText, parseSource, type SourceBlock, type EditSlot, type ProtectedAtom } from "./sourcemap";
import type { ValidatedRevision } from "./safety";

/** Explicit formula editing never relaxes prose editing's protected math atoms. */
export interface FormulaTarget { id:string; tex:string; display:boolean }
type Form = "inline" | "display" | "equation" | "align";
interface Delimited { bodyStart:number; bodyEnd:number; form:Form; display:boolean }
interface Located extends FormulaTarget { start:number; end:number; atomStart:number; atomEnd:number; form:Form; signature:string[] }
type Cmd={name:string;end:number;word:boolean};
const MAX_TEX=16_384, MAX_DEPTH=64;
const words=(s:string)=>new Set(s.split(" "));
const NO_ARG=words("rm alpha beta gamma delta epsilon varepsilon zeta eta theta vartheta iota kappa varkappa lambda mu nu xi omicron pi varpi rho varrho sigma varsigma tau upsilon phi varphi chi psi omega Gamma Delta Theta Lambda Xi Pi Sigma Upsilon Phi Psi Omega aleph ell hbar imath jmath partial nabla infty emptyset varnothing sum prod coprod int iint iiint oint oiint lim limsup liminf min max sup inf arg det dim ker deg hom gcd Pr log ln exp sin cos tan cot sec csc arcsin arccos arctan sinh cosh tanh coth cdot times div pm mp ast star circ bullet otimes oplus odot oslash cap cup bigcap bigcup setminus wedge vee land lor neg lnot forall exists nexists top bot perp parallel mid nmid le leq ge geq ne neq equiv approx simeq sim cong propto asymp ll gg prec preceq succ succeq in notin ni subset subseteq supset supseteq nsubseteq nsupseteq models vdash dashv therefore because to gets mapsto longmapsto rightarrow leftarrow leftrightarrow longrightarrow longleftarrow longleftrightarrow Rightarrow Leftarrow Leftrightarrow Longrightarrow Longleftarrow Longleftrightarrow uparrow downarrow updownarrow Uparrow Downarrow Updownarrow nearrow searrow nwarrow swarrow hookrightarrow hookleftarrow langle rangle lvert rvert lVert rVert vert Vert lbrace rbrace lfloor rfloor lceil rceil backslash dots ldots cdots vdots ddots dotsb dotsc dotsi dotsm dotso quad qquad enspace thinspace negthinspace displaystyle textstyle scriptstyle scriptscriptstyle limits nolimits smile frown triangle square Box Diamond prime angle measuredangle Re Im S checkmark bmod");
const ONE_ARG=words("mathrm mathbf mathit mathsf mathtt mathcal mathbb mathfrak mathscr mathnormal boldsymbol bm text textnormal textrm textsf texttt textbf textit textup textsl textsc emph operatorname operatorname* mathop mathbin mathrel mathord mathopen mathclose mathpunct mathinner bar overline underline overbrace underbrace overrightarrow overleftarrow overleftrightarrow underrightarrow underleftarrow underleftrightarrow hat widehat tilde widetilde vec dot ddot dddot ddddot check breve acute grave mathring phantom hphantom vphantom boxed cancel bcancel xcancel pmod substack");
const TWO_ARG=words("frac dfrac tfrac cfrac binom dbinom tbinom overset underset stackrel cancelto");
const SCALED_DELIM=words("big Big bigg Bigg bigl bigr bigm Bigl Bigr Bigm biggl biggr biggm Biggl Biggr Biggm");
const DELIM_CMDS=words("langle rangle lvert rvert lVert rVert vert Vert lbrace rbrace lfloor rfloor lceil rceil backslash uparrow downarrow updownarrow Uparrow Downarrow Updownarrow");
const SYMBOL_CMDS=new Set(["{","}","|","%", "$","#","_","&",",",";",":","!"," ","/","-"]);
const SUFFIX_ONE=words("label ref eqref pageref autoref cref Cref cite citep citet citealp citeauthor citeyear citeyearpar tag tag*");
const SUFFIX_ZERO=words("notag nonumber");
const FORBIDDEN_CONTROLS=/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F-\u009F\u2028\u2029\uFEFF\p{Cf}\p{Cs}]/u;
function fail(s:string):never{throw new Error("Unsafe formula edit: "+s);}
function ws(t:string,i:number):number{while(i<t.length&&/[ \t\r\n]/.test(t[i]))i++;return i;}
function command(t:string,i:number):Cmd|undefined{
  if(t[i]!=="\\"||i+1>=t.length)return undefined;
  if(/[A-Za-z@]/.test(t[i+1])){let j=i+2;while(j<t.length&&/[A-Za-z@]/.test(t[j]))j++;if(t[j]==="*")j++;return {name:t.slice(i+1,j),end:j,word:true};}
  return {name:t[i+1],end:i+2,word:false};
}
function groupEnd(t:string,i:number,open="{",close="}"):number|undefined{
  if(t[i]!==open)return undefined;
  let depth=1;
  for(let j=i+1;j<t.length;){
    if(t[j]==="\\"){const c=command(t,j);if(!c)return undefined;j=c.end;continue;}
    if(t[j]==="%"||t[j]==="$"||t.startsWith("^^",j))return undefined;
    if(open==="["&&t[j]==="{"){const e=groupEnd(t,j);if(e===undefined)return undefined;j=e;continue;}
    if(t[j]===open&&++depth>MAX_DEPTH)return undefined;
    if(t[j]===close&&--depth===0)return j+1;
    j++;
  }return undefined;
}
function trimBounds(t:string,start:number,end:number):{start:number;end:number}{
  while(start<end&&/[ \t\r\n]/.test(t[start]))start++;
  while(end>start&&/[ \t\r\n]/.test(t[end-1]))end--;
  return {start,end};
}
function splitDelimiters(raw:string):Delimited|undefined{
  const pairs:Array<[string,string,Form,boolean]>=[["$$","$$","display",true],["\\[","\\]","display",true],["\\(","\\)","inline",false],["$","$","inline",false]];
  for(const [open,close,form,display] of pairs)if(raw.startsWith(open)){
    if(!raw.endsWith(close)||raw.length<=open.length+close.length)return undefined;
    return {bodyStart:open.length,bodyEnd:raw.length-close.length,form,display};
  }
  const m=/^\\begin[ \t\r\n]*\{(equation\*?|align\*?|gather\*?|multline\*?|flalign\*?|eqnarray\*?|displaymath|math)\}/u.exec(raw);
  if(!m)return undefined;
  const env=m[1];
  const closing=new RegExp("\\\\end[ \\t\\r\\n]*\\{"+env.replace(/\*/g,"\\*")+"\\}$","u").exec(raw);
  if(!closing||closing.index<m[0].length)return undefined;
  return {bodyStart:m[0].length,bodyEnd:closing.index,form:/^(align|flalign|eqnarray|gather|multline)/.test(env)?"align":env==="math"?"inline":"equation",display:env!=="math"};
}
function consumeComment(t:string,i:number):number{
  let j=i+1;while(j<t.length&&t[j]!=="\r"&&t[j]!=="\n")j++;
  if(t[j]==="\r")j++;if(t[j]==="\n")j++;return j;
}
function suffixCommandEnd(t:string,i:number):number|undefined{
  const c=command(t,i);if(!c||!c.word)return undefined;
  if(SUFFIX_ZERO.has(c.name))return c.end;
  if(!SUFFIX_ONE.has(c.name))return undefined;
  let j=ws(t,c.end);
  while(t[j]==="["){
    const e=groupEnd(t,j,"[","]");if(e===undefined||!/^[-\p{L}\p{N}\p{M} .,:;/?+()]*$/u.test(t.slice(j+1,e-1)))return undefined;
    j=ws(t,e);
  }
  const end=groupEnd(t,j);if(end===undefined)return undefined;
  if(!/^[-\p{L}\p{N}\p{M} .,:;/+_()*]+$/u.test(t.slice(j+1,end-1)))return undefined;
  return end;
}
function isSuffixOnly(t:string,start:number):boolean{
  for(let i=ws(t,start);i<t.length;i=ws(t,i)){
    if(t[i]==="%"){i=consumeComment(t,i);continue;}
    const e=suffixCommandEnd(t,i);if(e===undefined)return false;i=e;
  }
  return true;
}
function kernelBounds(body:string):{start:number;end:number}|undefined{
  // An interspersed protected token may be part of the expression. Do not make that
  // expression editable unless the protected material is exclusively a fixed suffix.
  let depth=0;
  for(let i=0;i<body.length;){
    if(body[i]==="%"){
      if(depth!==0||!isSuffixOnly(body,i))return undefined;
      return trimBounds(body,0,i);
    }
    if(body[i]==="\\"){
      const c=command(body,i);if(!c)return undefined;
      if(c.word&&(SUFFIX_ONE.has(c.name)||SUFFIX_ZERO.has(c.name))){
        if(depth!==0||!isSuffixOnly(body,i))return undefined;
        return trimBounds(body,0,i);
      }
      i=c.end;continue;
    }
    if(body[i]==="{")depth++;
    if(body[i]==="}"&&--depth<0)return undefined;
    i++;
  }
  return depth===0?trimBounds(body,0,body.length):undefined;
}
function delimiterEnd(t:string,i:number):number|undefined{
  const j=ws(t,i);if(j>=t.length)return undefined;
  if("().[]|<>".includes(t[j]))return j+1;
  const c=command(t,j);
  if(c&&(DELIM_CMDS.has(c.name)||(!c.word&&["{","}","|"].includes(c.name))))return c.end;
  return undefined;
}
function requiredGroups(t:string,start:number,n:number,option=false):boolean{
  let j=ws(t,start);
  if(option&&t[j]==="["){const e=groupEnd(t,j,"[","]");if(e===undefined)return false;j=ws(t,e);}
  for(let k=0;k<n;k++){
    if(t[j]!=="{")return false;
    const e=groupEnd(t,j);if(e===undefined)return false;j=ws(t,e);
  }
  return true;
}
/** Strict supported math subset, not arbitrary TeX. Alignment separators and row-break options
 * are fixed structural tokens even when the expression around them changes. */
function mathSignature(tex:string,form:Form,macros?:DisplayMacros):string[]|undefined{
  if(typeof tex!=="string"||!tex.length||tex.length>MAX_TEX||tex.trim()!==tex||FORBIDDEN_CONTROLS.test(tex)||tex.includes("^^")||/\r(?!\n)/u.test(tex)||/\n[ \t\r]*\n/u.test(tex)||form==="inline"&&/[\r\n]/.test(tex))return undefined;
  const structure:string[]=[];let depth=0,substantive=false;const lefts:number[]=[];
  const envs:{name:string;depth:number;leftCount:number}[]=[];
  const innerEnvs=new Set(["aligned","gathered","split","cases","matrix","pmatrix","bmatrix","Bmatrix","vmatrix","Vmatrix","smallmatrix"]);
  const alignmentAllowed=()=>{const e=envs.at(-1);return e?depth===e.depth&&lefts.length===e.leftCount:form==="align"&&depth===0&&lefts.length===0;};
  for(let i=0;i<tex.length;){
    const ch=tex[i];
    if(ch==="\\"){
      const c=command(tex,i);if(!c)return undefined;
      if(!c.word){
        if(c.name==="\\"){
          if(!alignmentAllowed())return undefined;
          let end=c.end;const j=ws(tex,end);
          if(tex[j]==="["){
            const e=groupEnd(tex,j,"[","]");
            if(e===undefined||!/^[-+]?(?:\d+(?:\.\d+)?|\.\d+)\s*(?:pt|em|ex|mm|cm|in|mu|bp|pc|sp|dd|cc)$/u.test(tex.slice(j+1,e-1).trim()))return undefined;
            end=e;
          }
          structure.push(tex.slice(i,end));i=end;continue;
        }
        if(!SYMBOL_CMDS.has(c.name))return undefined;
        substantive=true;i=c.end;continue;
      }
      if(c.name==="begin"||c.name==="end"){
        const m=/^[ \t]*\{([A-Za-z]+)\}/u.exec(tex.slice(c.end));
        if(!m||!innerEnvs.has(m[1]))return undefined;
        let end=c.end+m[0].length;
        if(c.name==="begin"){
          if(envs.length>=16)return undefined;
          if(m[1]==="aligned"||m[1]==="gathered"){
            const j=ws(tex,end);if(tex[j]==="["){const opt=/^\[[tbc]\]/u.exec(tex.slice(j));if(!opt)return undefined;end=j+opt[0].length;}
          }
          envs.push({name:m[1],depth,leftCount:lefts.length});
        }else{const old=envs.pop();if(!old||old.name!==m[1]||old.depth!==depth||old.leftCount!==lefts.length)return undefined;}
        structure.push(tex.slice(i,end));i=end;continue;
      }
      if(c.name==="left"||c.name==="middle"||c.name==="right"||SCALED_DELIM.has(c.name)){
        const end=delimiterEnd(tex,c.end);if(end===undefined)return undefined;
        if(c.name==="left")lefts.push(depth);
        else if(c.name==="right"){if(lefts.pop()!==depth)return undefined;}
        else if(c.name==="middle"&&lefts.at(-1)!==depth)return undefined;
        if(lefts.length>MAX_DEPTH)return undefined;
        substantive=true;i=end;continue;
      }
      if(c.name==="not"){const n=ws(tex,c.end);if(n>=tex.length||/[}_^&#%$]/.test(tex[n]))return undefined;}
      else if(c.name==="sqrt"){if(!requiredGroups(tex,c.end,1,true))return undefined;}
      else if(ONE_ARG.has(c.name)){if(!requiredGroups(tex,c.end,1))return undefined;}
      else if(TWO_ARG.has(c.name)){if(!requiredGroups(tex,c.end,2))return undefined;}
      else if(oneArgMathTemplate(macros,c.name)!==undefined){
        // The declaration is a validated static mathematical template. Keep
        // the original invocation and validate its braced argument below.
        if(!requiredGroups(tex,c.end,1))return undefined;
      }
      else if(!NO_ARG.has(c.name)){
        const raw="\\"+c.name,projected=projectDisplayMacros(raw,macros,true);
        if(projected===raw||!mathSignature(projected,"inline"))return undefined;
      }
      substantive=true;i=c.end;continue;
    }
    if(ch==="$"||ch==="%"||ch==="#"||ch.charCodeAt(0)===96)return undefined;
    if(ch==="{"){if(++depth>MAX_DEPTH)return undefined;i++;continue;}
    if(ch==="}"){if(lefts.at(-1)===depth||--depth<0)return undefined;i++;continue;}
    if(ch==="&"){
      if(!alignmentAllowed())return undefined;
      structure.push("&");i++;continue;
    }
    if(ch==="^"||ch==="_"){
      const n=ws(tex,i+1);
      if(n>=tex.length||/[}_^&#%$]/.test(tex[n]))return undefined;
      substantive=true;i++;continue;
    }
    const cp=String.fromCodePoint(tex.codePointAt(i)!);
    if(!/[ \t\r\n]/u.test(cp))substantive=true;
    i+=cp.length;
  }
  return depth===0&&lefts.length===0&&envs.length===0&&substantive?structure:undefined;
}
function locateRaw(raw:string,atomStart:number,id:string,macros?:DisplayMacros):Located|undefined{
  const delim=splitDelimiters(raw);if(!delim)return undefined;
  const body=raw.slice(delim.bodyStart,delim.bodyEnd),bounds=kernelBounds(body);
  if(!bounds||bounds.end<=bounds.start)return undefined;
  const tex=body.slice(bounds.start,bounds.end);
  if(hasLatexComments(tex))return undefined;
  if(tex.includes("\r\n")&&tex.replaceAll("\r\n","").includes("\n"))return undefined;
  const signature=mathSignature(tex,delim.form,macros);
  if(!signature)return undefined;
  return {id,tex,display:delim.display,start:atomStart+delim.bodyStart+bounds.start,end:atomStart+delim.bodyStart+bounds.end,atomStart,atomEnd:atomStart+raw.length,form:delim.form,signature};
}
function locatedTargets(block:SourceBlock):Located[]{
  if(block.kind==="math"){const f=locateRaw(block.source,block.start,"display",block.displayMacros);return f?[f]:[];}
  return block.atoms.flatMap(a=>{if(a.kind!=="math")return [];const f=locateRaw(a.text,a.start,a.id,block.displayMacros);return f?[f]:[];});
}
/** Bind the inner editable range as well as the surrounding atom. */
export function formulaRanges(block:SourceBlock){
  return locatedTargets(block).map(f=>[f.id,f.form,f.start-block.start,f.end-block.start,f.tex]);
}
const targetCache=new WeakMap<SourceBlock,{source:string;rawHash:string;atoms:ProtectedAtom[];targets:FormulaTarget[]}>();
export function formulaTargets(block:SourceBlock):FormulaTarget[]{
  if(!block||typeof block.source!=="string"||!Array.isArray(block.atoms))return [];
  let entry=targetCache.get(block);
  if(!entry||entry.source!==block.source||entry.rawHash!==block.rawHash||entry.atoms!==block.atoms){
    entry={source:block.source,rawHash:block.rawHash,atoms:block.atoms,targets:locatedTargets(block).map(({id,tex,display})=>({id,tex,display}))};
    targetCache.set(block,entry);
  }
  // The canonical validator independently reparses and never uses cached UI projection.
  return entry.targets.map(x=>({...x}));
}
function equalSpan(a:EditSlot|ProtectedAtom,b:EditSlot|ProtectedAtom,shift=0):boolean{
  return !!b&&a.id===b.id&&a.start+shift===b.start&&a.end+shift===b.end&&a.text===b.text&&(("kind" in a)===("kind" in b))&&(!("kind" in a)||("kind" in b&&a.kind===b.kind));
}
function canonical(source:string,claim:SourceBlock):{block:SourceBlock;all:SourceBlock[];index:number}{
  if(!claim||typeof claim.uri!=="string"||typeof claim.source!=="string"||!Number.isSafeInteger(claim.start)||!Number.isSafeInteger(claim.end)||claim.start<0||claim.end<=claim.start||claim.end>source.length)fail("Invalid source range");
  const raw=source.slice(claim.start,claim.end);
  if(raw!==claim.source||hashText(raw)!==claim.rawHash)fail("Stale formula block or mismatched raw source");
  const all=parseSource(source,claim.uri);
  const index=all.findIndex(b=>b.id===claim.id&&b.kind===claim.kind&&b.start===claim.start&&b.end===claim.end&&b.rawHash===claim.rawHash);
  if(index===-1)fail("Formula block no longer has a canonical source mapping");
  const block=all[index];
  if(!Array.isArray(claim.atoms)||!Array.isArray(claim.slots)||claim.atoms.length!==block.atoms.length||claim.slots.length!==block.slots.length||!block.atoms.every((a,i)=>equalSpan(a,claim.atoms[i]))||!block.slots.every((s,i)=>equalSpan(s,claim.slots[i])))fail("Forged or stale formula atom mapping");
  return {block,all,index};
}
function unchangedBlock(a:SourceBlock,b:SourceBlock,shift:number):boolean{
  return a.kind===b.kind&&a.start+shift===b.start&&a.end+shift===b.end&&a.source===b.source&&a.rawHash===b.rawHash&&a.editable===b.editable&&a.slots.length===b.slots.length&&a.atoms.length===b.atoms.length&&a.slots.every((s,i)=>equalSpan(s,b.slots[i],shift))&&a.atoms.every((s,i)=>equalSpan(s,b.atoms[i],shift));
}
function keepLineEnding(newTex:string,oldTex:string,source:string):string {
  if(/\r(?!\n)/u.test(newTex)||/\r(?!\n)/u.test(oldTex))fail("Unsupported carriage return");
  const oldHasCRLF=oldTex.includes("\r\n");
  if(oldHasCRLF&&oldTex.replaceAll("\r\n","").includes("\n"))fail("Formula has mixed existing newline conventions");
  const destinationCRLF=oldHasCRLF||(!oldTex.includes("\n")&&source.includes("\r\n"));
  const unified=newTex.replaceAll("\r\n","\n");
  return destinationCRLF?unified.replaceAll("\n","\r\n"):unified;
}
export function validateFormulaEdit(source:string,claim:SourceBlock,formulaId:string,newTex:string):ValidatedRevision{
  if(typeof source!=="string"||typeof formulaId!=="string"||typeof newTex!=="string")fail("Invalid formula edit input");
  if(newTex.length>MAX_TEX)fail("Formula exceeds maximum supported size");
  const {block,all,index}=canonical(source,claim);
  const matches=locatedTargets(block).filter(f=>f.id===formulaId);
  if(matches.length!==1)fail("Formula is readonly, missing, or ambiguous");
  const f=matches[0],replacement=keepLineEnding(newTex,f.tex,source),signature=mathSignature(replacement,f.form,block.displayMacros);
  if(!signature)fail("Unsupported or malformed LaTeX mathematics; only known math commands and balanced arguments are allowed");
  if(signature.length!==f.signature.length||signature.some((s,i)=>s!==f.signature[i]))fail("Alignment/row structure must be preserved");
  if(replacement===f.tex)return {edits:[],result:source};
  const result=source.slice(0,f.start)+replacement+source.slice(f.end),delta=replacement.length-(f.end-f.start);
  const after=parseSource(result,block.uri);
  if(after.length!==all.length)fail("Formula edit changes source block count or escapes its environment");
  for(let i=0;i<all.length;i++){if(i!==index&&!unchangedBlock(all[i],after[i],i>index?delta:0))fail("Unrelated source block changes");}
  const next=after[index];
  if(next.start!==block.start||next.end!==block.end+delta||next.kind!==block.kind||next.editable!==block.editable)fail("Formula changes source block structure");
  const newTarget=locatedTargets(next).filter(x=>x.id===formulaId);
  if(newTarget.length!==1||newTarget[0].tex!==replacement||newTarget[0].display!==f.display||newTarget[0].form!==f.form||newTarget[0].start!==f.start||newTarget[0].end!==f.end+delta)fail("Reparsed formula no longer matches exact edit target");
  if(block.kind!=="math"){
    if(block.slots.length!==next.slots.length||block.atoms.length!==next.atoms.length)fail("Formula changes protected source mapping");
    if(!block.slots.every((s,i)=>equalSpan(s,next.slots[i],s.start>=f.atomEnd?delta:0)))fail("Unrelated prose changed");
    for(let i=0;i<block.atoms.length;i++){
      const old=block.atoms[i],n=next.atoms[i];
      if(old.id===formulaId){
        const expected=source.slice(f.atomStart,f.start)+replacement+source.slice(f.end,f.atomEnd);
        if(old.kind!=="math"||n.kind!=="math"||n.id!==old.id||n.start!==old.start||n.end!==old.end+delta||n.text!==expected)fail("Selected formula no longer owns precisely the intended protected atom");
      }else if(!equalSpan(old,n,old.start>=f.atomEnd?delta:0))fail("Unrelated protected atom changed");
    }
  }
  return {result,edits:[{start:f.start,end:f.end,text:replacement}]};
}

