import { describe, expect, test } from 'bun:test';
import { dataFor, errorsFor } from '../../test/validation.ts';
import { userIssueReportSchema } from '../errorReporting.ts';
import { BaseEducationSchema } from './education.ts';
import { BaseExperienceSchema } from './experience.ts';
import { generationRequestSchema } from './generation.ts';
import { PersonalInfoSchema } from './info.ts';
import { SummarySchema } from './summary.ts';
import { UserSchema } from './user.ts';

describe('Generation request', () => {
  test('keeps Zod default messages in the field errors', () => {
    expect(errorsFor(generationRequestSchema, { prompt: '' })).toEqual({
      prompt: ['Too small: expected string to have >=1 characters'],
    });
    expect(errorsFor(generationRequestSchema, {})).toEqual({
      prompt: ['Invalid input: expected string, received undefined'],
    });
  });
});

describe('Personal info', () => {
  test('reports every invalid field', () => {
    expect(
      errorsFor(PersonalInfoSchema, {
        firstName: '',
        lastName: '',
        city: '',
        state: 'N',
        zipCode: '123',
        phone: '555-12',
        email: 'x',
      }),
    ).toEqual({
      firstName: ['First name is required'],
      lastName: ['Last name is required'],
      city: ['City is required'],
      state: ['State is required'],
      zipCode: ['Invalid ZIP code'],
      phone: ['Phone number must be 10 digits'],
      email: ['Invalid email address'],
    });
  });

  test('strips dashes from the phone number', () => {
    expect(
      dataFor(PersonalInfoSchema, {
        firstName: 'Ada',
        lastName: 'Lovelace',
        city: 'Austin',
        state: 'TX',
        zipCode: '12345',
        phone: '555-123-4567',
        email: 'ada@example.com',
      }),
    ).toEqual({
      firstName: 'Ada',
      lastName: 'Lovelace',
      city: 'Austin',
      state: 'TX',
      zipCode: '12345',
      phone: '5551234567',
      email: 'ada@example.com',
    });
  });

  const person = {
    firstName: 'Ada',
    lastName: 'Lovelace',
    city: 'Austin',
    state: 'TX',
    zipCode: '12345',
    email: 'ada@example.com',
  };

  test('stores raw 10 digits from standard phone punctuation', () => {
    for (const phone of [
      '720-775-5473',
      '(720) 775-5473',
      '720 775 5473',
      '720.775.5473',
      '7207755473',
    ])
      expect(dataFor(PersonalInfoSchema, { ...person, phone }).phone).toBe(
        '7207755473',
      );
  });

  test('phone stays optional: missing, empty and whitespace-only pass', () => {
    expect(dataFor(PersonalInfoSchema, person).phone).toBeUndefined();
    expect(dataFor(PersonalInfoSchema, { ...person, phone: '' }).phone).toBe(
      '',
    );
    expect(dataFor(PersonalInfoSchema, { ...person, phone: '   ' }).phone).toBe(
      '',
    );
  });

  test('rejects letters and wrong digit counts', () => {
    for (const phone of ['abc', 'abc7207755473', '720-77', '1-720-775-5473'])
      expect(errorsFor(PersonalInfoSchema, { ...person, phone })).toEqual({
        phone: ['Phone number must be 10 digits'],
      });
  });
});

test('Summary requires 50 characters', () => {
  expect(errorsFor(SummarySchema, { summary: 'short' })).toEqual({
    summary: ['Summary should be at least 50 characters'],
  });
});

describe('Experience', () => {
  const job = {
    jobId: 'job-1',
    jobTitle: 'Clerk',
    employer: 'Acme',
    city: 'Austin',
    state: 'TX',
  };

  test('reports every invalid field', () => {
    expect(
      errorsFor(BaseExperienceSchema, {
        jobId: '',
        jobTitle: '',
        employer: '',
        city: '',
        state: '',
        startDate: '',
        endDate: 'nope',
        currentlyEmployed: 'x',
      }),
    ).toEqual({
      jobId: ['Too small: expected string to have >=1 characters'],
      jobTitle: ['Job Title is required.'],
      employer: ['Employer is required.'],
      city: ['City is required.'],
      state: ['State is required.'],
      startDate: ['Start date is required.'],
      endDate: ['Invalid end date format'],
      currentlyEmployed: ['Invalid input: expected boolean, received string'],
    });
  });

  test('rejects a start date in the future', () => {
    expect(
      errorsFor(BaseExperienceSchema, {
        ...job,
        startDate: '2999-01',
        endDate: '',
      }),
    ).toEqual({ startDate: ['Start date cannot be in the future.'] });
  });

  test('parses dates and defaults currently employed', () => {
    expect(
      dataFor(BaseExperienceSchema, {
        ...job,
        startDate: '2020-01',
        details: ['Stocked shelves'],
      }),
    ).toEqual({
      ...job,
      startDate: new Date('2020-01-01T00:00:00.000Z'),
      endDate: undefined,
      currentlyEmployed: false,
      details: ['Stocked shelves'],
    });
  });
});

describe('Education', () => {
  test('reports every invalid field', () => {
    expect(
      errorsFor(BaseEducationSchema, {
        schoolName: '',
        educationLevel: 'Nope',
        graduationDate: '20',
      }),
    ).toEqual({
      schoolName: ['School Name is required.'],
      educationLevel: ['Invalid input'],
      graduationDate: [
        'Graduation Year must be a four-digit year.',
        'Graduation Year must be 1900 or later.',
      ],
    });
  });

  test('bounds the graduation year', () => {
    const entry = { schoolName: 'Austin High', educationLevel: 'GED' };
    expect(
      errorsFor(BaseEducationSchema, { ...entry, graduationDate: '1800' }),
    ).toEqual({ graduationDate: ['Graduation Year must be 1900 or later.'] });
    expect(
      errorsFor(BaseEducationSchema, { ...entry, graduationDate: '2100' }),
    ).toEqual({ graduationDate: ['Graduation Year must be 2099 or earlier.'] });
  });

  test('fills optional answers with their defaults', () => {
    expect(
      dataFor(BaseEducationSchema, {
        schoolName: 'UT Austin',
        educationLevel: 'PhD',
      }),
    ).toEqual({
      schoolName: 'UT Austin',
      educationLevel: 'PhD',
      degree: '',
      location: '',
      graduationDate: undefined,
      currentlyEnrolled: false,
    });
  });
});

test('Issue reports keep Zod default messages', () => {
  expect(
    errorsFor(userIssueReportSchema, {
      timestamp: 'x',
      url: 'nope',
    }),
  ).toEqual({
    timestamp: ['Invalid ISO datetime'],
    url: ['Invalid URL'],
  });
});

describe('Unified caps on Builder answers', () => {
  const person = {
    firstName: 'Ada',
    lastName: 'Lovelace',
    city: 'Austin',
    state: 'TX',
    zipCode: '12345',
    email: 'ada@example.com',
  };
  const job = {
    jobId: 'job-1',
    jobTitle: 'Clerk',
    employer: 'Acme',
    city: 'Austin',
    state: 'TX',
    startDate: '2020-01',
  };
  const school = { schoolName: 'Austin High', educationLevel: 'Bachelors' };

  test('Info answers report their caps as Field errors', () => {
    expect(
      errorsFor(PersonalInfoSchema, {
        ...person,
        firstName: 'x'.repeat(101),
        lastName: 'x'.repeat(101),
        city: 'x'.repeat(101),
        state: 'x'.repeat(51),
        email: `${'x'.repeat(243)}@example.com`,
      }),
    ).toEqual({
      firstName: ['First name must be 100 characters or fewer.'],
      lastName: ['Last name must be 100 characters or fewer.'],
      city: ['City must be 100 characters or fewer.'],
      state: ['State must be 50 characters or fewer.'],
      email: ['Email must be 254 characters or fewer.'],
    });
    expect(
      dataFor(PersonalInfoSchema, {
        ...person,
        firstName: 'x'.repeat(100),
        state: 'x'.repeat(50),
      }).firstName,
    ).toHaveLength(100);
  });

  test('Experience answers report their caps as Field errors', () => {
    expect(
      errorsFor(BaseExperienceSchema, {
        ...job,
        jobId: 'x'.repeat(65),
        jobTitle: 'x'.repeat(151),
        employer: 'x'.repeat(151),
        city: 'x'.repeat(101),
        state: 'x'.repeat(51),
        details: Array(7).fill('ok'),
      }),
    ).toEqual({
      jobId: ['Too big: expected string to have <=64 characters'],
      jobTitle: ['Job Title must be 150 characters or fewer.'],
      employer: ['Employer must be 150 characters or fewer.'],
      city: ['City must be 100 characters or fewer.'],
      state: ['State must be 50 characters or fewer.'],
      details: ['You can add up to six details.'],
    });
    expect(
      errorsFor(BaseExperienceSchema, { ...job, details: ['x'.repeat(401)] }),
    ).toEqual({
      details: ['Each detail must be 400 characters or fewer.'],
    });
  });

  test('Education answers report their caps as Field errors', () => {
    expect(
      errorsFor(BaseEducationSchema, {
        ...school,
        schoolName: 'x'.repeat(151),
        degree: 'x'.repeat(151),
        location: 'x'.repeat(151),
      }),
    ).toEqual({
      schoolName: ['School Name must be 150 characters or fewer.'],
      degree: ['Degree must be 150 characters or fewer.'],
      location: ['Location must be 150 characters or fewer.'],
    });
  });

  test('Summary reports its cap as a Field error', () => {
    expect(errorsFor(SummarySchema, { summary: 'x'.repeat(2001) })).toEqual({
      summary: ['Summary must be 2000 characters or fewer.'],
    });
    expect(
      dataFor(SummarySchema, { summary: 'x'.repeat(2000) }).summary,
    ).toHaveLength(2000);
  });

  test('answers at every cap are saveable in the User', () => {
    const { startDate, endDate, ...role } = dataFor(BaseExperienceSchema, {
      ...job,
      jobId: 'x'.repeat(64),
      jobTitle: 'x'.repeat(150),
      employer: 'x'.repeat(150),
      city: 'x'.repeat(100),
      state: 'x'.repeat(50),
      endDate: '2021-01',
      details: Array.from({ length: 6 }, (_, index) =>
        `${index}`.padEnd(400, 'x'),
      ),
    });
    const user = {
      info: dataFor(PersonalInfoSchema, {
        ...person,
        firstName: 'x'.repeat(100),
        lastName: 'x'.repeat(100),
        city: 'x'.repeat(100),
        state: 'x'.repeat(50),
        zipCode: '12345-6789',
        phone: '(720) 775-5473',
        email: `${'x'.repeat(64)}@${'y'.repeat(63)}.${'z'.repeat(63)}.${'w'.repeat(61)}`,
      }),
      experience: Array(15).fill({
        ...role,
        startDate: startDate.toISOString(),
        endDate: endDate?.toISOString(),
      }),
      education: Array(3).fill({
        educationId: 'x'.repeat(64),
        ...dataFor(BaseEducationSchema, {
          ...school,
          schoolName: 'x'.repeat(150),
          degree: 'x'.repeat(150),
          location: 'x'.repeat(150),
          graduationDate: '2020',
        }),
      }),
      summary: dataFor(SummarySchema, { summary: 'x'.repeat(2000) }),
    };
    expect(user.info.email).toHaveLength(254);
    expect(UserSchema.safeParse(user).success).toBe(true);
  });
});
