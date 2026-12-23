import { collapseWhitespace, truncateText } from './text.ts';

/** Keeps only the characters job titles use; undefined when no letter or digit is left. */
export function searchTerm(text = '') {
  const term = collapseWhitespace(
    text
      .replaceAll('\u2019', "'")
      .replace(/[^\p{L}\p{M}\p{N} \-/+#.&',]/gu, ' '),
  );
  return /[\p{L}\p{N}]/u.test(term) ? term : undefined;
}

/** Cuts a term at the last whole word that fits. */
export function fitSearchTerm(term: string, maxLength: number) {
  if (term.length <= maxLength) return term;
  const cut = truncateText(term, maxLength);
  const end = term[cut.length] === ' ' ? cut.length : cut.lastIndexOf(' ');
  return end > 0 ? cut.slice(0, end) : cut;
}
