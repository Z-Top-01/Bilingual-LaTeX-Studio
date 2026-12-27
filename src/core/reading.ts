import type {SourceBlock} from './sourcemap';

/** Semantic non-reading source regions are structural data, never ordinary
 * prose or user macro invocation previews. Do not infer this from arbitrary
 * readonly status: a real unrecognized body macro may be meaningful. */
export function isNonReadingSource(source:Pick<SourceBlock,'kind'|'presentation'>):boolean {
  return source.kind==='comment'||source.presentation?.hidden===true||source.presentation?.role==='structure';
}

/** A file reached only through a proven preamble include is not a body
 * fragment. Permit only parser-recognized genuine frontmatter metadata. */
export function isPreambleReadingMetadata(source:Pick<SourceBlock,'kind'|'presentation'|'source'>):boolean {
  if(isNonReadingSource(source))return false;
  if(source.presentation?.metadata&&!source.presentation.metadata.continuation)return true;
  const role=source.presentation?.role??source.kind;
  return (role==='title'&&/^\s*\\title(?![A-Za-z@])/u.test(source.source))||
    (role==='author'&&/^\s*\\(?:author|authorname|IEEEauthorblockN)(?![A-Za-z@])/u.test(source.source))||
    (role==='affiliation'&&/^\s*\\(?:affiliation|address|affil|institute|IEEEauthorblockA|corres)(?![A-Za-z@])/u.test(source.source));
}
