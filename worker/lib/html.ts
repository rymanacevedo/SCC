import { collapseWhitespace } from '../../shared/text.ts';

const INLINE_TAG = /<\/?(?:a|b|em|font|i|mark|span|strong|u)(?:\s[^<>]*)?>/gi;
const TAG = /<[/!]?[a-z-][^<>]*>/gi;
const ENTITY = /&(?:#(\d{1,7})|#x([\da-f]{1,6})|([a-z]\w{1,7}));/gi;

const NAMED: Readonly<Record<string, string>> = {
  amp: '&',
  apos: "'",
  bull: '•',
  cent: '¢',
  copy: '©',
  deg: '°',
  eacute: 'é',
  euro: '€',
  frac12: '½',
  gt: '>',
  hellip: '…',
  laquo: '«',
  ldquo: '“',
  lsquo: '‘',
  lt: '<',
  mdash: '—',
  middot: '·',
  nbsp: ' ',
  ndash: '–',
  ntilde: 'ñ',
  pound: '£',
  quot: '"',
  raquo: '»',
  rdquo: '”',
  reg: '®',
  rsquo: '’',
  times: '×',
  trade: '™',
};

const WINDOWS_1252: Readonly<Record<number, string>> = {
  133: '…',
  145: '‘',
  146: '’',
  147: '“',
  148: '”',
  149: '•',
  150: '–',
  151: '—',
  153: '™',
};

function character(code: number) {
  const valid =
    code > 0 && code <= 0x10ffff && !(code >= 0xd800 && code <= 0xdfff);
  return valid ? (WINDOWS_1252[code] ?? String.fromCodePoint(code)) : '\ufffd';
}

const withoutTags = (html: string) =>
  html.replace(INLINE_TAG, '').replace(TAG, ' ');

/**
 * The text of an HTML fragment on one line. Tags are removed whether they
 * arrive as markup or as entities; an unknown entity is kept as written.
 */
export function plainText(html: string) {
  const decoded = withoutTags(html).replace(
    ENTITY,
    (entity: string, decimal?: string, hex?: string, name?: string) => {
      if (decimal) return character(Number(decimal));
      if (hex) return character(Number.parseInt(hex, 16));
      const key = name?.toLowerCase() ?? '';
      return Object.hasOwn(NAMED, key) ? NAMED[key] : entity;
    },
  );
  return collapseWhitespace(withoutTags(decoded));
}
