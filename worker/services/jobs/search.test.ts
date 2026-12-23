import { afterEach, expect, jest, test } from 'bun:test';
import { jobSearchRequestSchema } from '../../../shared/schemas/jobs.ts';
import { jobSearchBody } from '../../../test/job-search.ts';
import { createMockJsonModel } from '../../../test/mock-model.ts';
import { newJobSearchUsage, searchJobs } from './search.ts';

afterEach(() => {
  jest.useRealTimers();
});

test('retrieval ends at 6 seconds and keeps what other providers returned', async () => {
  jest.useFakeTimers();
  const request = jobSearchRequestSchema.parse(jobSearchBody);
  const usage = newJobSearchUsage(request);
  const result = searchJobs(request, {
    tiers: [
      [
        {
          provider: 'usajobs',
          search: async () => ({ rawCount: 0, openings: [] }),
        },
      ],
      [{ provider: 'jsearch', search: () => new Promise(() => {}) }],
    ],
    cooldowns: { active: {}, record: () => {} },
    model: createMockJsonModel({ matches: [] }),
    signal: new AbortController().signal,
    usage,
  });
  jest.advanceTimersByTime(6_000);
  jest.useRealTimers();
  const answer = await Promise.race([result, Bun.sleep(100)]);
  expect(answer).toMatchObject({ partialSources: true, results: [] });
  expect(usage.providers.jsearch?.status).toBe('timeout');
});
