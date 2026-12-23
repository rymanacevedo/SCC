import { expect, test } from 'bun:test';
import { jobMatchFixtures } from './fixtures/job-match.ts';
import { renderReport } from './job-match-report.ts';
import type { Sample } from './job-match.ts';

const top = { score: 5, deductions: [] };

const samples = [1, 2].flatMap((repetition) =>
  jobMatchFixtures.map(({ label }): Sample => ({
    fixture: label,
    repetition,
    latencyMs: 4200,
    usage: { inputTokens: 10_000, outputTokens: 2000 },
    generation: { status: 'completed', analysis: { matches: [] } },
    judgement: {
      status: 'completed',
      scores: {
        grounding: top,
        fitAndRanking: top,
        snippetHonesty: top,
        clarity: top,
      },
    },
  })),
);

const report = (changed: Sample[]) =>
  renderReport({
    identity: {
      generator: 'gpt-6-luna',
      judge: 'judge-x',
      fingerprint: 'abc123',
    },
    samples: changed,
    fixtures: jobMatchFixtures,
    pricing: { input: 0.1, output: 0.5 },
  });

test('states the models, the verdict and each measured bar', () => {
  const text = report(samples);

  expect(text).toContain('Generator: `gpt-6-luna`');
  expect(text).toContain('Judge: `judge-x`');
  expect(text).toContain('Automated verdict: **PASS**');
  expect(text).toContain('| Judge | PASS | mean 100.0% |');
  expect(text).toContain(
    '| Cost | PASS | mean $0.00200, p95 $0.00200, $0.005 target met |',
  );
  expect(text).toContain(
    'Worst-case production cost bar (uncached): mean $0.00200, p95 $0.00200',
  );
  expect(text).toContain('Actual eval spend:');
  expect(text).toContain('| Latency | PASS | p50 4.2 s, p95 4.2 s |');
  expect(text).toContain('Verdict: pending');
});

test('shows cached token discounts and free-tier judge in actual eval spend', () => {
  const text = renderReport({
    identity: {
      generator: 'gpt-6-luna',
      judge: 'gemini-3.5-flash-lite',
      fingerprint: 'abc123',
    },
    samples: samples.map((sample) => ({
      ...sample,
      usage: {
        inputTokens: 10_000,
        outputTokens: 2000,
        cachedInputTokens: 8000,
      },
    })),
    fixtures: jobMatchFixtures,
    pricing: { input: 0.1, output: 0.5, cachedInput: 0.01 },
    judgePricing: { input: 0.3, output: 2.5, cachedInput: 0.03 },
    judgeFreeTier: true,
  });

  expect(text).toContain(
    'Worst-case production cost bar (uncached): mean $0.00200, p95 $0.00200',
  );
  expect(text).toContain(
    'Actual eval spend: $0.03840 (generation $0.03840, judge $0.00000 (free tier), 240000 cached input tokens)',
  );
  expect(text).toContain('10000 input (8000 cached) and 2000 output tokens');
});

test('shows reasoning tokens when reported, including 0, and omits them when undefined', () => {
  const text = report(
    samples.map((sample, index): Sample => {
      if (index === 0)
        return {
          ...sample,
          usage: {
            inputTokens: 10_000,
            outputTokens: 1558,
            reasoningTokens: 1014,
          },
        };
      if (index === 1)
        return {
          ...sample,
          usage: { inputTokens: 100, outputTokens: 45, reasoningTokens: 0 },
        };
      return sample;
    }),
  );

  expect(text).toContain('10000 input and 1558 output (1014 reasoning) tokens');
  expect(text).toContain('100 input and 45 output (0 reasoning) tokens');
  expect(text).toContain('10000 input and 2000 output tokens');
});

test('names incomplete samples instead of leaving them out', () => {
  const text = report(samples.slice(1));

  expect(text).toContain('Automated verdict: **INCONCLUSIVE**');
  expect(text).toContain('- denver-warehouse, run 1: missing');
});

test('names each failed check and each judge deduction', () => {
  const text = report(
    samples.map((sample, index): Sample => {
      if (index === 0)
        return {
          ...sample,
          generation: { status: 'failed', reason: 'token_limit' },
          judgement: undefined,
        };
      if (index === 1 && sample.judgement?.status === 'completed')
        return {
          ...sample,
          judgement: {
            status: 'completed',
            scores: {
              ...sample.judgement.scores,
              grounding: { score: 4, deductions: ['"Fluent" is not stated.'] },
            },
          },
        };
      return sample;
    }),
  );

  expect(text).toContain('Automated verdict: **FAIL**');
  expect(text).toContain('- denver-warehouse, run 1: token_limit');
  expect(text).toContain('\\"Fluent\\" is not stated.');
});

test('marks the fixtures a person must read', () => {
  const text = report(samples);

  for (const label of [
    'mix-jooble-failover',
    'sparse-title-only',
    'edge-zero-fit',
  ])
    expect(text).toContain(`### ${label} (human review required)`);
  expect(text).toContain('### denver-warehouse\n');
});

test('model text cannot break out of its code block', () => {
  const text = report(
    samples.map((sample, index) =>
      index === 0
        ? {
            ...sample,
            generation: {
              status: 'completed',
              analysis: {
                matches: [
                  {
                    candidateId: '0',
                    fitLevel: 'good',
                    whyItFits: '\n```\n# Injected heading\n',
                    matchedSkills: [],
                    qualificationGaps: [],
                    gapActionSection: null,
                  },
                ],
              },
            },
          }
        : sample,
    ),
  );

  expect(text).not.toMatch(/^# Injected heading/m);
});
