/** Lexical visibility projection for ordinary LaTeX source. Never use this
 * projection for edits or compilation: the original byte ranges stay authoritative.
 * Preserve end-of-line spelling in displayed text. A TeX line comment consumes
 * its endline during tokenization; the visible projection keeps that line break
 * for legibility instead of accidentally joining control words. */
export interface LatexCommentSpan { start:number; end:number }
const LITERAL_ENVS=new Set(["verbatim","verbatim*","Verbatim","BVerbatim","LVerbatim","SaveVerbatim","lstlisting","minted","alltt","comment"]);
function lineEnd(t:string,i:number):number{
 while(i<t.length&&t[i]!=="\r"&&t[i]!=="\n")i++;
 return i;
}
function nextLine(t:string,i:number):number{
 let j=lineEnd(t,i);if(t[j]==="\r")j++;if(t[j]==="\n")j++;return j;
}
function envEnd(t:string,start:number,name:string):{start:number;end:number}|undefined{
 const marker="\\end{"+name+"}";
 for(let i=start;i<t.length;){
  const end=lineEnd(t,i),line=t.slice(i,end);
  const pos=line.search(/\S/u);
  if(pos>=0&&line.startsWith(marker,pos)){
   const tail=line.slice(pos+marker.length);
   if(/^[ \t]*$/u.test(tail)||name!=="comment"&&/^[ \t]*%/u.test(tail))return {start:i+pos,end:i+pos+marker.length};
  }
  i=nextLine(t,i);
 }
 return undefined;
}
/** Exact UTF-16 spans of comments. Escaped percent and literal code are not comments.
 * For the comment environment the whole environment is invisible. Unterminated
 * comment environments hide the remainder, rather than reveal discarded text. */
export function latexCommentSpans(t:string):LatexCommentSpan[]{
 const spans:LatexCommentSpan[]=[];
 for(let i=0;i<t.length;){
  if(t[i]==="%"){
   const end=lineEnd(t,i);spans.push({start:i,end});i=end;continue;
  }
  if(t[i]!=="\\"){i++;continue;}
  if(i+1>=t.length){i++;continue;}
  // Consume complete control symbol. In particular \% and \\% differ.
  if(!/[A-Za-z@]/u.test(t[i+1])){i+=2;continue;}
  let j=i+2;while(j<t.length&&/[A-Za-z@]/u.test(t[j]))j++;
  const cmd=t.slice(i+1,j);
  if(cmd==="verb"||cmd==="lstinline"){
   if(t[j]==="*")j++;
   if(cmd==="lstinline"&&t[j]==="["){const opt=/^\[[^\]\r\n]*\]/u.exec(t.slice(j));if(opt)j+=opt[0].length;}
   const delimiter=t[j],limit=lineEnd(t,j);
   if(delimiter&&!/\s/u.test(delimiter)){
    const close=t.indexOf(delimiter,j+1);
    // Malformed verbatim literal: conservatively treat the remainder of this
    // single line as literal; the syntax mapper will reject unsupported editing.
    i=close>=0&&close<limit?close+1:limit;continue;
   }
  }
  if(cmd==="begin"){
   let k=j;const between:LatexCommentSpan[]=[];
   while(k<t.length){
    if(/[ \t\r\n]/u.test(t[k])){k++;continue;}
    if(t[k]==="%"){const end=lineEnd(t,k);between.push({start:k,end});k=end;continue;}
    break;
   }
   const m=/^\{([A-Za-z][A-Za-z0-9*_-]*)\}/u.exec(t.slice(k));
   if(m&&LITERAL_ENVS.has(m[1])){
    const start=k+m[0].length,close=envEnd(t,start,m[1]);
    if(m[1]==="comment")spans.push({start:i,end:close?.end??t.length});
    else spans.push(...between);
    i=close?.end??t.length;continue;
   }
  }
  i=j;
 }
 return spans;
}
export function extractLatexComments(t:string):string[]{return latexCommentSpans(t).map(s=>t.slice(s.start,s.end));}
export function hasLatexComments(t:string):boolean{return latexCommentSpans(t).length>0;}
export function stripLatexComments(t:string):string{
 let out="",prev=0;
 for(const span of latexCommentSpans(t)){
  out+=t.slice(prev,span.start);
  // For discarded environments retain just line-end characters, matching the
  // line-layout convention above. No source comment text is copied.
  out+=t.slice(span.start,span.end).replace(/[^\r\n]/gu,"");
  prev=span.end;
 }
 return out+t.slice(prev);
}

