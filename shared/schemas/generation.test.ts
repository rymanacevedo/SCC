import { expect, test } from 'bun:test';
import { zodSchema } from 'ai';
import {
  BoundedExperienceSchema,
  BoundedSkillsSchema,
  BoundedSummarySchema,
  ExperienceSchema,
  generationRequestSchema,
  MAX_PROMPT_LENGTH,
  SkillsSchema,
  summaryRequestSchema,
  SummarySchema,
} from './generation.ts';

const jsonSchemaFor = async (schema: Parameters<typeof zodSchema>[0]) =>
  await zodSchema(schema).jsonSchema;

const suggestions = (kind: string) => ({
  $schema: 'http://json-schema.org/draft-07/schema#',
  type: 'object',
  properties: {
    expertRecommended: {
      type: 'array',
      items: { type: 'string' },
      description: `The top 5 ${kind} necessary for the job.`,
    },
    other: {
      type: 'array',
      items: {
        type: 'string',
        description: `The other ${kind} necessary for the job.`,
      },
    },
  },
  required: ['expertRecommended', 'other'],
  additionalProperties: false,
});

test('the model is asked for summaries with their descriptions', async () => {
  expect(await jsonSchemaFor(SummarySchema)).toEqual({
    $schema: 'http://json-schema.org/draft-07/schema#',
    type: 'array',
    description:
      'Aim for three distinct standalone Summary Suggestions grounded only in the supplied experience, or one to two when evidence cannot support three.',
    items: {
      type: 'object',
      properties: {
        title: {
          type: 'string',
          description:
            'A short transferable strength heading that frames the summary arc (e.g., Communication, Reliability, Organization).',
        },
        text: {
          type: 'string',
          description:
            'A cohesive 2–3 sentence transferable Professional Summary arc in implied first person: open with broad transferable positioning, highlight grounded value or impact drawn only from supplied experience (citing years, scale, or metrics only when supplied), and convey transferable focus areas for how this helps teams, customers, or operations. Use a conservative 2-sentence draft for sparse title-only inputs. Omit personal pronouns, specific past job titles, employers, duty lists, tools, buzzwords, and unsupported claims.',
        },
      },
      required: ['title', 'text'],
      additionalProperties: false,
    },
  });
});

test('a summary request accepts optional bounded previous Suggestions', () => {
  expect(summaryRequestSchema.safeParse({ prompt: 'job' }).success).toBe(true);
  expect(
    summaryRequestSchema.safeParse({
      prompt: 'job',
      previous: [
        {
          title: 'Communication',
          text: 'Helps new teammates learn procedures.',
        },
      ],
    }).success,
  ).toBe(true);
  expect(
    summaryRequestSchema.safeParse({
      prompt: 'job',
      previous: [{ title: 'x'.repeat(2_001), text: 'Valid' }],
    }).success,
  ).toBe(false);
});

test('the model is asked for skills with their descriptions', async () => {
  const expected = suggestions('skills');
  expected.properties.expertRecommended.description =
    'Five most relevant transferable soft skills, one per label, up to four words each.';
  expected.properties.other.items.description =
    'An additional distinct soft skill, up to four words. Return five alternatives.';
  expect(await jsonSchemaFor(SkillsSchema)).toEqual(expected);
});

test('the model is asked for experience with their descriptions', async () => {
  expect(await jsonSchemaFor(ExperienceSchema)).toEqual(
    suggestions('experience'),
  );
});

test('a Generation request prompt is accepted up to its cap and refused one character over', () => {
  expect(MAX_PROMPT_LENGTH).toBe(50_000);
  const at = generationRequestSchema.safeParse({ prompt: 'x'.repeat(50_000) });
  expect(at.success).toBe(true);
  const over = generationRequestSchema.safeParse({
    prompt: 'x'.repeat(50_001),
  });
  expect(over.success).toBe(false);
  expect(generationRequestSchema.safeParse({ prompt: '' }).success).toBe(false);
});

const strings = (count: number, length = 10) =>
  Array.from({ length: count }, () => 'x'.repeat(length));
const summaries = (count: number, length = 10) =>
  strings(count, length).map((text) => ({ title: text, text }));

for (const [name, schema] of [
  ['skills', BoundedSkillsSchema],
  ['experience', BoundedExperienceSchema],
] as const)
  test(`bounded ${name} accepts 50 items of 2,000 characters and refuses one more of either`, () => {
    const atLimit = strings(50, 2_000);
    expect(
      schema.safeParse({ expertRecommended: atLimit, other: atLimit }).success,
    ).toBe(true);
    for (const output of [
      { expertRecommended: strings(51), other: [] },
      { expertRecommended: [], other: strings(51) },
      { expertRecommended: strings(1, 2_001), other: [] },
      { expertRecommended: [], other: strings(1, 2_001) },
    ])
      expect(schema.safeParse(output).success).toBe(false);
  });

test('bounded summaries accept 50 summaries of 2,000 characters and refuse one more of either', () => {
  expect(BoundedSummarySchema.safeParse(summaries(50, 2_000)).success).toBe(
    true,
  );
  for (const output of [
    summaries(51),
    [{ title: 'x'.repeat(2_001), text: 'Developer' }],
    [{ title: 'Developer', text: 'x'.repeat(2_001) }],
  ])
    expect(BoundedSummarySchema.safeParse(output).success).toBe(false);
});

test('the unbounded schemas the provider gets accept any size', () => {
  const huge = strings(51, 2_001);
  expect(
    SkillsSchema.safeParse({ expertRecommended: huge, other: huge }).success,
  ).toBe(true);
  expect(SummarySchema.safeParse(summaries(51, 2_001)).success).toBe(true);
});
