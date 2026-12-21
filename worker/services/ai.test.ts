import { afterEach, describe, expect, jest, test } from 'bun:test';
import { APICallError } from 'ai';
import {
  defaultSkills,
  reserveSkills,
} from '../../shared/skill-suggestions.ts';
import { createMockJsonModel } from '../../test/mock-model.ts';
import { UpstreamTimeoutError } from '../lib/deadline.ts';
import {
  createExperience,
  createSkills,
  createSummaries,
  generateSkills,
} from './ai.ts';

afterEach(() => {
  jest.useRealTimers();
});

const prompt = '<job><jobTitle>Software Developer</jobTitle></job>';

const sectionGenerators = [
  ['createSummaries', createSummaries, { summaries: [] }, 6000],
  ['createSkills', createSkills, { expertRecommended: [], other: [] }, 3000],
  [
    'createExperience',
    createExperience,
    { expertRecommended: [], other: [] },
    4000,
  ],
] as const;

describe.each(sectionGenerators)(
  '%s upstream bounds',
  (_name, generate, output, maxOutputTokens) => {
    test('passes its output-token limit to the model', async () => {
      const model = createMockJsonModel(output);

      await generate(prompt, model);

      expect(model.doGenerateCalls[0]?.maxOutputTokens).toBe(maxOutputTokens);
    });

    test('retries a retryable provider failure once, then gives up', async () => {
      const model = createMockJsonModel(output);
      let attempts = 0;
      model.doGenerate = async () => {
        attempts += 1;
        throw new APICallError({
          message: 'overloaded',
          url: 'https://provider.example',
          requestBodyValues: {},
          statusCode: 503,
          responseHeaders: { 'retry-after-ms': '1' },
          isRetryable: true,
        });
      };

      await expect(generate(prompt, model)).rejects.toBeDefined();

      expect(attempts).toBe(2);
    });

    test('a model that never answers is aborted at the 45s deadline', async () => {
      jest.useFakeTimers();
      const model = createMockJsonModel(output);
      let providerSignal: AbortSignal | undefined;
      const started = Promise.withResolvers<void>();
      model.doGenerate = ({ abortSignal }) => {
        providerSignal = abortSignal;
        started.resolve();
        return new Promise(() => {});
      };
      let settled = false;
      const result = generate(prompt, model).finally(() => {
        settled = true;
      });
      result.catch(() => {});

      await started.promise;
      expect(providerSignal?.aborted).toBe(false);
      jest.advanceTimersByTime(44_999);
      await Promise.resolve();
      expect(settled).toBe(false);
      jest.advanceTimersByTime(1);

      const error = await result.catch((caught: unknown) => caught);
      expect(error).toBeInstanceOf(UpstreamTimeoutError);
      expect(error).toMatchObject({ upstream: 'provider', timeoutMs: 45_000 });
      expect(providerSignal?.aborted).toBe(true);
    });
  },
);

test('Skills keeps distinct ranked suggestions before filling either group', async () => {
  const raw = {
    expertRecommended: [
      '  GOOD   ATTITUDE! ',
      'good attitude',
      '  ',
      'Ability to work under pressure',
      'Leadership (groups)',
      'Attention To Detail.',
      'leadership',
      'Works well under pressure',
      'Planning',
      'Extra',
    ],
    other: [
      'GOOD ATTITUDE',
      'reliability',
      'Reliability.',
      'Patience',
      'teamwork',
      'Organization',
      'Empathy',
      'Extra',
    ],
  };
  const model = createMockJsonModel(raw);
  expect(await generateSkills(prompt, model)).toEqual({
    raw,
    suggestions: {
      expertRecommended: [
        'Good attitude',
        'Attention to detail',
        'Leadership',
        'Works well under pressure',
        'Planning',
      ],
      other: ['Reliability', 'Patience', 'Teamwork', 'Organization', 'Empathy'],
    },
    replacements: 0,
  });
  expect(model.doGenerateCalls).toHaveLength(1);
});

test('Skills preserves valid alternatives even when they match every recommended default', async () => {
  const raw = {
    expertRecommended: ['...'],
    other: [...defaultSkills.expertRecommended],
  };
  const result = await generateSkills(prompt, createMockJsonModel(raw));
  expect(result.suggestions.other).toEqual(raw.other);
  expect(result.suggestions.expertRecommended).toEqual(
    reserveSkills.slice(0, 5),
  );
  expect(result.replacements).toBe(5);
});

test('Skills fills an empty successful response without additional inference', async () => {
  const model = createMockJsonModel({ expertRecommended: [], other: [] });
  expect(await createSkills(prompt, model)).toEqual({
    expertRecommended: [...defaultSkills.expertRecommended],
    other: [...defaultSkills.other],
  });
  expect(model.doGenerateCalls).toHaveLength(1);
});
