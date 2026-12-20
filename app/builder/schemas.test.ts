import { expect, test } from 'bun:test';
import { dataFor, errorsFor } from '../../test/validation.ts';
import { detailsFormSchema } from './details.ts';
import { skillsFormSchema } from './skills.ts';

test('details drop blank and repeated answers and cap at six', () => {
  expect(
    dataFor(detailsFormSchema, { jobId: 'job-1', details: 'one' }),
  ).toEqual({ jobId: 'job-1', details: ['one'] });
  expect(
    errorsFor(detailsFormSchema, {
      jobId: 'job-1',
      details: ['1', '2', '3', '4', '5', '6', '7', ' ', '1'],
    }),
  ).toEqual({ details: ['You can add up to six details.'] });
});

test('skills normalize repeated fields and cap the total at six', () => {
  expect(
    dataFor(skillsFormSchema, {
      expertRecommended: 'Typing',
      other: undefined,
    }),
  ).toEqual({ expertRecommended: ['Typing'], other: [] });
  expect(
    errorsFor(skillsFormSchema, {
      expertRecommended: ['a', 'b', 'c', 'd'],
      other: ['e', 'f', 'g'],
    }),
  ).toEqual({ other: ['You can add up to six skills.'] });
});

test('details and skills cap the length of each answer', () => {
  expect(
    errorsFor(detailsFormSchema, {
      jobId: 'job-1',
      details: ['fine', 'x'.repeat(401)],
    }),
  ).toEqual({ details: ['Each detail must be 400 characters or fewer.'] });
  expect(
    dataFor(detailsFormSchema, { jobId: 'job-1', details: 'x'.repeat(400) })
      .details,
  ).toEqual(['x'.repeat(400)]);
  expect(
    errorsFor(skillsFormSchema, {
      expertRecommended: 'x'.repeat(101),
      other: ['fine', 'y'.repeat(101)],
    }),
  ).toEqual({
    expertRecommended: ['Each skill must be 100 characters or fewer.'],
    other: ['Each skill must be 100 characters or fewer.'],
  });
  expect(
    dataFor(skillsFormSchema, { expertRecommended: 'x'.repeat(100) }),
  ).toEqual({ expertRecommended: ['x'.repeat(100)], other: [] });
});
