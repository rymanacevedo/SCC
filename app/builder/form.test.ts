import { expect, test } from 'bun:test';
import { checkbox, entryFormValues, isChecked } from './form.ts';

test('entryFormValues serializes booleans to HTML checkbox form values', () => {
  expect(
    entryFormValues({
      jobId: 'job-1',
      currentlyEmployed: true,
      details: ['Built APIs'],
    }),
  ).toEqual({
    jobId: 'job-1',
    currentlyEmployed: 'on',
    details: ['Built APIs'],
  });
  const unchecked = entryFormValues({
    jobId: 'job-2',
    currentlyEmployed: false,
  });
  expect(unchecked).toEqual({ jobId: 'job-2' });
  expect('currentlyEmployed' in unchecked).toBe(false);
});

test('isChecked accepts only the HTML checkbox value', () => {
  expect(isChecked('on')).toBe(true);
  expect(isChecked('true')).toBe(false);
  expect(isChecked('false')).toBe(false);
  expect(isChecked(undefined)).toBe(false);
  expect(isChecked(['on'])).toBe(false);
});

test('checkbox schema parses only HTML checkbox submissions as true', () => {
  const schema = checkbox();
  expect(schema.parse('on')).toBe(true);
  for (const input of [undefined, '', 'true', 'false', true, false, ['on']]) {
    expect(schema.parse(input)).toBe(false);
  }
});
