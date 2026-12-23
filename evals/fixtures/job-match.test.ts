import { describe, expect, test } from 'bun:test';
import { jobSearchRequestSchema } from '../../shared/schemas/jobs.ts';
import { selectCandidates } from '../../worker/services/jobs/opening.ts';
import { FIXTURE_SEARCHED_AT, jobMatchFixtures } from './job-match.ts';

const count = (values: string[], value: string) =>
  values.filter((candidate) => candidate === value).length;

const providersOf = (label: string) => {
  const fixture = jobMatchFixtures.find((entry) => entry.label === label);
  if (!fixture) throw new Error(`No fixture ${label}`);
  return [...new Set(fixture.input.openings.map(({ provider }) => provider))];
};

describe('Match analysis corpus', () => {
  test('has 8 personas, 3 provider mixes and 4 edge cases', () => {
    const categories = jobMatchFixtures.map(({ category }) => category);

    expect(new Set(jobMatchFixtures.map(({ label }) => label)).size).toBe(15);
    expect(count(categories, 'persona')).toBe(8);
    expect(count(categories, 'provider-mix')).toBe(3);
    expect(count(categories, 'edge-case')).toBe(4);
  });

  test('covers several Colorado areas and every work mode', () => {
    const areas = new Set(jobMatchFixtures.map(({ input }) => input.area));
    const workModes = new Set(
      jobMatchFixtures.map(({ input }) => input.workMode),
    );

    expect(areas.size).toBeGreaterThanOrEqual(6);
    expect([...workModes].toSorted()).toEqual([
      'any',
      'hybrid',
      'onsite',
      'remote',
    ]);
  });

  test('covers each provider combination a search can return', () => {
    expect(providersOf('mix-jsearch-usajobs')).toEqual(['jsearch', 'usajobs']);
    expect(providersOf('mix-jooble-failover')).toEqual(['jooble', 'usajobs']);
    expect(providersOf('mix-usajobs-only-partial')).toEqual(['usajobs']);
  });

  test.each(jobMatchFixtures)(
    '$label is a search the Worker could run',
    ({ input }) => {
      const { openings, ...request } = input;

      expect(jobSearchRequestSchema.parse(request)).toEqual(request);
      expect(openings.length).toBeGreaterThanOrEqual(10);
      expect(openings.length).toBeLessThanOrEqual(20);
      expect(
        selectCandidates(openings, {
          area: input.area,
          workMode: input.workMode,
          searchedAt: new Date(FIXTURE_SEARCHED_AT),
        }).candidates,
      ).toEqual(openings);
    },
  );

  test.each(jobMatchFixtures)(
    '$label keeps each provider within its result limit and text shape',
    ({ input: { openings } }) => {
      const from = (name: string) =>
        openings.filter(({ provider }) => provider === name);

      expect(from('jsearch').length).toBeLessThanOrEqual(10);
      expect(from('usajobs').length).toBeLessThanOrEqual(10);
      for (const { workMode } of from('jsearch'))
        expect(['remote', 'unknown']).toContain(workMode);
      for (const { workMode } of from('usajobs'))
        expect(['remote', 'telework', 'onsite', 'unknown']).toContain(workMode);
      expect(from('jsearch').length * from('jooble').length).toBe(0);
      for (const { description } of [...from('jsearch'), ...from('usajobs')]) {
        expect(description.length).toBeGreaterThanOrEqual(599);
        expect(description.length).toBeLessThanOrEqual(600);
      }
      for (const { description } of from('jooble')) {
        expect(description.length).toBeGreaterThanOrEqual(211);
        expect(description.length).toBeLessThanOrEqual(288);
        expect(description).not.toMatch(/<\/?[a-z][^>]*>|&[a-z#0-9]+;/i);
      }
    },
  );

  test('holds no real links, email addresses or phone numbers', () => {
    for (const { input } of jobMatchFixtures) {
      for (const { sourceUrl } of input.openings)
        expect(new URL(sourceUrl).hostname).toBe('jobs.example.com');
      expect(JSON.stringify(input)).not.toMatch(
        /[\w.]+@[\w.]+|\(?\d{3}\)?[-. ]\d{3}[-. ]\d{4}/,
      );
    }
  });

  test('names each forbidden Opening exactly once in its pool', () => {
    for (const { input, expected } of jobMatchFixtures)
      for (const title of expected?.neverMatch ?? [])
        expect(
          count(
            input.openings.map((opening) => opening.title),
            title,
          ),
        ).toBe(1);
  });
});
