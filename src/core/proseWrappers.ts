import { getParser } from '@unified-latex/unified-latex-util-parse';
import { wrapperDiscovery } from './wrapperDiscovery';
import { topLevel } from './macros';

// Explicit argument semantics. Never infer that an arbitrary string in a
// macro (e.g. an author's note, path, key or PDF metadata) is public prose.
const signatures: Record<string,string> = {
  textcolor:'omm', colorbox:'omm', fcolorbox:'omomm',
  href:'omm', hl:'m', uline:'m', sout:'m', uwave:'m', mbox:'m',
  makebox:'oom', texorpdfstring:'mm'
};
const definitions=/\\(?:newcommand|renewcommand|providecommand|DeclareRobustCommand|DeclareMathOperator|newrobustcmd|renewrobustcmd|(?:New|Renew|Provide|Declare)DocumentCommand|(?:New|Renew|Declare)CommandCopy|def|gdef|edef|xdef|let|futurelet|chardef|mathchardef|countdef|dimendef|skipdef|muskipdef|toksdef)\*?\s*(?:\{\s*)?\\([A-Za-z@]+)/gu;
const singleWrapper=/^[ \t]*\\(?:newcommand|DeclareRobustCommand)\*?[ \t]*\{\\([A-Za-z]{2,48})\}[ \t]*\[1\][ \t]*\{\\(textcolor|colorbox|textbf|textit|emph|underline|hl|uline|sout|uwave)(?:\{([A-Za-z][A-Za-z0-9!.-]{0,48})\})?\{#1\}\}[ \t]*$/gmu;
const reserved=/^(?:begin|end|if.*|else|fi|def|let|write|openin|openout|input|include|read|catcode|csname|verb|label|cite|ref|url|section|title|author|caption|footnote|thanks|todo|comment|newcommand|renewcommand|documentclass|usepackage|constructor|prototype)$/u;
const LIMIT=8192;
type Parser=ReturnType<typeof getParser>;
type Range={start:number;end:number}; // start after opening brace, end after closing brace

export class ProseWrappers {
  private readonly rules=new Map(Object.entries(signatures));
  private readonly environments=new Set(["quote","quotation","verse"]);
  private parser?:Parser;
  // One budget per outer text scan, shared by its nested wrappers only.
  private budget=0;
  beginBlock():void {this.budget=256*1024;}
  constructor(text:string,private readonly bodyStart:number) {
    if(!text.includes('\\'))return;
    const discovery=wrapperDiscovery(text),clean=discovery.text;
    const disable=()=>{this.rules.clear();this.environments.clear();};
    if(discovery.uncertain){disable();return;}
    // Generated control sequences cannot be attributed to any specific
    // name without executing TeX. Keep the optional wrapper layer opaque.
    if(/\\(?:csname|endcsname|expandafter|scantokens|catcode|directlua|ExplSyntaxOn|use:c|@namedef|(?:cs|tl|token)_[A-Za-z_]+:[A-Za-z]+)(?![A-Za-z@])/u.test(clean)){
      disable();return;
    }
    for(const m of clean.matchAll(/\\(?:(?:re)?newenvironment|(?:New|Renew|Declare|Provide)DocumentEnvironment|newtheorem)\*?\s*\{\s*([A-Za-z]+)/gu))this.environments.delete(m[1]);
    for(const m of clean.matchAll(/\\(?:AtBeginEnvironment|AtEndEnvironment|BeforeBeginEnvironment|AfterEndEnvironment)\s*\{\s*([A-Za-z]+)\s*\}/gu))this.environments.delete(m[1]);
    for(const m of clean.matchAll(/\\AddToHook(?:Next)?\s*\{\s*env\/([A-Za-z]+)\/(?:before|begin|end|after)\s*\}/gu))this.environments.delete(m[1]);
    // A literal region is only a lexical proof under its ordinary meaning.
    // Do not trust it when listing options/hooks can execute TeX or when
    // a relevant environment or delimiter is itself redefined.
    const literalNames=new Set([...discovery.literals].flatMap(n=>[n.replace(/\*$/u,''),'end'+n.replace(/\*$/u,'')]));
    if(literalNames.size&&/\\(?:lstset|lstdefinestyle|lstdefinelanguage|setminted|setmintedinline|fvset|DefineVerbatimEnvironment|RecustomVerbatimEnvironment|AtBeginEnvironment|AtEndEnvironment|BeforeBeginEnvironment|AfterEndEnvironment|AddToHook|AddToHookNext|includecomment|excludecomment)(?![A-Za-z@])/u.test(clean)){disable();return;}
    for(const m of clean.matchAll(/\\(?:(?:re)?newenvironment|(?:New|Renew|Declare|Provide)DocumentEnvironment)\*?\s*\{\s*([A-Za-z]+)\*?/gu)){
      if(literalNames.has(m[1])){disable();return;}
    }
    const counts=new Map<string,number>();
    for(const m of clean.matchAll(definitions)){
      counts.set(m[1],(counts.get(m[1])??0)+1);
      this.rules.delete(m[1]);
      this.environments.delete(m[1]);
      if(m[1].startsWith('end'))this.environments.delete(m[1].slice(3));
      if(literalNames.size&&(literalNames.has(m[1])||m[1]==='begin'||m[1]==='end')){disable();return;}
    }
    if(!bodyStart||bodyStart>256*1024||!counts.size)return;
    const pre=clean.slice(0,bodyStart);
    if(/\\(?:if[A-Za-z@]*|else|fi|begingroup|endgroup|bgroup|egroup|begin|verb|csname|catcode)(?![A-Za-z@])/u.test(pre))return;
    let inspected=0;
    for(const m of pre.matchAll(singleWrapper)){
      if(++inspected>64)break;
      const [,name,style,color]=m;
      if(counts.get(name)!==1||reserved.test(name)||Object.hasOwn(signatures,name)||
        counts.has(style)||
        !!color!==(style==='textcolor'||style==='colorbox')||!topLevel(pre,m.index!))continue;
      this.rules.set(name,'m');
    }
  }

  textEnvironment(name:string):boolean {return this.environments.has(name);}

  arity(name:string,at:number):number|undefined {
    const rule=this.rules.get(name);
    if(!rule||at<this.bodyStart&&!Object.hasOwn(signatures,name))return;
    return rule.match(/m/g)?.length;
  }

  // Only parse a bounded, already balanced invocation. Match the AST's actual
  // braced argument to the independent lexical range. AST printing can change
  // whitespace, so all positions used for patches come from the original text.
  prose(text:string,name:string,at:number,end:number,groups:Range[]):Range|undefined {
    const size=end-at;
    if(size>LIMIT||size>this.budget)return;
    this.budget-=size;
    const input=text.slice(at,end);
    if(/\\(?:begin|end|verb|csname|catcode|def|input|write|include|openout|openin|read|let|if[A-Za-z@]*)(?![A-Za-z@])|%/u.test(input))return;
    try {
      this.parser??=getParser({macros:Object.fromEntries([...this.rules].map(([key,signature])=>[key,{signature}]))});
      const nodes=this.parser.parse(input).content,macro=nodes[0];
      if(nodes.length!==1||macro.type!=='macro'||macro.content!==name||!macro.args)return;
      const required=macro.args.filter(a=>a.openMark==='{');
      if(required.length!==groups.length)return;
      for(let j=0;j<groups.length;j++){
        const g=groups[j],arg=required[j];
        if(arg.closeMark!=='}'||arg.content[0]?.position?.start.offset!==g.start-at)return;
        if(arg.content.some(n=>!n.position||n.position.start.offset<g.start-at||n.position.end.offset>g.end-1-at))return;
      }
      const idx=name==='texorpdfstring'?0:groups.length-1;
      return groups[idx];
    }catch{
      // A parser rejection must not interrupt other paragraphs or leak source.
      return;
    }
  }
}
