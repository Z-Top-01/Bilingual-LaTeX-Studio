import {validateMacroRule,type MacroCandidate,type MacroRuleSpec} from './macroCompatibility';

const kinds=['group-open','group-close','literal','format-bold','format-italic','format-code','format-underline','format-neutral','math-font','math-symbol','math-operator','math-fraction','math-root','delimiter','spacing'] as const;
type TokenKind=typeof kinds[number];
export type SmartMacroToken={kind:TokenKind}|{kind:'argument';index:number};
export interface SmartMacroSignature {version:1;requiredArgs:number;optional:boolean;tokens:SmartMacroToken[]}
export interface SmartMacroItem {id:string;signature:SmartMacroSignature}
export interface SmartMacroDecision {id:string;category:'math'|'text-format'|'text'|'layout'|'structure'|'reject';arguments:Array<{index:number;role:'text'|'math'|'opaque';format:'none'|'bold'|'italic'|'code'|'underline'}>;confidence:'high'|'uncertain'}
const MAX_TOKENS=96,MAX_DEPTH=8,MAX_BODY=384;
const formats={textbf:'format-bold',textit:'format-italic',emph:'format-italic',texttt:'format-code',underline:'format-underline',textup:'format-neutral',textnormal:'format-neutral',textrm:'format-neutral',textsf:'format-neutral'} as const;
const classes:Record<string,TokenKind>=Object.assign(Object.create(null),formats,{
 ...Object.fromEntries('mathbf mathbb mathcal mathrm mathit mathsf mathtt mathfrak mathnormal boldsymbol bm hat widehat bar overline underline tilde vec dot ddot'.split(' ').map(k=>[k,'math-font'])),
 ...Object.fromEntries('alpha beta gamma delta epsilon varepsilon zeta eta theta lambda mu nu xi pi rho sigma tau phi varphi chi psi omega Gamma Delta Theta Lambda Xi Pi Sigma Phi Psi Omega infty partial nabla cdot times pm mp le leq ge geq ne neq equiv approx sim in notin forall exists'.split(' ').map(k=>[k,'math-symbol'])),
 ...Object.fromEntries('sum prod int lim min max sin cos log exp operatorname'.split(' ').map(k=>[k,'math-operator'])),
 frac:'math-fraction',dfrac:'math-fraction',tfrac:'math-fraction',binom:'math-fraction',sqrt:'math-root',
 left:'delimiter',right:'delimiter',middle:'delimiter',langle:'delimiter',rangle:'delimiter',lvert:'delimiter',rvert:'delimiter',lVert:'delimiter',rVert:'delimiter',
 quad:'spacing',qquad:'spacing',relax:'spacing',',':'spacing',';':'spacing','!':'spacing',' ':'spacing'
});
classes.underline='format-underline';
const safeInteger=(n:unknown,min:number,max:number):n is number=>typeof n==='number'&&Number.isSafeInteger(n)&&n>=min&&n<=max;
const exact=(x:unknown,keys:string[]):x is Record<string,unknown>=>!!x&&typeof x==='object'&&!Array.isArray(x)&&Object.keys(x).sort().join('|')===keys.sort().join('|');
const fail=()=>new Error('Invalid smart macro structural schema');
function group(t:string,i:number,open='{',close='}'): {body:string;end:number}|undefined{
 if(t[i]!==open)return;let depth=1;
 for(let j=i+1;j<t.length;j++){if(t[j]==='\\'){j++;continue;}if(t[j]===open&&++depth>MAX_DEPTH)return;if(t[j]===close&&--depth===0)return {body:t.slice(i+1,j),end:j+1};}
}
function bodyOf(c:MacroCandidate):string|undefined{
 if(!c.defined||c.ambiguous||!c.declaration||c.declaration.length>768||!safeInteger(c.requiredArgs,0,4)||!(/^[A-Za-z]{1,64}$/u.test(c.name))||!(/^[a-f0-9]{64}$/u.test(c.fingerprint)))return;
 const t=c.declaration;if(/[%\r\n\u0000-\u001f]|https?:|ftp:|www\.|[A-Za-z]:[\\/]/iu.test(t))return;
 const head=/^\\(?:newcommand|renewcommand|DeclareRobustCommand)\*?\s*\{\s*\\([A-Za-z]{1,64})\s*\}\s*/u.exec(t);
 if(!head||head[1]!==c.name)return;
 let i=head[0].length,n=0,optional:string|undefined;
 const ws=()=>{while(/\s/u.test(t[i]??''))i++;};
 if(t[i]==='['){const g=group(t,i,'[',']');if(!g||!/^\s*[0-4]\s*$/u.test(g.body))return;n=Number(g.body);i=g.end;ws();if(t[i]==='['){const d=group(t,i,'[',']');if(!d||d.body.length>128||!n||/[\\{}%#$&<>]/u.test(d.body))return;optional=d.body;n--;i=d.end;ws();}}
 if(n!==c.requiredArgs||optional!==c.optionalDefault)return;
 const body=group(t,i);if(!body||body.end!==t.trimEnd().length||body.body.length>MAX_BODY)return;
 return body.body;
}
function tokensFor(body:string,n:number):SmartMacroToken[]|undefined{
 const out:SmartMacroToken[]=[];let depth=0,literal=false;
 for(let i=0;i<body.length;){
  const ch=body[i];if(/\s/u.test(ch)){i++;continue;}
  if(ch==='{'){if(++depth>MAX_DEPTH)return;out.push({kind:'group-open'});literal=false;i++;}
  else if(ch==='}'){if(--depth<0)return;out.push({kind:'group-close'});literal=false;i++;}
  else if(ch==='#'){const index=Number(body[i+1]);if(!safeInteger(index,1,n)||/\d/u.test(body[i+2]??''))return;out.push({kind:'argument',index});literal=false;i+=2;}
  else if(ch==='\\'){const m=/^\\([A-Za-z]+|.)/u.exec(body.slice(i));if(!m||!Object.hasOwn(classes,m[1]))return;out.push({kind:classes[m[1]]});literal=false;i+=m[0].length;}
  else{if(!/^[\p{L}\p{N}\p{P}\p{S}]$/u.test(ch)||/[%$&`<>]/u.test(ch))return;if(!literal)out.push({kind:'literal'});literal=true;i++;}
  if(out.length>MAX_TOKENS)return;
 }
 if(depth!==0)return;
 return out;
}
export function buildSmartMacroSignature(candidate:MacroCandidate):SmartMacroSignature|undefined{
 const body=bodyOf(candidate);if(body===undefined)return;const optional=candidate.optionalDefault!==undefined,n=candidate.requiredArgs+Number(optional);
 if(n>4)return;const tokens=tokensFor(body,n);if(!tokens)return;
 return {version:1,requiredArgs:candidate.requiredArgs,optional,tokens};
}
function validSignature(x:unknown):x is SmartMacroSignature{
 if(!exact(x,['version','requiredArgs','optional','tokens'])||x.version!==1||!safeInteger(x.requiredArgs,0,4)||typeof x.optional!=='boolean'||x.requiredArgs+Number(x.optional)>4||!Array.isArray(x.tokens)||x.tokens.length>MAX_TOKENS)return false;
 let depth=0;for(const t of x.tokens){if(!t||typeof t!=='object')return false;if(t.kind==='argument'){if(!exact(t,['kind','index'])||!safeInteger(t.index,1,x.requiredArgs+Number(x.optional)))return false;}
 else if(!exact(t,['kind'])||!kinds.includes(t.kind as TokenKind))return false;
 if(t.kind==='group-open'&&++depth>MAX_DEPTH||t.kind==='group-close'&&--depth<0)return false;
 }return depth===0;
}
/** Accept only an exact wire DTO; never forward objects supplied by callers. */
export function validateSmartMacroItems(value:unknown):SmartMacroItem[]{
 if(!Array.isArray(value)||!value.length||value.length>12)throw fail();
 return value.map((x,i)=>{if(!exact(x,['id','signature'])||x.id!=='m'+i||!validSignature(x.signature))throw fail();
  const s=x.signature;return {id:x.id,signature:{version:1,requiredArgs:s.requiredArgs,optional:s.optional,tokens:s.tokens.map(t=>t.kind==='argument'?{kind:'argument',index:t.index}:{kind:t.kind})}};
 });
}
export function validateSmartMacroDecisions(value:unknown,items:readonly SmartMacroItem[]):SmartMacroDecision[]{
 if(!exact(value,['decisions'])||!Array.isArray(value.decisions)||value.decisions.length!==items.length)throw fail();
 const seen=new Set<string>(),result:SmartMacroDecision[]=[];
 for(const d of value.decisions){if(!exact(d,['id','category','arguments','confidence'])||typeof d.id!=='string'||seen.has(d.id)||!['math','text-format','text','layout','structure','reject'].includes(d.category as string)||!['high','uncertain'].includes(d.confidence as string)||!Array.isArray(d.arguments))throw fail();
  const item=items.find(x=>x.id===d.id);if(!item)throw fail();const n=item.signature.requiredArgs+Number(item.signature.optional);
  if(d.arguments.length!==(d.category==='reject'?0:n))throw fail();const indices=new Set<number>();
  for(const a of d.arguments){if(!exact(a,['index','role','format'])||!safeInteger(a.index,1,n)||indices.has(a.index)||!['text','math','opaque'].includes(a.role as string)||!['none','bold','italic','code','underline'].includes(a.format as string)||a.role!=='text'&&a.format!=='none')throw fail();indices.add(a.index);}
  seen.add(d.id);result.push({id:d.id,category:d.category as SmartMacroDecision['category'],arguments:d.arguments.map(a=>({index:a.index,role:a.role,format:a.format})),confidence:d.confidence as SmartMacroDecision['confidence']});
 }return result;
}
/** Prove nested typography locally: no added literal content, code, unknown
 * macros, dropped/duplicated parameters, or meaning guessed from an API. The
 * outermost formatting is descriptive only; the existing rule can display
 * selected text arguments but grants no source-write authority. */
function textProof(body:string,n:number):Array<{index:number;format:SmartMacroDecision['arguments'][number]['format']}>|undefined{
 if(n===0)return;const seen=new Set<number>(),result:Array<{index:number;format:SmartMacroDecision['arguments'][number]['format']}>=[];let i=0;
 function parse(depth:number,outer:SmartMacroDecision['arguments'][number]['format'],end=false):boolean{
  if(depth>MAX_DEPTH)return false;
  while(i<body.length&&body[i]!=='}'){
   if(/\s/u.test(body[i])){i++;continue;}
   const m=/^\\([A-Za-z]+)\s*\{/u.exec(body.slice(i));
   if(m&&Object.hasOwn(formats,m[1])){
    const kind=formats[m[1] as keyof typeof formats],f=kind==='format-neutral'?'none':kind.slice(7) as typeof outer;i+=m[0].length;
    if(!parse(depth+1,outer==='none'?f:outer,true)||body[i++]!=='}')return false;continue;
   }
   const arg=/^#([1-4])/u.exec(body.slice(i));if(!arg||depth===0)return false;
   const index=Number(arg[1]);if(index>n||seen.has(index))return false;seen.add(index);result.push({index,format:outer});i+=arg[0].length;
  }return end?body[i]==='}':i===body.length;
 }
 return parse(0,'none')&&seen.size===n?result:undefined;
}
/** Before charging for classification, prove at least one display-only
 * decision could be accepted locally. Construct only locally derived enum
 * choices; no guessed model response, template, or source value. */
export function supportsSmartMacroDecision(candidate:MacroCandidate,signature:SmartMacroSignature):boolean{
 const fresh=buildSmartMacroSignature(candidate),body=bodyOf(candidate);
 if(!fresh||body===undefined||JSON.stringify(fresh)!==JSON.stringify(signature))return false;
 const n=fresh.requiredArgs+Number(fresh.optional),proof=textProof(body,n);
 if(proof&&verifySmartMacroDecision(candidate,signature,{id:'m0',category:'text-format',confidence:'high',arguments:proof.map(p=>({index:p.index,role:'text',format:p.format}))}))return true;
 if(candidate.suggestedCategory==='math'&&verifySmartMacroDecision(candidate,signature,{id:'m0',category:'math',confidence:'high',arguments:Array.from({length:n},(_,i)=>({index:i+1,role:'math',format:'none'}))}))return true;
 return candidate.suggestedCategory==='layout'&&!!verifySmartMacroDecision(candidate,signature,{id:'m0',category:'layout',confidence:'high',arguments:[]});
}
export function verifySmartMacroDecision(candidate:MacroCandidate,signature:SmartMacroSignature,decision:SmartMacroDecision):MacroRuleSpec|undefined{
 const fresh=buildSmartMacroSignature(candidate),body=bodyOf(candidate);
 if(!fresh||body===undefined||JSON.stringify(fresh)!==JSON.stringify(signature)||!/^m(?:[0-9]|1[01])$/u.test(decision?.id??''))return;
 try{validateSmartMacroDecisions({decisions:[decision]},[{id:decision.id,signature:fresh}]);}catch{return;}
 if(decision.confidence!=='high'||decision.category==='reject')return;
 const n=fresh.requiredArgs+Number(fresh.optional),proof=textProof(body,n);
 let spec:MacroRuleSpec|undefined;
 if(proof&&decision.category==='text-format'&&proof.every(p=>decision.arguments.some(a=>a.index===p.index&&a.role==='text'&&a.format===p.format))){
  spec={category:'text-format',requiredArgs:candidate.requiredArgs,optionalDefault:candidate.optionalDefault,textArgs:proof.map(p=>p.index)};
 }else if(candidate.suggestedCategory==='math'&&candidate.suggestedMathTemplate&&candidate.suggestedMathTemplate===body.replace(/\\bm(?![A-Za-z@])/gu,'\\boldsymbol')&&decision.category==='math'&&decision.arguments.every(a=>a.role==='math'&&a.format==='none')){
  spec={category:'math',requiredArgs:candidate.requiredArgs,optionalDefault:candidate.optionalDefault,mathTemplate:candidate.suggestedMathTemplate};
 }else if(candidate.suggestedCategory==='layout'&&n===0&&(body===''||body==='\\relax')&&decision.category==='layout'){
  spec={category:'layout',requiredArgs:0};
 }
 if(!spec)return;try{const rule=validateMacroRule(candidate,spec);const {name,fingerprint,...approved}=rule;return approved;}catch{return;}
}
