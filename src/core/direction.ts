/** Direction is the source language followed by the mirror language.
 * Missing persisted v1 values always mean English source / Chinese mirror;
 * invalid values fail closed rather than being silently treated as legacy. */
export type TranslationDirection="en-to-zh"|"zh-to-en";
export function storedDirection(value:unknown):TranslationDirection|undefined{
 return value===undefined?"en-to-zh":value==="en-to-zh"||value==="zh-to-en"?value:undefined;
}
export function isTranslationDirection(value:unknown):value is TranslationDirection{return value==="en-to-zh"||value==="zh-to-en";}
