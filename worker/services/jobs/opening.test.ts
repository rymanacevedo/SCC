import { expect, test } from 'bun:test';
import {
  type CandidateOpening,
  canonicalUrl,
  parseSourceDate,
  selectCandidates,
} from './opening.ts';

const searchedAt = new Date('2026-01-10T12:00:00.000Z');
const opening = (overrides: Partial<CandidateOpening>): CandidateOpening => ({
  title: 'Picker',
  employer: 'Acme',
  location: 'Denver, CO',
  workMode: 'unknown',
  provider: 'jsearch',
  source: 'example.com',
  sourceUrl: 'https://example.com/1',
  urlType: 'vendor_redirect',
  fairChance: 'unknown',
  description: 'Packs boxes.',
  places: [{ city: 'Denver', state: 'CO' }],
  ...overrides,
});
const select = (openings: CandidateOpening[]) =>
  selectCandidates(openings, {
    area: 'denver-metro',
    workMode: 'any',
    searchedAt,
  }).candidates;

test('a direct link outranks pay, pay outranks length and length outranks recency', () => {
  const copies = [
    opening({ postedAt: '2026-01-01T00:00:00.000Z' }),
    opening({
      sourceUrl: 'https://example.com/2',
      postedAt: '2026-01-09T00:00:00.000Z',
    }),
    opening({
      sourceUrl: 'https://example.com/3',
      description: 'Packs and ships boxes.',
    }),
    opening({ sourceUrl: 'https://example.com/4', compensation: '$20' }),
    opening({
      sourceUrl: 'https://example.com/5',
      urlType: 'direct_employer',
    }),
  ];
  for (const kept of [1, 2, 3, 4, 5])
    expect(
      select(copies.slice(0, kept)).map(({ sourceUrl }) => sourceUrl),
    ).toEqual([`https://example.com/${kept}`]);
});

test('Openings with no employer are not copies of each other', () => {
  expect(
    select([
      opening({ employer: '' }),
      opening({ employer: '', sourceUrl: 'https://example.com/2' }),
    ]),
  ).toHaveLength(2);
});

test('keeps at most twenty Openings and 600 characters of each description', () => {
  const pool = select(
    Array.from({ length: 25 }, (_, index) =>
      opening({
        title: `Picker ${index}`,
        sourceUrl: `https://example.com/${index}`,
        description: ` a \n b ${'x'.repeat(700)}`,
      }),
    ),
  );
  expect(pool.map(({ title }) => title)).toEqual(
    Array.from({ length: 20 }, (_, index) => `Picker ${index}`),
  );
  expect(pool[0].description).toBe(`a b ${'x'.repeat(596)}`);
});

test.each([
  [20, 20, 5, 15],
  [10, 20, 5, 15],
  [2, 20, 2, 18],
  [20, 3, 17, 3],
  [0, 25, 0, 20],
  [25, 0, 20, 0],
  [4, 6, 4, 6],
])(
  'of %p federal and %p private Openings the pool keeps %p and %p',
  (federal, privateSector, keptFederal, keptPrivate) => {
    const from = (provider: 'usajobs' | 'jsearch', count: number) =>
      Array.from({ length: count }, (_, index) =>
        opening({
          provider,
          title: `${provider} ${index}`,
          sourceUrl: `https://example.com/${provider}/${index}`,
        }),
      );
    const pool = select([
      ...from('usajobs', federal),
      ...from('jsearch', privateSector),
    ]);
    const kept = (provider: string) =>
      pool.filter((candidate) => candidate.provider === provider).length;
    expect([kept('usajobs'), kept('jsearch')]).toEqual([
      keptFederal,
      keptPrivate,
    ]);
  },
);

test('a link is identified without its port, fragment, tracking or trailing slash', () => {
  expect(
    canonicalUrl(
      'https://Example.com:443/job/1/?b=2&utm_source=x&utm_medium=y&a=1#apply',
    ),
  ).toBe('https://example.com/job/1?a=1&b=2');
  expect(canonicalUrl('http://example.com/job/1')).toBeUndefined();
  expect(canonicalUrl('mailto:jobs@example.com')).toBeUndefined();
});

test.each([
  ['2023-09-15T12:55:35.3870000', '2023-09-15T12:55:35.387Z'],
  ['2026-01-20', '2026-01-20T00:00:00.000Z'],
  ['2026-01-20T10:00:00-07:00', '2026-01-20T17:00:00.000Z'],
  ['2026-01-20T10:00:00+0000', '2026-01-20T10:00:00.000Z'],
  ['2026-01-20T10:00:00-0700', '2026-01-20T17:00:00.000Z'],
  ['2026-01-20T22:00:00-07:00', '2026-01-21T05:00:00.000Z'],
  ['2024-02-29', '2024-02-29T00:00:00.000Z'],
  ['2028-02-29T23:59:59Z', '2028-02-29T23:59:59.000Z'],
  ['2026-02-30', undefined],
  ['2026-02-30T12:00:00Z', undefined],
  ['2025-02-29', undefined],
  ['2026-04-31', undefined],
  ['2026-13-40', undefined],
  ['Open until filled', undefined],
  [null, undefined],
])('reads the source date %p as %p', (value, expected) => {
  expect(parseSourceDate(value)).toBe(expected as string);
});
