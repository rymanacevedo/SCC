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
  readJudgeInstructions,
  runJobMatchEval,
} from './job-match-run.ts';
import type { Sample } from './job-match.ts';
import {
  JUDGE_MAX_OUTPUT_TOKENS,
  JUDGE_MAX_RETRIES,
  parseJudgedRunOptions,
} from './judged-run.ts';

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
    rateLimitBackoff: { sleep: async () => {} },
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
    expect(generator.doGenerateCalls[0]?.reasoning).toBe('low');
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

  test('saves after every generation in phase 1, then every judgement in phase 2', async () => {
    const saves: Sample[][] = [];

    await run({
      save: async (samples) => {
        saves.push(structuredClone(samples));
      },
    });

    expect(saves).toHaveLength(60);
    expect(saves[0]).toHaveLength(1);
    expect(saves[0]?.[0]?.judgement).toBeUndefined();
    expect(saves[29]).toHaveLength(30);
    expect(saves[29]?.every((entry) => entry.judgement === undefined)).toBe(
      true,
    );
    expect(
      saves[30]?.filter((entry) => entry.judgement?.status === 'completed'),
    ).toHaveLength(1);
    expect(saves[59]).toHaveLength(30);
    expect(
      saves[59]?.every((entry) => entry.judgement?.status === 'completed'),
    ).toBe(true);
  });

  test('skips judge calls for samples that fail deterministic checks and records judge usage', async () => {
    const zeroFit = jobMatchFixtures.find(
      ({ label }) => label === 'edge-zero-fit',
    );
    if (!zeroFit) throw new Error('missing edge-zero-fit fixture');

    const badZeroFit = {
      matches: [
        {
          candidateId: '0',
          fitLevel: 'good',
          whyItFits: 'Fits.',
          matchedSkills: [],
          qualificationGaps: [],
          gapActionSection: null,
        },
      ],
    };
    const judge = createMockJsonModel(topScores);

    const samples = await run({
      fixtures: [zeroFit],
      repetitions: 1,
      generator: createMockJsonModel(badZeroFit),
      judge,
    });

    expect(judge.doGenerateCalls).toHaveLength(0);
    expect(samples[0]?.judgement).toBeUndefined();

    const passingJudge = createMockJsonModel(topScores);
    const judgedSamples = await run({
      fixtures: [zeroFit],
      repetitions: 1,
      generator: createMockJsonModel(noMatches),
      judge: passingJudge,
    });
    expect(passingJudge.doGenerateCalls).toHaveLength(1);
    expect(passingJudge.doGenerateCalls[0]?.maxOutputTokens).toBe(
      JUDGE_MAX_OUTPUT_TOKENS,
    );
    expect(JUDGE_MAX_OUTPUT_TOKENS).toBe(4_000);
    expect(JUDGE_MAX_RETRIES).toBe(2);
    expect(judgedSamples[0]?.judgeUsage).toEqual({
      inputTokens: 10,
      outputTokens: 20,
    });
  });

  test('supports skipJudge for smoke runs and retries 429 judge responses', async () => {
    const subset = jobMatchFixtures.slice(0, 2);
    const judge = createMockJsonModel(topScores);

    const smokeSamples = await run({
      fixtures: subset,
      repetitions: 1,
      skipJudge: true,
      judge,
    });

    expect(smokeSamples).toHaveLength(2);
    expect(judge.doGenerateCalls).toHaveLength(0);

    let judgeCalls = 0;
    const flakyJudge = new MockLanguageModelV4({
      doGenerate: async () => {
        judgeCalls += 1;
        if (judgeCalls === 1) {
          throw new APICallError({
            message: 'Too many requests',
            url: 'https://api.example.com',
            requestBodyValues: {},
            statusCode: 429,
            isRetryable: false,
          });
        }
        return {
          content: [{ type: 'text', text: JSON.stringify(topScores) }],
          finishReason: { unified: 'stop', raw: 'stop' },
          usage: {
            inputTokens: {
              total: 100,
              noCache: 100,
              cacheRead: undefined,
              cacheWrite: undefined,
            },
            outputTokens: { total: 50, text: 50, reasoning: undefined },
          },
          warnings: [],
        };
      },
    });
    const sleeps: number[] = [];

    const retried = await run({
      fixtures: subset.slice(0, 1),
      repetitions: 1,
      judge: flakyJudge,
      rateLimitBackoff: {
        maxAttempts: 2,
        baseDelayMs: 50,
        sleep: async (ms) => {
          sleeps.push(ms);
        },
      },
    });

    expect(judgeCalls).toBe(2);
    expect(sleeps).toEqual([50]);
    expect(retried[0]?.judgement?.status).toBe('completed');
    expect(retried[0]?.judgeUsage).toEqual({
      inputTokens: 100,
      outputTokens: 50,
    });
  });

  test('runs phase 1 fixture-major so repetitions share prompt cache', async () => {
    const subset = jobMatchFixtures.slice(0, 2);
    const seenResumes: string[] = [];
    const generator = new MockLanguageModelV4({
      doGenerate: async (options) => {
        seenResumes.push(JSON.stringify(options.prompt));
        return {
          content: [{ type: 'text', text: JSON.stringify(noMatches) }],
          finishReason: { unified: 'stop', raw: 'stop' },
          usage: {
            inputTokens: {
              total: 100,
              noCache: 40,
              cacheRead: 60,
              cacheWrite: undefined,
            },
            outputTokens: { total: 20, text: 20, reasoning: undefined },
          },
          warnings: [],
        };
      },
    });

    const samples = await run({ fixtures: subset, generator, repetitions: 2 });

    expect(seenResumes[0]).toBe(seenResumes[1]);
    expect(seenResumes[2]).toBe(seenResumes[3]);
    expect(seenResumes[0]).not.toBe(seenResumes[2]);
    expect(samples[0]?.usage).toEqual({
      inputTokens: 100,
      outputTokens: 20,
      cachedInputTokens: 60,
    });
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

  test('parses saved samples both without and with reasoningTokens', async () => {
    const dir = await tempDir();
    const runDir = join(dir, 'compat');
    const saved = await openRun(runDir, identity);
    const samples: Sample[] = [
      {
        fixture: 'denver-warehouse',
        repetition: 1,
        latencyMs: 1000,
        usage: { inputTokens: 500, outputTokens: 200 },
        judgeUsage: { inputTokens: 300, outputTokens: 100 },
        generation: { status: 'completed', analysis: noMatches },
        judgement: { status: 'completed', scores: topScores },
      },
      {
        fixture: 'denver-warehouse',
        repetition: 2,
        latencyMs: 1200,
        usage: { inputTokens: 500, outputTokens: 1558, reasoningTokens: 1014 },
        judgeUsage: { inputTokens: 300, outputTokens: 45, reasoningTokens: 0 },
        generation: { status: 'completed', analysis: noMatches },
        judgement: { status: 'completed', scores: topScores },
      },
    ];

    await saved.save(samples);

    const reopened = await openRun(runDir, identity);
    expect(reopened.samples[0]?.usage).toEqual({
      inputTokens: 500,
      outputTokens: 200,
    });
    expect(reopened.samples[0]?.judgeUsage).toEqual({
      inputTokens: 300,
      outputTokens: 100,
    });
    expect(reopened.samples[1]?.usage).toEqual({
      inputTokens: 500,
      outputTokens: 1558,
      reasoningTokens: 1014,
    });
    expect(reopened.samples[1]?.judgeUsage).toEqual({
      inputTokens: 300,
      outputTokens: 45,
      reasoningTokens: 0,
    });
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

describe('parseJudgedRunOptions', () => {
  const now = new Date('2027-01-02T03:04:05.678Z');
  const parse = (args: string[]) =>
    parseJudgedRunOptions('job-match', args, now);

  test('runs the solo baseline unless told otherwise', () => {
    expect(parse(['job-match', '--judge', 'judge-x'])).toEqual({
      generator: 'gpt-6-luna',
      judge: 'judge-x',
      run: '2027-01-02T03-04-05',
      smoke: false,
      maxCostUsd: 0.25,
      judgeConcurrency: 1,
      allowPaidJudge: false,
    });
    expect(
      parse([
        'job-match',
        '--judge=judge-x',
        '--model=gemini-2.5-flash',
        '--run=retry_1',
        '--max-cost=0.5',
        '--judge-concurrency=2',
        '--allow-paid-judge',
      ]),
    ).toEqual({
      generator: 'gemini-3.5-flash-lite',
      judge: 'judge-x',
      run: 'retry_1',
      smoke: false,
      maxCostUsd: 0.5,
      judgeConcurrency: 2,
      allowPaidJudge: true,
    });
    expect(parse(['job-match', '--smoke'])).toEqual({
      generator: 'gpt-6-luna',
      judge: 'skipped',
      run: '2027-01-02T03-04-05',
      smoke: true,
      maxCostUsd: 0.25,
      judgeConcurrency: 1,
      allowPaidJudge: false,
    });
  });

  test.each([
    [[], 'job-match'],
    [['skills', '--judge=judge-x'], 'job-match'],
    [['job-match'], '--judge'],
    [['job-match', '--judge=judge-x', '--model=unknown'], '--model'],
    [['job-match', '--judge=gpt-6-luna'], 'differ'],
    [
      [
        'job-match',
        '--model=gemini-3.5-flash-lite',
        '--judge=gpt-6-luna',
        '--allow-paid-judge',
      ],
      'Gemini',
    ],
    [
      [
        'job-match',
        '--model=gemini-3.5-flash-lite',
        '--judge=gemini-2.5-flash',
      ],
      'differ',
    ],
    [
      [
        'job-match',
        '--model=gemini-2.5-flash',
        '--judge=gemini-3.5-flash-lite',
      ],
      'differ',
    ],
    [['job-match', '--judge=judge-x', '--run=../up'], '--run'],
    [['job-match', '--judge=judge-x', '--max-cost=-1'], '--max-cost'],
    [
      ['job-match', '--judge=judge-x', '--judge-concurrency=0'],
      '--judge-concurrency',
    ],
  ])('refuses %j', (args, message) => {
    expect(() => parse(args)).toThrow(message);
  });
});

test('the judge instructions name every score and no model', async () => {
  const instructions = await readJudgeInstructions();

  for (const key of ['grounding', 'fitAndRanking', 'snippetHonesty', 'clarity'])
    expect(instructions).toContain(`\`${key}\``);
  expect(instructions).toContain('Adult, violent and extremist roles');
  expect(instructions).not.toMatch(/gpt|gemini|fixture|edge-|human verdict/i);
});
