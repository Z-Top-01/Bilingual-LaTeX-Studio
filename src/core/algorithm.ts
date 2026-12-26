import type { SourceBlock } from "./sourcemap";
import { stripLatexComments } from "./comment";
import { projectDisplayMacros,type DisplayMacros } from "./macros";
export type AlgorithmLineKind="require"|"ensure"|"phase"|"state"|"control"|"raw";
export interface AlgorithmLine {kind:AlgorithmLineKind;text:string;indent:number}
export interface AlgorithmView {id:string;caption?:string;label?:string;lines:AlgorithmLine[];reason?:string}
function group(t:string,i=0):{text:string;end:number}|undefined{
 while(/[ \t\r\n]/u.test(t[i]??"")&&i<t.length)i++;
 if(t[i]!=="{")return undefined;
 const start=i+1;let depth=1;
 for(i++;i<t.length;i++){
  if(t[i]==="\\"&&i+1<t.length&&!/[A-Za-z@]/u.test(t[i+1])){i++;continue;}
  if(t[i]==="{")depth++;
  if(t[i]==="}"&&--depth===0)return {text:t.slice(start,i),end:i+1};
 }
 return undefined;
}
function inline(t:string,macros?:DisplayMacros):string{
 let out="",math=false;
 for(let i=0;i<t.length;){
  if(t[i]==="$"){math=!math;out+=t[i++];continue;}
  if(t[i]!=="\\"){out+=t[i++];continue;}
  const m=/^\\([A-Za-z@]+|.)/u.exec(t.slice(i));
  if(!m){out+=t[i++];continue;}
  const name=m[1];i+=m[0].length;
  if(name==="Call"){
   const a=group(t,i),b=a&&group(t,a.end);
   if(a&&b&&/^[A-Za-z][A-Za-z0-9_]*$/u.test(a.text)){
    const fname=a.text.replaceAll("_","\\_");
    const args=inline(b.text,macros);
    out+=math?"\\operatorname{"+fname+"}("+args+")":a.text+"("+args+")";i=b.end;continue;
   }
  }
  if(name==="Return"){out+="return ";continue;}
  if(name==="Comment"){const a=group(t,i);if(a){out+="  ▷ "+inline(a.text,macros);i=a.end;continue;}}
  if(["textbf","textup","textit","emph","textnormal"].includes(name)){
   const a=group(t,i);
   if(a){const value=inline(a.text,macros);out+=math?"\\"+(name==="textup"?"mathrm":name)+"{"+value+"}":value;i=a.end;continue;}
  }
  const empty=t.startsWith("{}",i);
  const raw=m[0]+(empty?"{}":"");
  const projected=projectDisplayMacros(raw,macros,math);
  out+=projected;
  if(empty)i+=2;
 }
 return out.trim();
}
function commandArg(source:string,name:string):string|undefined{
 const re=new RegExp("\\\\"+name+"(?![A-Za-z@])","u"),m=re.exec(source);
 if(!m)return undefined;
 let i=m.index+m[0].length;
 while(/\s/u.test(source[i]??"")&&i<source.length)i++;
 if(name==="caption"&&source[i]==="["){
  const end=source.indexOf("]",i+1);if(end<0)return undefined;i=end+1;
 }
 return group(source,i)?.text;
}
const START:Record<string,string>={If:"if",For:"for",ForAll:"for all",While:"while",Function:"function",Procedure:"procedure",Loop:"loop",Repeat:"repeat"};
const END:Record<string,string>={EndIf:"end if",EndFor:"end for",EndWhile:"end while",EndFunction:"end function",EndProcedure:"end procedure",EndLoop:"end loop",Until:"until"};
function parseLines(body:string,macros?:DisplayMacros):AlgorithmLine[]{
 const lines:AlgorithmLine[]=[];let indent=0;
 const add=(kind:AlgorithmLineKind,text:string,d=indent)=>{if(text.trim())lines.push({kind,text:text.trim(),indent:Math.max(0,Math.min(24,d))});};
 for(const physical of body.split(/\r\n|\r|\n/u)){
  const t=physical.trim();if(!t)continue;
  const m=/^\\([A-Za-z@]+)\b/u.exec(t);
  if(!m){add("raw",inline(t,macros));continue;}
  const name=m[1],rest=t.slice(m[0].length).trim(),arg=group(rest);
  if(["scheduleformat","small","footnotesize","scriptsize","normalsize","centering"].includes(name)&&!rest)continue;
  if(name==="Require"||name==="Ensure"){add(name==="Require"?"require":"ensure",inline(rest,macros),0);continue;}
  if(name==="schedphase"){
   const a=arg,b=a&&group(rest,a.end);
   if(a&&b&& !rest.slice(b.end).trim()){add("phase","Phase "+inline(a.text,macros)+". "+inline(b.text,macros),indent);continue;}
  }
  if(name==="State"||name==="Statex"){add("state",inline(rest,macros));continue;}
  if(Object.hasOwn(END,name)){
   indent=Math.max(0,indent-1);add("control",END[name]+(arg?" "+inline(arg.text,macros):rest?" "+inline(rest,macros):""));continue;
  }
  if(name==="Else"||name==="ElsIf"||name==="ElseIf"){
   indent=Math.max(0,indent-1);add("control",(name==="Else"?"else":"else if")+(arg?" "+inline(arg.text,macros):""));indent++;continue;
  }
  if(Object.hasOwn(START,name)){
   let condition=arg?inline(arg.text,macros):inline(rest,macros);
   if((name==="Function"||name==="Procedure")&&arg){
    const next=group(rest,arg.end);if(next)condition+="("+inline(next.text,macros)+")";
   }
   add("control",START[name]+(condition?" "+condition:""));indent++;continue;
  }
  // Do not invent an interpretation for unfamiliar algorithm packages.
  add("raw",inline(t,macros));
 }
 return lines;
}
/** Read-only algorithm projection, including algorithms embedded in a figure
 * or minipage. Source block identity and all edit validators remain unchanged. */
export function algorithmViews(block:SourceBlock):AlgorithmView[]{
 if(block.kind!=="algorithm"&&block.kind!=="figure")return [];
 const source=stripLatexComments(block.source),views:AlgorithmView[]=[];
 const outer=/\\begin\s*\{(algorithm\*?|algorithm2e)\}[\s\S]*?\\end\s*\{\1\}/gu;
 const segments=[...source.matchAll(outer)].map(m=>m[0]);
 if(!segments.length&&block.kind==="algorithm")segments.push(source);
 for(const segment of segments){
  const id="algorithm-"+(views.length+1),caption=commandArg(segment,"caption"),label=commandArg(segment,"label");
  const inner=/\\begin\s*\{algorithmic\}(?:[ \t]*\[[^\]\r\n]*\])?([\s\S]*?)\\end\s*\{algorithmic\}/u.exec(segment);
  const lines=inner?parseLines(inner[1],block.displayMacros):[];
  views.push({id,...(caption?{caption:inline(caption,block.displayMacros)}:{}),...(label?{label}:{}),lines:lines.length?lines: [{kind:"raw",text:projectDisplayMacros(segment,block.displayMacros),indent:0}],...(!lines.length?{reason:"暂不支持此伪代码结构，原样只读显示。"}:{})});
 }
 return views;
}

