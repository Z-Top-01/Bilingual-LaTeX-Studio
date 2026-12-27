import { stripLatexComments } from "./comment";
export type PresentationRole="title"|"heading"|"author"|"affiliation"|"abstract"|"highlight"|"keywords"|"classification"|"structure"|"localPreview";
export type BilingualMetadataFamily="title"|"authors"|"affiliations"|"abstract"|"keywords";
export interface BilingualMetadata {family:BilingualMetadataFamily;group:string;zh?:string;en?:string;shared?:string;paired:boolean;sourceLanguage?:"zh"|"en"|"shared";continuation?:boolean}
export interface BlockPresentation {metadata?:BilingualMetadata;role:PresentationRole;hidden?:boolean;text?:string;appendix?:boolean;level?:number;localTitle?:boolean;literalCode?:boolean}
export const ENV_PRESENTATION:Record<string,PresentationRole>={
 abstract:"abstract",highlights:"highlight",keyword:"keywords",keywords:"keywords",IEEEkeywords:"keywords",IEEEabstract:"abstract"
};
export const HIDDEN_ENVS=new Set(["CCSXML","thebibliography","bibliography"]);
/** Known declaration signatures; optional bracket arguments are parsed separately.
 * Metadata declarations are always readonly irrespective of visible projection. */
export const METADATA_COMMANDS:Record<string,{role:PresentationRole;args:number;hidden?:boolean}>={
 author:{role:"author",args:1},authorname:{role:"author",args:1},IEEEauthorblockN:{role:"author",args:1},IEEEauthorblockA:{role:"affiliation",args:1},institute:{role:"affiliation",args:1},
 affiliation:{role:"affiliation",args:1},affil:{role:"affiliation",args:1},address:{role:"affiliation",args:1},
 email:{role:"author",args:1,hidden:true},ead:{role:"author",args:1,hidden:true},
 authormark:{role:"structure",args:1,hidden:true},titlemark:{role:"structure",args:1,hidden:true},corres:{role:"affiliation",args:1},authorrunning:{role:"structure",args:1,hidden:true},titlerunning:{role:"structure",args:1,hidden:true},
 runningtitle:{role:"structure",args:1,hidden:true},runningauthor:{role:"structure",args:1,hidden:true},
 shortauthors:{role:"structure",args:1,hidden:true},orcid:{role:"author",args:1,hidden:true},
 orcidID:{role:"author",args:1,hidden:true},thanks:{role:"structure",args:1,hidden:true},
 tnotetext:{role:"structure",args:1,hidden:true},fntext:{role:"structure",args:1,hidden:true},cortext:{role:"structure",args:1,hidden:true},
 hypersetup:{role:"structure",args:1,hidden:true},setlength:{role:"structure",args:2,hidden:true},addtolength:{role:"structure",args:2,hidden:true},captionsetup:{role:"structure",args:1,hidden:true},pagestyle:{role:"structure",args:1,hidden:true},thispagestyle:{role:"structure",args:1,hidden:true},geometry:{role:"structure",args:1,hidden:true},fontsize:{role:"structure",args:2,hidden:true},
 usetikzlibrary:{role:"structure",args:1,hidden:true},usepgfplotslibrary:{role:"structure",args:1,hidden:true},
 graphicspath:{role:"structure",args:1,hidden:true},DeclareGraphicsExtensions:{role:"structure",args:1,hidden:true},
 setcitestyle:{role:"structure",args:1,hidden:true},
 tikzset:{role:"structure",args:1,hidden:true},pgfplotsset:{role:"structure",args:1,hidden:true},
 definecolor:{role:"structure",args:3,hidden:true},colorlet:{role:"structure",args:2,hidden:true},
 journal:{role:"structure",args:1,hidden:true},date:{role:"structure",args:1,hidden:true},
 documentclass:{role:"structure",args:1,hidden:true},usepackage:{role:"structure",args:1,hidden:true},
 ccsdesc:{role:"classification",args:1},subjclass:{role:"classification",args:1},
 category:{role:"classification",args:3},classification:{role:"classification",args:1},
 received:{role:"structure",args:1,hidden:true},copyrightyear:{role:"structure",args:1,hidden:true},
 acmYear:{role:"structure",args:1,hidden:true},acmDOI:{role:"structure",args:1,hidden:true},
 acmISBN:{role:"structure",args:1,hidden:true},acmConference:{role:"structure",args:3,hidden:true},
 acmJournal:{role:"structure",args:1,hidden:true},acmVolume:{role:"structure",args:1,hidden:true},
 acmNumber:{role:"structure",args:1,hidden:true},acmArticle:{role:"structure",args:1,hidden:true},
 setcopyright:{role:"structure",args:1,hidden:true},settopmatter:{role:"structure",args:1,hidden:true},
 bibliographystyle:{role:"structure",args:1,hidden:true},bibliography:{role:"structure",args:1,hidden:true},
 addbibresource:{role:"structure",args:1,hidden:true},
};
export const LAYOUT_COMMANDS=new Set(["begingroup","endgroup","tiny","scriptsize","footnotesize","small","normalsize","large","Large","LARGE","huge","Huge","selectfont","centering","raggedright","raggedleft","maketitle","IEEEdisplaynontitleabstractindextext","IEEEpeerreviewmaketitle","twocolumn","onecolumn","appendix","appendices","newpage","clearpage","cleardoublepage","pagebreak","nopagebreak","linenumbers","nolinenumbers","printbibliography","tableofcontents","endinput"]);
export const PROSE_METADATA_COMMANDS:Record<string,PresentationRole>={keywords:"keywords",keyword:"keywords",abstract:"abstract"};
const REMOVE_ONE=new Set(["corref","fnref","tnoteref","label","thanks","email","ead","orcid","orcidID","inst","IEEEauthorrefmark","footnotemark","footnote"]);
/** Plain display projection only. No macro expansion. Known wrappers produce
 * readable metadata; unknown wrappers remain textual but are never editable. */
export function metadataText(source:string,role:PresentationRole):string{
 let t=stripLatexComments(source),out="";
 // Empty Elsevier affiliation key/value fields are removed; names of keys never shown.
 if(role==="affiliation")t=t.replace(/\b(?:organization|addressline|city|postcode|state|country)\s*=\s*\{\s*\}/gu,"").replace(/\b(?:organization|addressline|city|postcode|state|country)\s*=/gu,"");
 for(let i=0;i<t.length;){
  if(t[i]==="\\"){
   const m=/^\\([A-Za-z@]+\*?|.)/u.exec(t.slice(i));
   if(!m){i++;continue;}
   const name=m[1].replace(/\*$/u,"");i+=m[0].length;
   if(REMOVE_ONE.has(name)){
    while(i<t.length&&/\s/u.test(t[i]))i++;
    if(t[i]==="{"){let d=1;i++;while(i<t.length&&d){if(t[i]==="\\"){i+=2;continue;}if(t[i]==="{")d++;if(t[i]==="}")d--;i++;}}
    continue;
   }
   if(name==="and"||name==="sep"||name==="\\"||name==="newline"){out+="; ";continue;}
   if(name==="LaTeX"||name==="TeX"||name==="LaTeXe"){out+=name==="LaTeXe"?"LaTeX2e":name;continue;}
   if(m[1].length===1&&!/[A-Za-z@]/u.test(m[1])){out+=m[1];continue;}
   // Names wrapped in publisher macros such as fnm, sur, IEEEauthorblockN/A.
   out+=" ";continue;
  }
  if(t[i]==="{"||t[i]==="}")out+=" ";
  else if(t[i]==="~")out+=" ";
  else out+=t[i];
  i++;
 }
 return out.replace(/\s+/gu," ").replace(/\s+([,;])/gu,"$1").replace(/(?:\s*[,;]\s*){2,}/gu,", ").replace(/^[\s,;]+|[\s,;]+$/gu,"").trim();
}
export function metadataPresentation(role:PresentationRole,source:string,alwaysHidden=false):BlockPresentation{
 const text=metadataText(source,role);
 return {role,...(alwaysHidden||!text?{hidden:true}:{text})};
}

