import { expect, test } from 'bun:test';
import { dataFor } from '../../test/validation.ts';
import { worstCaseResume } from '../../test/worst-case-resume.ts';
import { z } from '../zod.ts';
import {
  ROLE_IDEAS_REQUEST_SIZE,
  RoleIdeasSchema,
  roleIdeasRequestSchema,
  roleIdeasTexts,
} from './role-ideas.ts';

const request = { resume: { summary: { summary: 'Reliable.' } } };
const accepts = (value: unknown) =>
  z.safeParse(roleIdeasRequestSchema, value).success;

test('interests are trimmed, capped at 200 characters and absent when blank', () => {
  const interests = (value: string) =>
    dataFor(roleIdeasRequestSchema, { ...request, interests: value }).interests;
  expect(interests(`  ${'x'.repeat(200)} `)).toBe('x'.repeat(200));
  expect(interests('   ')).toBeUndefined();
  expect(accepts({ ...request, interests: 'x'.repeat(201) })).toBe(false);
});

test('refuses contact info, an empty Resume and unknown keys', () => {
  expect(accepts(request)).toBe(true);
  for (const value of [
    { resume: { ...request.resume, info: { email: 'a@example.com' } } },
    { resume: {} },
    { ...request, area: 'pueblo' },
  ])
    expect(accepts(value)).toBe(false);
});

test('exposes the interests and every Resume text for filtering', () => {
  expect(roleIdeasTexts({ ...request, interests: 'outdoors' })).toEqual([
    'outdoors',
    'Reliable.',
  ]);
});

test('sizes the largest valid request', () => {
  const largest = (character: string) => {
    const {
      experience = [],
      education = [],
      skills,
      summary,
    } = worstCaseResume(character);
    return {
      interests: character.repeat(200),
      resume: {
        experience: experience.map(({ jobId: _, ...entry }) => entry),
        education: education.map(({ educationId: _, ...entry }) => entry),
        skills,
        summary,
      },
    };
  };
  expect(accepts(largest('x'))).toBe(true);
  expect(ROLE_IDEAS_REQUEST_SIZE.stringLength).toBe(
    49_802 - 654 - 18 * 64 + 200,
  );
  expect(ROLE_IDEAS_REQUEST_SIZE.structureBytes).toBeGreaterThanOrEqual(
    JSON.stringify(largest('')).replaceAll('Some College', '').length,
  );
});

test('the provider schema requires every field and carries no size keyword', () => {
  const schema = z.toJSONSchema(RoleIdeasSchema);
  expect(JSON.stringify(schema)).not.toMatch(/maxLength|minLength|Items"/);
  expect(schema).toMatchObject({
    properties: {
      ideas: { items: { required: ['title', 'whyItTransfers'] } },
    },
  });
});
