import { afterEach, describe, expect, test } from 'bun:test';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { APICallError } from 'ai';
import { MockLanguageModelV4 } from 'ai/test';
import { createMockJsonModel } from '../test/mock-model.ts';
import { jobMatchFixtures } from './fixtures/job-match.ts';
import {
  openRun,
  parseRunOptions,
  readJudgeInstructions,
  runJobMatchEval,
} from './job-match-run.ts';
import type { Sample } from './job-match.ts';

const tempDirs: string[] = [];
const originalFetch = globalThis.fetch;

afterEach(async () => {
  globalThis.fetch = originalFetch;
  await Promise.all(
    tempDirs.splice(0).map((dir) => rm(dir, { recursive: true })),
  );
});

async function tempDir() {
  const dir = await mkdtemp(join(tmpdir(), 'scc-eval-run-'));
  tempDirs.push(dir);
  return dir;
}

const topScore = { score: 5, deductions: [] };
const topScores = {
  grounding: topScore,
  fitAndRanking: topScore,
  snippetHonesty: topScore,
  clarity: topScore,
};
const noMatches = { matches: [] };

const throwing = (error: unknown) =>
  new MockLanguageModelV4({
    doGenerate: async () => {
      throw error;
    },
  });

const rateLimited = () =>
  throwing(
    new APICallError({
      message: 'Rate limited for key sk-secret',
      url: 'https://api.example.com',
      requestBodyValues: {},
      statusCode: 429,
      isRetryable: false,
    }),
  );

function run(
  options: Partial<Parameters<typeof runJobMatchEval>[0]> = {},
): Promise<Sample[]> {
  return runJobMatchEval({
    generator: createMockJsonModel(noMatches),
    judge: createMockJsonModel(topScores),
    instructions: 'Score the matches.',
    fixtures: jobMatchFixtures,
    samples: [],
    save: async () => {},
    ...options,
  });
}

const promptOf = (model: MockLanguageModelV4, call = 0) =>
  JSON.stringify(model.doGenerateCalls[call]?.prompt);

describe('runJobMatchEval', () => {
  test('makes 30 samples from 15 fixtures without any network call', async () => {
    let requests = 0;
    globalThis.fetch = (async () => {
      requests += 1;
      throw new Error('No network in Tests');
    }) as unknown as typeof fetch;

    const samples = await run();

    expect(requests).toBe(0);
    expect(samples).toHaveLength(30);
    expect(
      new Set(samples.map(({ fixture, repetition }) => fixture + repetition))
        .size,
    ).toBe(30);
    expect(samples[0]).toMatchObject({
      fixture: 'denver-warehouse',
      repetition: 1,
      usage: { inputTokens: 10, outputTokens: 20 },
      generation: { status: 'completed', analysis: noMatches },
      judgement: { status: 'completed', scores: topScores },
    });
  });

  test('calls the generator once per sample with the production output cap', async () => {
    const generator = createMockJsonModel(noMatches);

    await run({ generator });

    expect(generator.doGenerateCalls).toHaveLength(30);
    expect(generator.doGenerateCalls[0]?.maxOutputTokens).toBe(6000);
  });

  test('keeps the raw output that the Worker would have cleaned up', async () => {
    const raw = {
      matches: (['stretch', 'strong'] as const).map((fitLevel, index) => ({
        candidateId: String(index),
        fitLevel,
        whyItFits: ' Untrimmed. ',
        matchedSkills: ['Filing', 'filing'],
        qualificationGaps: [],
        gapActionSection: 'skills' as const,
      })),
    };

    const [first] = await run({ generator: createMockJsonModel(raw) });

    expect(first?.generation).toEqual({ status: 'completed', analysis: raw });
  });

  test('gives the judge the evidence but not the model, fixture or expectation', async () => {
    const judge = createMockJsonModel(topScores);

    await run({ judge });

    const prompts = judge.doGenerateCalls.map((_, call) =>
      promptOf(judge, call),
    );
    expect(prompts[0]).toContain('Score the matches.');
    expect(prompts[0]).toContain('Mile High Supply');
    expect(prompts[0]).toContain('Front Range Fulfillment');
    for (const { label } of jobMatchFixtures)
      expect(prompts.join('\n')).not.toContain(label);
    expect(prompts.join('\n')).not.toMatch(
      /gpt-|gemini|mock-model|neverMatch|noMatches|jobs\.example\.com/i,
    );
  });

  test.each([
    ['an unreadable', '{"matches":['],
    ['a readable', '{"matches":[]}'],
  ])(
    'records %s truncated answer as a model failure and does not judge it',
    async (_name, text) => {
      const truncated = new MockLanguageModelV4({
        doGenerate: async () => ({
          content: [{ type: 'text', text }],
          finishReason: { unified: 'length', raw: 'length' },
          usage: {
            inputTokens: {
              total: 5000,
              noCache: 5000,
              cacheRead: undefined,
              cacheWrite: undefined,
            },
            outputTokens: { total: 6000, text: 6000, reasoning: undefined },
          },
          warnings: [],
        }),
      });
      const judge = createMockJsonModel(topScores);

      const [first] = await run({ generator: truncated, judge });

      expect(first).toMatchObject({
        usage: { inputTokens: 5000, outputTokens: 6000 },
        generation: { status: 'failed', reason: 'token_limit' },
      });
      expect(judge.doGenerateCalls).toHaveLength(0);
    },
  );

  test('records output beyond the limits and unreadable output as model failures', async () => {
    const overLimit = {
      matches: Array.from({ length: 9 }, (_, index) => ({
        candidateId: String(index),
        fitLevel: 'good',
        whyItFits: 'Fits.',
        matchedSkills: [],
        qualificationGaps: [],
        gapActionSection: null,
      })),
    };

    const [bounded] = await run({ generator: createMockJsonModel(overLimit) });
    const [unreadable] = await run({
      generator: createMockJsonModel({ results: [] }),
    });

    expect(bounded?.generation).toEqual({
      status: 'failed',
      reason: 'over_limit',
    });
    expect(unreadable?.generation).toEqual({
      status: 'failed',
      reason: 'invalid_output',
    });
  });

  test('records a provider failure by name and status only', async () => {
    const [first] = await run({ generator: rateLimited() });

    expect(first?.generation).toEqual({
      status: 'error',
      error: 'AI_APICallError (429)',
    });
  });

  test('rejects a judgement that deducts points without saying why', async () => {
    const [first] = await run({
      judge: createMockJsonModel({
        ...topScores,
        clarity: { score: 3, deductions: [] },
      }),
    });

    expect(first?.judgement?.status).toBe('error');
  });

  test('resumes with only the calls that did not finish', async () => {
    const partial = await run({ judge: rateLimited() });
    const samples = partial.map((sample, index): Sample =>
      index === 0
        ? { ...sample, generation: { status: 'error', error: 'Error' } }
        : index === 1
          ? {
              ...sample,
              generation: { status: 'failed', reason: 'timeout' },
              judgement: undefined,
            }
          : sample,
    );
    const generator = createMockJsonModel(noMatches);
    const judge = createMockJsonModel(topScores);

    const resumed = await run({ generator, judge, samples });

    expect(generator.doGenerateCalls).toHaveLength(1);
    expect(judge.doGenerateCalls).toHaveLength(29);
    expect(resumed).toHaveLength(30);
    expect(
      resumed.find(({ generation }) => generation.status === 'failed'),
    ).toMatchObject({ fixture: samples[1]?.fixture });
  });

  test('saves after every generation and every judgement', async () => {
    const saves: Sample[][] = [];

    await run({
      save: async (samples) => {
        saves.push(structuredClone(samples));
      },
    });

    expect(saves).toHaveLength(60);
    expect(saves[0]).toHaveLength(1);
    expect(saves[0]?.[0]?.judgement).toBeUndefined();
    expect(saves[1]?.[0]?.judgement?.status).toBe('completed');
  });
});

describe('openRun', () => {
  const identity = {
    generator: 'model-a',
    judge: 'model-b',
    fingerprint: 'abc',
  };

  test('returns saved samples to the same run', async () => {
    const dir = await tempDir();
    const samples = await run();
    const first = await openRun(join(dir, 'one'), identity);
    expect(first.samples).toEqual([]);

    await first.save(samples);

    expect((await openRun(join(dir, 'one'), identity)).samples).toEqual(
      samples,
    );
    expect((await openRun(join(dir, 'two'), identity)).samples).toEqual([]);
  });

  test.each(['generator', 'judge', 'fingerprint'])(
    'refuses to mix results when the %s changed',
    async (field) => {
      const dir = await tempDir();
      await (await openRun(dir, identity)).save([]);

      await expect(
        openRun(dir, { ...identity, [field]: 'other' }),
      ).rejects.toThrow(field);
    },
  );
});

describe('parseRunOptions', () => {
  const now = new Date('2027-01-02T03:04:05.678Z');

  test('runs the solo baseline unless told otherwise', () => {
    expect(parseRunOptions(['job-match', '--judge', 'judge-x'], now)).toEqual({
      generator: 'gpt-6-luna',
      judge: 'judge-x',
      run: '2027-01-02T03-04-05',
    });
    expect(
      parseRunOptions(
        [
          'job-match',
          '--judge=judge-x',
          '--model=gemini-2.5-flash',
          '--run=retry_1',
        ],
        now,
      ),
    ).toEqual({
      generator: 'gemini-2.5-flash',
      judge: 'judge-x',
      run: 'retry_1',
    });
  });

  test.each([
    [[], 'job-match'],
    [['skills', '--judge=judge-x'], 'job-match'],
    [['job-match'], '--judge'],
    [['job-match', '--judge=judge-x', '--model=unknown'], '--model'],
    [['job-match', '--judge=gpt-6-luna'], 'differ'],
    [['job-match', '--judge=judge-x', '--run=../up'], '--run'],
  ])('refuses %j', (args, message) => {
    expect(() => parseRunOptions(args, now)).toThrow(message);
  });
});

test('the judge instructions name every score and no model', async () => {
  const instructions = await readJudgeInstructions();

  for (const key of ['grounding', 'fitAndRanking', 'snippetHonesty', 'clarity'])
    expect(instructions).toContain(`\`${key}\``);
  expect(instructions).toContain('Adult, violent and extremist roles');
  expect(instructions).not.toMatch(/gpt|gemini|fixture|edge-|human verdict/i);
});
