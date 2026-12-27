import type {SourceBlock} from './sourcemap';
import {isNonReadingSource} from './reading';

/** Only independently proven publisher groups and already-rendered readonly
 * metadata are excluded from generic macro display. A normal editable title,
 * abstract or keywords block is meaningful prose. Never infer by macro name. */
export function allowsMacroOccurrence(source:Pick<SourceBlock,'kind'|'presentation'|'editable'>):boolean{
 if(isNonReadingSource(source))return false;
 const p=source.presentation;
 if(p&&'metadata' in p&&!!p.metadata)return false;
 return source.editable||!['author','affiliation','classification'].includes(p?.role??source.kind);
}
/** Paid structural classification is useful for ordinary body usage only.
 * Known local display and existing exact manual/ordinary translation paths
 * remain available for a normal unpaired title or other meaningful prose. */
export function allowsSmartMacroOccurrence(source:Pick<SourceBlock,'kind'|'presentation'|'editable'>):boolean{
 if(!allowsMacroOccurrence(source))return false;
 return !['title','author','affiliation','classification','abstract','keywords','highlight'].includes(source.presentation?.role??source.kind);
}
