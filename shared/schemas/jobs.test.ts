import { describe, expect, test } from 'bun:test';
import { dataFor, errorsFor } from '../../test/validation.ts';
import { worstCaseResume } from '../../test/worst-case-resume.ts';
import { z } from '../zod.ts';
import {
  BoundedJobMatchAnalysisSchema,
  JOB_SEARCH_REQUEST_SIZE,
  JobMatchAnalysisSchema,
  jobSearchRequestSchema,
  jobSearchResponseSchema,
  jobSearchTexts,
} from './jobs.ts';

const job = {
  jobTitle: 'Warehouse Associate',
  employer: 'Acme',
  city: 'Denver',
  state: 'CO',
  startDate: '2020',
  currentlyEmployed: true,
};
const request = {
  area: 'denver-metro',
  workMode: 'any',
  resume: { experience: [job] },
};
const accepts = (value: unknown) =>
  z.safeParse(jobSearchRequestSchema, value).success;

function largestRequest(character = 'x') {
  const {
    experience = [],
    education = [],
    skills,
    summary,
  } = worstCaseResume(character);
  return {
    area: 'fort-collins-northern-co',
    workMode: 'hybrid',
    targetRole: character.repeat(120),
    resume: {
      experience: experience.map(({ jobId: _, ...entry }) => entry),
      education: education.map(({ educationId: _, ...entry }) => entry),
      skills,
      summary,
    },
  };
}

describe('job search request', () => {
  test('accepts each Section alone', () => {
    for (const resume of [
      { experience: [job] },
      { education: [{ educationLevel: 'GED' }] },
      { skills: { expertRecommended: [], other: ['Forklift'] } },
      { summary: { summary: 'Reliable.' } },
    ])
      expect(accepts({ ...request, resume })).toBe(true);
  });

  test('trims the target role and treats a blank one as absent', () => {
    expect(
      dataFor(jobSearchRequestSchema, {
        ...request,
        targetRole: `  ${'x'.repeat(120)}  `,
      }).targetRole,
    ).toBe('x'.repeat(120));
    expect(
      dataFor(jobSearchRequestSchema, { ...request, targetRole: '   ' })
        .targetRole,
    ).toBeUndefined();
    expect(accepts({ ...request, targetRole: 'x'.repeat(121) })).toBe(false);
  });

  test.each([
    ['contact info', { ...request.resume, info: { email: 'a@example.com' } }],
    ['a job id', { experience: [{ ...job, jobId: 'one' }] }],
    ['an education id', { education: [{ educationId: 'one' }] }],
    ['a phone number inside a job', { experience: [{ ...job, phone: '1' }] }],
    [
      'an unknown key inside Skills',
      { skills: { expertRecommended: ['A'], other: [], email: 'a' } },
    ],
    [
      'an unknown key inside Summary',
      { summary: { summary: 'A', email: 'a' } },
    ],
  ])('refuses %s', (_name, resume) => {
    expect(accepts({ ...request, resume })).toBe(false);
  });

  test('refuses unknown top-level keys, areas and work modes', () => {
    expect(accepts({ ...request, email: 'a@example.com' })).toBe(false);
    expect(accepts({ ...request, area: 'colorado-statewide' })).toBe(false);
    expect(accepts({ ...request, workMode: 'unknown' })).toBe(false);
    expect(accepts({ ...request, workMode: 'telework' })).toBe(false);
  });

  test.each([
    ['no Section', {}],
    ['only empty Sections', { experience: [], education: [] }],
    [
      'only blank text',
      {
        summary: { summary: '  ' },
        skills: { expertRecommended: [], other: [' '] },
      },
    ],
  ])('refuses a Resume with %s', (_name, resume) => {
    expect(errorsFor(jobSearchRequestSchema, { ...request, resume })).toEqual({
      resume: ['Select at least one Section with content.'],
    });
  });

  test('exposes the target role and every Resume text for filtering', () => {
    expect(
      jobSearchTexts(
        dataFor(jobSearchRequestSchema, {
          ...request,
          targetRole: 'Picker',
          resume: {
            experience: [{ ...job, details: ['Packed boxes'] }],
            skills: { expertRecommended: ['Focus'], other: [] },
            summary: { summary: 'Careful.' },
          },
        }),
      ),
    ).toEqual(
      expect.arrayContaining([
        'Picker',
        'Warehouse Associate',
        'Packed boxes',
        'Focus',
        'Careful.',
      ]),
    );
  });

  test('sizes the largest valid request', () => {
    expect(accepts(largestRequest())).toBe(true);
    expect(JOB_SEARCH_REQUEST_SIZE.stringLength).toBe(
      49_802 - 654 - 18 * 64 + 120,
    );
    const structure = JSON.stringify(largestRequest('')).replaceAll(
      'Some College',
      '',
    );
    expect(JOB_SEARCH_REQUEST_SIZE.structureBytes).toBeGreaterThanOrEqual(
      structure.length,
    );
    expect(JOB_SEARCH_REQUEST_SIZE.structureBytes).toBeLessThan(4096);
  });
});

const match = {
  candidateId: '0',
  fitLevel: 'strong',
  whyItFits: 'x'.repeat(400),
  matchedSkills: Array.from({ length: 6 }, () => 'x'.repeat(80)),
  qualificationGaps: Array.from({ length: 4 }, () => 'x'.repeat(240)),
  gapActionSection: 'skills',
};

describe('Match analysis schemas', () => {
  const bounded = (matches: unknown[]) =>
    z.safeParse(BoundedJobMatchAnalysisSchema, { matches }).success;
  const unbounded = (matches: unknown[]) =>
    z.safeParse(JobMatchAnalysisSchema, { matches }).success;

  test('both accept an analysis at every cap', () => {
    const matches = Array.from({ length: 8 }, () => match);
    expect(bounded(matches)).toBe(true);
    expect(unbounded(matches)).toBe(true);
    expect(bounded([{ ...match, gapActionSection: null }])).toBe(true);
  });

  test.each([
    ['nine matches', Array.from({ length: 9 }, () => match)],
    ['a long rationale', [{ ...match, whyItFits: 'x'.repeat(401) }]],
    ['seven skills', [{ ...match, matchedSkills: Array(7).fill('x') }]],
    ['a long skill', [{ ...match, matchedSkills: ['x'.repeat(81)] }]],
    ['five gaps', [{ ...match, qualificationGaps: Array(5).fill('x') }]],
    ['a long gap', [{ ...match, qualificationGaps: ['x'.repeat(241)] }]],
  ])('only the bounded schema refuses %s', (_name, matches) => {
    expect(unbounded(matches)).toBe(true);
    expect(bounded(matches)).toBe(false);
  });

  test('the provider schema lists every field as required and carries no size keyword', () => {
    const schema = JSON.stringify(z.toJSONSchema(JobMatchAnalysisSchema));
    expect(schema).not.toMatch(/maxLength|maxItems/);
    expect(z.toJSONSchema(JobMatchAnalysisSchema)).toMatchObject({
      properties: {
        matches: {
          items: {
            required: [
              'candidateId',
              'fitLevel',
              'whyItFits',
              'matchedSkills',
              'qualificationGaps',
              'gapActionSection',
            ],
          },
        },
      },
    });
  });
});

test('the response refuses unsafe or over-long links, over-long fields and more than eight Matched openings', () => {
  const { candidateId: _, ...analysis } = match;
  const opening = {
    id: 'usajobs:0123456789abcdef',
    title: 'Clerk',
    employer: 'Agency',
    location: 'Denver, Colorado',
    workMode: 'unknown',
    provider: 'usajobs',
    source: 'USAJOBS',
    sourceUrl: 'https://www.usajobs.gov/job/1',
    urlType: 'direct_employer',
    fairChance: 'unknown',
    match: analysis,
  };
  const response = (results: unknown[]) =>
    z.safeParse(jobSearchResponseSchema, {
      searchedAt: '2026-01-02T00:00:00.000Z',
      partialSources: false,
      attributions: [
        {
          provider: 'usajobs',
          label: 'USAJOBS',
          url: 'https://www.usajobs.gov',
        },
      ],
      results,
    }).success;
  expect(response([])).toBe(true);
  expect(response(Array(8).fill(opening))).toBe(true);
  expect(response(Array(9).fill(opening))).toBe(false);
  expect(
    response([{ ...opening, sourceUrl: 'http://www.usajobs.gov/job/1' }]),
  ).toBe(false);
  for (const [field, limit] of [
    ['title', 200],
    ['employer', 200],
    ['location', 200],
    ['source', 100],
    ['compensation', 80],
  ] as const) {
    const cut = { ...opening, [field]: 'x'.repeat(limit) };
    expect(response([cut])).toBe(true);
    expect(response([{ ...cut, [field]: 'x'.repeat(limit + 1) }])).toBe(false);
  }
  const link = 'https://www.usajobs.gov/'.padEnd(2_048, 'a');
  expect(response([{ ...opening, sourceUrl: link }])).toBe(true);
  expect(response([{ ...opening, sourceUrl: `${link}a` }])).toBe(false);
  for (const userinfo of ['www.usajobs.gov@', ':secret@'])
    expect(
      response([
        { ...opening, sourceUrl: `https://${userinfo}phishing.example/1` },
      ]),
    ).toBe(false);
});
