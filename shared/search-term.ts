import { collapseWhitespace } from './text.ts';

/** Keeps only the characters job titles use; undefined when no letter or digit is left. */
export function searchTerm(text = '') {
  const term = collapseWhitespace(
    text
      .replaceAll('\u2019', "'")
      .replace(/[^\p{L}\p{M}\p{N} \-/+#.&',]/gu, ' '),
  );
  return /[\p{L}\p{N}]/u.test(term) ? term : undefined;
}
