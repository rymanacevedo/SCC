import { describe, expect, test } from 'bun:test';
import { draftSchemas, sectionSchemas, UserSchema } from './user.ts';

const accepts =
  (schema: { safeParse(value: unknown): { success: boolean } }) =>
  (value: unknown) =>
    schema.safeParse(value).success;

const info = {
  firstName: 'Ada',
  lastName: 'Lovelace',
  city: 'Austin',
  state: 'TX',
  zipCode: '12345',
  phone: '5551234567',
  email: 'ada@example.com',
};
const job = {
  jobId: 'job-1',
  jobTitle: 'Clerk',
  employer: 'Acme',
  city: 'Austin',
  state: 'TX',
  startDate: '2020-01-01T00:00:00.000Z',
  endDate: '2021-01-01T00:00:00.000Z',
  currentlyEmployed: false,
  details: ['Stocked shelves'],
};
const school = {
  educationId: 'school-1',
  schoolName: 'Austin High',
  educationLevel: 'GED',
  degree: 'Diploma',
  location: 'Austin, TX',
  graduationDate: '2020',
  currentlyEnrolled: false,
};

describe('User caps', () => {
  test.each([
    ['firstName', 100],
    ['lastName', 100],
    ['city', 100],
    ['state', 50],
    ['zipCode', 20],
    ['phone', 30],
    ['email', 254],
  ] as const)('info.%s holds at most %d characters', (field, limit) => {
    const ok = accepts(sectionSchemas.info);
    expect(ok({ ...info, [field]: 'x'.repeat(limit) })).toBe(true);
    expect(ok({ ...info, [field]: 'x'.repeat(limit + 1) })).toBe(false);
  });

  test.each([
    ['jobId', 64],
    ['jobTitle', 150],
    ['employer', 150],
    ['city', 100],
    ['state', 50],
    ['startDate', 40],
    ['endDate', 40],
  ] as const)('a role’s %s holds at most %d characters', (field, limit) => {
    const ok = accepts(sectionSchemas.experience);
    expect(ok([{ ...job, [field]: 'x'.repeat(limit) }])).toBe(true);
    expect(ok([{ ...job, [field]: 'x'.repeat(limit + 1) }])).toBe(false);
  });

  test('a role holds at most six details of 400 characters each', () => {
    const ok = accepts(sectionSchemas.experience);
    expect(ok([{ ...job, details: Array(6).fill('x'.repeat(400)) }])).toBe(
      true,
    );
    expect(ok([{ ...job, details: Array(7).fill('x') }])).toBe(false);
    expect(ok([{ ...job, details: ['x'.repeat(401)] }])).toBe(false);
  });

  test('experience holds at most 15 roles', () => {
    const ok = accepts(sectionSchemas.experience);
    const roles = (count: number) =>
      Array.from({ length: count }, (_, index) => ({
        ...job,
        jobId: `job-${index}`,
      }));
    expect(ok(roles(15))).toBe(true);
    expect(ok(roles(16))).toBe(false);
  });

  test.each([
    ['educationId', 64],
    ['schoolName', 150],
    ['degree', 150],
    ['location', 150],
    ['graduationDate', 20],
  ] as const)('a school’s %s holds at most %d characters', (field, limit) => {
    const ok = accepts(sectionSchemas.education);
    expect(ok([{ ...school, [field]: 'x'.repeat(limit) }])).toBe(true);
    expect(ok([{ ...school, [field]: 'x'.repeat(limit + 1) }])).toBe(false);
  });

  test('education holds at most three entries', () => {
    const ok = accepts(sectionSchemas.education);
    expect(ok([school, school, school])).toBe(true);
    expect(ok([school, school, school, school])).toBe(false);
  });

  test('skills hold at most six combined, 100 characters each', () => {
    const ok = accepts(sectionSchemas.skills);
    const skill = 'x'.repeat(100);
    expect(
      ok({
        expertRecommended: [skill, skill, skill, skill],
        other: [skill, skill],
      }),
    ).toBe(true);
    expect(
      ok({ expertRecommended: ['a', 'b', 'c', 'd'], other: ['e', 'f', 'g'] }),
    ).toBe(false);
    expect(ok({ expertRecommended: [], other: Array(7).fill('a') })).toBe(
      false,
    );
    expect(ok({ expertRecommended: [`${skill}x`], other: [] })).toBe(false);
  });

  test('summary holds at most 2,000 characters', () => {
    const ok = accepts(sectionSchemas.summary);
    expect(ok({ summary: 'x'.repeat(2000) })).toBe(true);
    expect(ok({ summary: 'x'.repeat(2001) })).toBe(false);
  });

  test('the User applies every Section cap', () => {
    const ok = accepts(UserSchema);
    expect(ok({ info, experience: [job], education: [school] })).toBe(true);
    expect(ok({ info: { ...info, firstName: 'x'.repeat(101) } })).toBe(false);
    expect(ok({ summary: { summary: 'x'.repeat(2001) } })).toBe(false);
  });

  test('a Draft keeps over-long typing so the Builder page can report it', () => {
    expect(
      accepts(draftSchemas.experience)({
        jobId: 'job-1',
        jobTitle: 'x'.repeat(151),
      }),
    ).toBe(true);
    expect(
      accepts(draftSchemas.education)({
        educationId: 'school-1',
        schoolName: 'x'.repeat(151),
      }),
    ).toBe(true);
  });
});
