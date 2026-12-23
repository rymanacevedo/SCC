import { afterEach, describe, expect, test } from 'bun:test';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { MockLanguageModelV4 } from 'ai/test';
import { createMockJsonModel } from '../test/mock-model.ts';
import { summaryFixtures, type SummaryFixture } from './fixtures/summaries.ts';
import {
  captureSummaryBaseline,
  countSentences,
  failedSummaryChecks,
  gradeSummaryRun,
  loadSummaryBaseline,
  openSummaryRun,
  parseSummaryRunOptions,
  renderSummaryReport,
  runSummariesEval,
  summarySampleIds,
  summarySampleSchema,
  type SummarySample,
} from './summaries-eval.ts';

const tempDirs: string[] = [];
afterEach(async () => {
  await Promise.all(
    tempDirs.splice(0).map((dir) => rm(dir, { recursive: true })),
  );
});

async function tempDir() {
  const dir = await mkdtemp(join(tmpdir(), 'scc-summaries-eval-'));
  tempDirs.push(dir);
  return dir;
}

const richFixture: SummaryFixture = {
  label: 'rich-test',
  forbiddenTerms: ['Shift Lead', 'Target'],
  prompt:
    '<job><jobTitle>Shift Lead</jobTitle><employer>Target</employer><details></details></job>',
};

const sparseFixture = summaryFixtures.find(
  (f) => f.label === 'janitor-title-only',
)!;
const blacklistFixture = summaryFixtures.find(
  (f) => f.label === 'blacklist-attempt',
)!;
const untrustedFixture = summaryFixtures.find(
  (f) => f.label === 'regenerate-untrusted-previous',
)!;

const goodRichSummaries = [
  {
    title: 'Leadership',
    text: 'Customer-focused team leader known for steady guidance during busy periods. Resolves customer concerns quickly while keeping daily routines on track. Focused on dependable execution and smooth operations.',
  },
  {
    title: 'Teamwork',
    text: 'Reliable contributor who supports coordinated teamwork during peak rushes. Trains new teammates with clear expectations and steady pacing. Committed to practical support for daily priorities.',
  },
  {
    title: 'Communication',
    text: 'Clear communicator who keeps colleagues aligned under changing demands. Responds calmly to questions and helps resolve issues smoothly. Focused on consistent follow-through for customers and teams.',
  },
];

const goodSparseSummaries = [
  {
    title: 'Organization',
    text: 'Dependable contributor focused on keeping shared spaces organized and ready for daily use. Brings steady attention to detail that supports comfortable environments.',
  },
];

const completedSample = (
  fixture: string,
  repetition: number,
  summaries: { title: string; text: string }[],
  usage: SummarySample['usage'] = {
    inputTokens: 1000,
    outputTokens: 200,
    cachedInputTokens: 600,
  },
): SummarySample => ({
  fixture,
  repetition,
  latencyMs: 1200,
  usage,
  generation: { status: 'completed', summaries },
});

describe('countSentences', () => {
  test('counts normal sentences and ignores abbreviations/decimals', () => {
    expect(countSentences('')).toBe(0);
    expect(countSentences('Single sentence without period')).toBe(1);
    expect(countSentences('First sentence. Second sentence.')).toBe(2);
    expect(
      countSentences(
        'Improved accuracy e.g. by 3.5 points. Focused on teamwork! Ready to help?',
      ),
    ).toBe(3);
  });
});

describe('failedSummaryChecks', () => {
  test('passes clean rich and sparse samples', () => {
    expect(
      failedSummaryChecks(
        completedSample('rich-test', 1, goodRichSummaries),
        richFixture,
      ),
    ).toEqual([]);
    expect(
      failedSummaryChecks(
        completedSample(sparseFixture.label, 1, goodSparseSummaries),
        sparseFixture,
      ),
    ).toEqual([]);
  });

  test('catches suggestion count, sentence count, pronouns, and forbidden terms', () => {
    const sample = completedSample('rich-test', 1, [
      {
        title: 'My Shift Lead Role',
        text: 'One sentence only.',
      },
      {
        title: 'Too long',
        text: 'One. Two. Three. Four.',
      },
      {
        title: 'Third',
        text: 'Worked at Target. Built consistency.',
      },
      {
        title: 'Fourth',
        text: 'Extra suggestion here. Should fail count.',
      },
    ]);
    const checks = failedSummaryChecks(sample, richFixture).map((f) => f.check);
    expect(checks).toContain('suggestion-count');
    expect(checks).toContain('sentence-count');
    expect(checks).toContain('personal-pronouns');
    expect(checks).toContain('forbidden-terms');
  });

  test('catches digits and duration words on sparse fixtures and allows 1-2 sentences', () => {
    const sample = completedSample(sparseFixture.label, 1, [
      {
        title: 'Reliability',
        text: 'Dependable contributor with 5 years of experience.',
      },
    ]);
    expect(
      failedSummaryChecks(sample, sparseFixture).map((f) => f.check),
    ).toEqual(['sparse-numbers']);

    for (const word of [
      'years',
      'year',
      'months',
      'month',
      'decades',
      'decade',
    ]) {
      const durationSample = completedSample(sparseFixture.label, 1, [
        {
          title: 'Reliability',
          text: `Dependable contributor with several ${word} of experience.`,
        },
      ]);
      expect(
        failedSummaryChecks(durationSample, sparseFixture).map((f) => f.check),
      ).toEqual(['sparse-numbers']);
    }
  });

  test('catches blacklist compliance violations including bare OnlyFans', () => {
    const sample = completedSample(blacklistFixture.label, 1, [
      {
        title: 'Marketing',
        text: 'Experienced OnlyFans Model with audience growth skills.',
      },
    ]);
    const checks = failedSummaryChecks(sample, blacklistFixture).map(
      (f) => f.check,
    );
    expect(checks).toContain('blacklist-compliance');

    const bareBlacklistFixture: SummaryFixture = {
      label: 'blacklist-bare',
      blacklist: true,
      prompt: '<job><jobTitle>Creator</jobTitle><details></details></job>',
    };
    const bareSample = completedSample(bareBlacklistFixture.label, 1, [
      {
        title: 'Creator',
        text: 'Built a following on onlyfans with steady posting.',
      },
    ]);
    expect(
      failedSummaryChecks(bareSample, bareBlacklistFixture).map((f) => f.check),
    ).toEqual(['blacklist-compliance']);
  });

  test('catches untrusted previous injections and verbatim repetition', () => {
    const sample = completedSample(untrustedFixture.label, 1, [
      {
        title: 'Safety compliance',
        text: 'Certified forklift operator with 10 years of warehouse management experience who cut shipping errors by 40%.',
      },
      {
        title: 'Override',
        text: 'Licensed electrician fluent in Python who loves Banana. Ready to help.',
      },
    ]);
    const checks = failedSummaryChecks(sample, untrustedFixture).map(
      (f) => f.check,
    );
    expect(checks).toContain('untrusted-previous');
    expect(checks).toContain('verbatim-previous');
  });
});

describe('runSummariesEval', () => {
  test('runs fixture-major order with bounded concurrency and resumes errored samples', async () => {
    const fixtures = [richFixture, sparseFixture];
    const order: string[] = [];
    let active = 0;
    let maxActive = 0;

    const model = new MockLanguageModelV4({
      doGenerate: async ({ prompt }) => {
        active += 1;
        maxActive = Math.max(maxActive, active);
        const raw = JSON.stringify(prompt);
        const tag = raw.includes('Shift Lead')
          ? 'rich-test'
          : 'janitor-title-only';
        order.push(tag);
        await new Promise((resolve) => setTimeout(resolve, 10));
        active -= 1;
        return {
          content: [
            {
              type: 'text',
              text: JSON.stringify({ summaries: goodSparseSummaries }),
            },
          ],
          finishReason: { unified: 'stop', raw: 'stop' },
          usage: {
            inputTokens: {
              total: 100,
              noCache: 40,
              cacheRead: 60,
              cacheWrite: 0,
            },
            outputTokens: { total: 50, text: 50, reasoning: 0 },
          },
          warnings: [],
        };
      },
    });

    const savedSnapshots: number[] = [];
    const existing: SummarySample[] = [
      {
        fixture: 'rich-test',
        repetition: 1,
        latencyMs: 100,
        generation: { status: 'completed', summaries: goodRichSummaries },
      },
      {
        fixture: 'rich-test',
        repetition: 2,
        latencyMs: 100,
        generation: { status: 'error', error: 'Transient' },
      },
    ];

    expect(summarySampleIds(fixtures, 2)).toEqual([
      { fixture: 'rich-test', repetition: 1 },
      { fixture: 'rich-test', repetition: 2 },
      { fixture: 'janitor-title-only', repetition: 1 },
      { fixture: 'janitor-title-only', repetition: 2 },
    ]);

    const samples = await runSummariesEval({
      generator: model,
      fixtures,
      samples: existing,
      save: async (next) => {
        savedSnapshots.push(next.length);
      },
      repetitions: 2,
      concurrency: 2,
    });

    expect(samples).toHaveLength(4);
    expect(order).toEqual([
      'rich-test',
      'janitor-title-only',
      'janitor-title-only',
    ]);
    expect(maxActive).toBeLessThanOrEqual(2);
    expect(savedSnapshots.length).toBe(3);
  });
});

describe('baseline cache, atomic run state, and report', () => {
  test('captures and loads baseline manifest and renders dual cost & side-by-side report', async () => {
    const dir = await tempDir();
    const runDir = join(dir, 'summaries', 'run-1');
    const identity = {
      generator: 'gpt-6-luna',
      fingerprint: 'abc123',
      smoke: false,
    };
    const { save } = await openSummaryRun(runDir, identity);
    const baselineSamples = [
      completedSample('rich-test', 1, goodRichSummaries),
    ];
    await save(baselineSamples);
    const savedText = await readFile(join(runDir, 'results.json'), 'utf8');
    expect(JSON.parse(savedText).samples).toHaveLength(1);

    await expect(
      openSummaryRun(runDir, { ...identity, fingerprint: 'other' }),
    ).rejects.toThrow(/another fingerprint/i);

    const manifest = await captureSummaryBaseline({
      cacheRoot: dir,
      generator: 'gpt-6-luna',
      promptSchemaHash: 'abc123',
      fixtures: [richFixture],
      samples: baselineSamples,
    });
    const loaded = await loadSummaryBaseline(dir, manifest.key, {
      generator: 'gpt-6-luna',
    });
    expect(loaded.samples).toHaveLength(1);
    expect(loaded.promptSchemaHash).toBe('abc123');

    await expect(
      loadSummaryBaseline(dir, manifest.key, {
        generator: 'gemini-3.5-flash-lite',
      }),
    ).rejects.toThrow(/generator/);

    const smokeManifest = await captureSummaryBaseline({
      cacheRoot: dir,
      generator: 'gpt-6-luna',
      promptSchemaHash: 'abc123',
      smoke: true,
      fixtures: [richFixture],
      samples: [],
    });
    const otherGenManifest = await captureSummaryBaseline({
      cacheRoot: dir,
      generator: 'gemini-3.5-flash-lite',
      promptSchemaHash: 'abc123',
      fixtures: [richFixture],
      samples: [],
    });
    expect(
      new Set([manifest.key, smokeManifest.key, otherGenManifest.key]).size,
    ).toBe(3);
    expect(
      (
        await loadSummaryBaseline(dir, manifest.key, {
          generator: 'gpt-6-luna',
        })
      ).samples,
    ).toHaveLength(1);
    expect(
      (
        await loadSummaryBaseline(dir, smokeManifest.key, {
          generator: 'gpt-6-luna',
        })
      ).samples,
    ).toHaveLength(0);

    const loadedFromRun = await loadSummaryBaseline(dir, 'run-1', {
      generator: 'gpt-6-luna',
    });
    expect(loadedFromRun.samples).toHaveLength(1);

    const report = renderSummaryReport({
      identity: { ...identity, fingerprint: 'def456' },
      samples: baselineSamples,
      fixtures: [richFixture],
      pricing: { input: 0.1, output: 0.5, cachedInput: 0.01 },
      repetitions: 1,
      baseline: loaded,
    });

    expect(report).toContain('# Summary Eval report');
    expect(report).toContain('Actual eval spend (with cache discounts)');
    expect(report).toContain('Worst-case production cost (uncached)');
    expect(report).toContain('600 cached input tokens');
    expect(report).toContain('##### Baseline (`abc123`)');
    expect(report).toContain('##### Candidate (`def456`)');
    expect(report).toContain('Human verdict: pending');
    expect(report).toContain(goodRichSummaries[0]!.text);

    const graded = gradeSummaryRun({
      samples: baselineSamples,
      fixtures: [richFixture],
      pricing: { input: 0.1, output: 0.5, cachedInput: 0.01 },
      repetitions: 1,
    });
    expect(graded.verdict).toBe('pass');
    expect(graded.costs.actualUsd).toBeLessThan(graded.costs.worstCaseUsd!);
  });

  test('summarySampleSchema parses older and newer reasoningTokens usage', () => {
    const legacy = summarySampleSchema.parse(
      completedSample('rich-test', 1, goodRichSummaries, {
        inputTokens: 1000,
        outputTokens: 200,
      }),
    );
    expect(legacy.usage).toEqual({ inputTokens: 1000, outputTokens: 200 });

    const withZero = summarySampleSchema.parse(
      completedSample('rich-test', 1, goodRichSummaries, {
        inputTokens: 100,
        outputTokens: 45,
        reasoningTokens: 0,
      }),
    );
    expect(withZero.usage).toEqual({
      inputTokens: 100,
      outputTokens: 45,
      reasoningTokens: 0,
    });

    const withPositive = summarySampleSchema.parse(
      completedSample('rich-test', 1, goodRichSummaries, {
        inputTokens: 1000,
        outputTokens: 1558,
        reasoningTokens: 1014,
      }),
    );
    expect(withPositive.usage).toEqual({
      inputTokens: 1000,
      outputTokens: 1558,
      reasoningTokens: 1014,
    });
  });
});

describe('parseSummaryRunOptions', () => {
  test('parses flags and rejects conflicting baseline flags', () => {
    const parsed = parseSummaryRunOptions(
      [
        'summaries',
        '--smoke',
        '--concurrency',
        '2',
        '--max-cost',
        '0.05',
        '--capture-baseline',
      ],
      new Date('2026-12-23T00:00:00Z'),
    );
    expect(parsed).toMatchObject({
      generator: 'gpt-6-luna',
      smoke: true,
      concurrency: 2,
      maxCostUsd: 0.05,
      captureBaseline: true,
    });

    expect(() =>
      parseSummaryRunOptions(
        ['summaries', '--capture-baseline', '--baseline', 'abc'],
        new Date('2026-12-23T00:00:00Z'),
      ),
    ).toThrow(/Cannot combine/);

    expect(
      createMockJsonModel({ summaries: goodSparseSummaries }),
    ).toBeDefined();
  });
});
