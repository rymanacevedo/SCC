import { expect, test } from 'bun:test';
import { JOB_FUNNEL_REQUEST_SIZE } from './job-funnel.ts';

test('the request size holds the longest event a browser can report', () => {
  expect(JOB_FUNNEL_REQUEST_SIZE).toEqual({
    stringLength: 0,
    structureBytes:
      '{"event":"fair_chance_click","board":"connecting-colorado"}'.length,
  });
});
