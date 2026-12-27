/** Mask actual comments and verified simple literal regions for wrapper discovery.
 * Keep all UTF-16 offsets and line breaks. Do not use this projection to edit TeX.
 * Unknown options, escaped-to-TeX listing configurations, malformed delimiters
 * and redefined literal commands are deliberately not taken as proof of literal text. */
export interface WrapperDiscovery { text:string; uncertain:boolean; literals:Set<string> }
const LITERAL=new Set(['comment','verbatim','verbatim*','Verbatim','BVerbatim','LVerbatim','SaveVerbatim','lstlisting','minted']);
const endline=(t:string,i:number)=>{while(i<t.length&&t[i]!=='\r'&&t[i]!=='\n')i++;return i;};
function lineStart(t:string,i:number):number{while(i>0&&t[i-1]!=='\r'&&t[i-1]!=='\n')i--;return i;}
function nextLine(t:string,i:number):number{let j=endline(t,i);if(t[j]==='\r')j++;if(t[j]==='\n')j++;return j;}
export function wrapperDiscovery(text:string):WrapperDiscovery {
 const parts:string[]=[],literals=new Set<string>();let prev=0,depth=0,uncertain=false,afterControl=false;
 const mask=(start:number,end:number)=>{parts.push(text.slice(prev,start),text.slice(start,end).replace(/[^\r\n]/g,' '));prev=end;};
 for(let i=0;i<text.length;){
  const ch=text[i];
  if(ch==='%'){const end=endline(text,i);mask(i,end);i=end;continue;}
  if(ch==='{'){depth++;afterControl=false;i++;continue;}if(ch==='}'){depth--;afterControl=false;i++;continue;}
  if(ch!=='\\'){if(!/[\s=]/u.test(ch))afterControl=false;i++;continue;}
  const m=/^\\([A-Za-z@]+)/u.exec(text.slice(i));
  if(!m){afterControl=false;i+=Math.min(2,text.length-i);continue;}
  const name=m[1],at=i,j=i+m[0].length;
  if(name==='verb'||name==='lstinline'){
   if(depth!==0||afterControl){uncertain=true;i=j;afterControl=true;continue;}
   let k=j;if(text[k]==='*')k++;
   // Only standard delimiter form, no listing options; configured escape
   // characters may make the listing executable and are checked below.
   const delim=text[k],end=endline(text,k);
   if(delim&&!/[\s\\{}%]/u.test(delim)&&!(name==='lstinline'&&delim==='[')){
    const close=text.indexOf(delim,k+1);
    if(close>=0&&close<end){mask(i,close+1);literals.add(name);i=close+1;afterControl=false;continue;}
   }
   uncertain=true;
  }
  if(name==='begin'){
   const e=/^[ \t]*\{([A-Za-z*]+)\}/u.exec(text.slice(j));
   if(e?.[1]==='alltt')uncertain=true;
   if(e&&LITERAL.has(e[1])){
    if(depth!==0||afterControl||!/^[ \t]*$/u.test(text.slice(lineStart(text,i),i))){uncertain=true;i=j;afterControl=true;continue;}
    const env=e[1],start=j+e[0].length,tail=text.slice(start,endline(text,start));
    // minted's required language and SaveVerbatim's name are the only
    // accepted literal arguments; no escapeinside/commandchars options.
    const expected=env==='minted'||env==='SaveVerbatim'?/^[ \t]*\{[A-Za-z0-9_+.-]+\}[ \t]*$/u:/^[ \t]*$/u;
    if(expected.test(tail)){
     let close=-1;
     for(let k=nextLine(text,start);k<text.length;k=nextLine(text,k)){
      const line=text.slice(k,endline(text,k)),trim=line.trim();
      if(trim==='\\end{'+env+'}'){close=k+line.indexOf('\\end{'+env+'}')+env.length+6;break;}
     }
     if(close>=0){mask(at,close);literals.add(env);i=close;afterControl=false;continue;}
    }
    // Carry on lexing actual source, but do not trust the ambiguous region.
    uncertain=true;
   }
  }
  i=j;afterControl=true;
 }
 parts.push(text.slice(prev));
 return {text:parts.join(''),uncertain,literals};
}
