import { describe, expect, test } from 'bun:test';
import { diffResume, resumeContent, submittedSections } from './resumeDiff.ts';
import type { User } from './schemas/user.ts';

const info = {
  firstName: 'Ada',
  lastName: 'Lovelace',
  city: 'Austin',
  state: 'TX',
  zipCode: '12345',
  email: 'ada@example.com',
};
const clerk = {
  jobId: 'job-1',
  jobTitle: 'Clerk',
  employer: 'Acme',
  city: 'Austin',
  state: 'TX',
  startDate: '2020-01-01T00:00:00.000Z',
  currentlyEmployed: true,
  details: ['Stocked shelves'],
};
const cook = { ...clerk, jobId: 'job-2', jobTitle: 'Cook' };
const school = { educationId: 'school-1', schoolName: 'Austin High' };
const skills = { expertRecommended: ['Typing'], other: ['Filing'] };
const summary = { summary: 'Dependable clerk with five years of experience.' };
const resume: User = {
  info,
  experience: [clerk],
  education: [school],
  skills,
  summary,
};
const described = (previous: User | undefined, next: User) =>
  diffResume(previous, next);

describe('Resume version diff', () => {
  test('the first Resume version is described as such', () => {
    expect(described(undefined, { info })).toEqual({
      empty: false,
      description: 'First version',
    });
  });

  test('a first Resume version with no submitted Sections is an empty diff', () => {
    expect(described(undefined, {})).toEqual({ empty: true });
    expect(
      described(undefined, {
        experience: [],
        education: [],
        skills: { expertRecommended: [], other: [] },
        summary: { summary: '' },
      }),
    ).toEqual({ empty: true });
  });

  test('an unchanged Resume is an empty diff', () => {
    expect(described(resume, structuredClone(resume))).toEqual({ empty: true });
  });

  test('key order and absent optional answers do not count as changes', () => {
    const reordered: User = {
      summary,
      skills: { other: ['Filing'], expertRecommended: ['Typing'] },
      education: [{ schoolName: 'Austin High', educationId: 'school-1' }],
      experience: [{ ...clerk, endDate: undefined }],
      info: { ...info, phone: undefined },
    };
    expect(described(resume, reordered)).toEqual({ empty: true });
  });

  test('a Section with nothing in it is the same as a missing Section', () => {
    expect(
      described(
        { info },
        {
          info,
          experience: [],
          education: [],
          skills: { expertRecommended: [], other: [] },
        },
      ),
    ).toEqual({ empty: true });
  });

  test.each<[string, User, User]>([
    ['Added Experience', { info }, { info, experience: [clerk] }],
    [
      'Added Experience',
      { info, experience: [clerk] },
      { info, experience: [clerk, cook] },
    ],
    ['Added Summary', { info }, { info, summary }],
    ['Updated Skills', resume, { ...resume, skills: { ...skills, other: [] } }],
    ['Updated Info', resume, { ...resume, info: { ...info, city: 'Dallas' } }],
    [
      'Updated Experience',
      resume,
      {
        ...resume,
        experience: [{ ...clerk, details: ['Stocked shelves', 'Ran a till'] }],
      },
    ],
    [
      'Updated Experience',
      { info, experience: [clerk, cook] },
      { info, experience: [cook, clerk] },
    ],
    [
      'Removed Experience',
      { info, experience: [clerk, cook] },
      { info, experience: [clerk] },
    ],
    ['Removed Education', resume, { ...resume, education: [] }],
    ['Removed Summary', resume, { ...resume, summary: undefined }],
  ])('%s', (description, previous, next) => {
    expect(described(previous, next)).toEqual({ empty: false, description });
  });

  test('several changed Sections are listed in Builder order by kind of change', () => {
    expect(
      described(
        { info, skills },
        {
          info: { ...info, city: 'Dallas' },
          skills: { ...skills, other: [] },
          summary,
        },
      ),
    ).toEqual({
      empty: false,
      description: 'Added Summary; updated Info and Skills',
    });
    expect(
      described(resume, {
        info: { ...info, city: 'Dallas' },
        experience: [{ ...clerk, jobTitle: 'Lead Clerk' }],
        education: [{ ...school, schoolName: 'Dallas High' }],
        skills,
      }),
    ).toEqual({
      empty: false,
      description: 'Updated Info, Experience and Education; removed Summary',
    });
  });

  test('a description never carries Resume content', () => {
    const result = described(resume, {
      ...resume,
      info: { ...info, firstName: 'Grace' },
    });
    expect(JSON.stringify(result)).not.toContain('Grace');
  });
});

describe('submitted Sections', () => {
  test('are the Sections with content, in Builder order', () => {
    expect(
      submittedSections({
        summary,
        skills: { expertRecommended: [], other: [] },
        experience: [],
        info,
      }),
    ).toEqual(['info', 'summary']);
    expect(submittedSections({})).toEqual([]);
  });

  test('Resume content is equal exactly when the diff is empty', () => {
    const reordered: User = {
      summary,
      info: { ...info, phone: undefined },
      experience: [],
    };
    const original: User = { info, summary };
    expect(resumeContent(reordered)).toBe(resumeContent(original));
    expect(diffResume(original, reordered)).toEqual({ empty: true });
    const edited: User = { ...original, summary: { summary: 'Changed.' } };
    expect(resumeContent(edited)).not.toBe(resumeContent(original));
  });
});
