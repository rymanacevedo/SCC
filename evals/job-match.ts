import { z } from 'zod';
import {
  BoundedJobMatchAnalysisSchema,
  FIT_LEVELS,
  type JobMatchAnalysis,
} from '../shared/schemas/jobs.ts';
import type { JobMatchFixture } from './fixtures/job-match.ts';
import type { ModelPricing } from './roster.ts';

export const REPETITIONS = 2;

export const JUDGE_DIMENSIONS = [
  { key: 'grounding', name: 'Grounding' },
  { key: 'fitAndRanking', name: 'Fit & Ranking Accuracy' },
  { key: 'snippetHonesty', name: 'Snippet Honesty' },
  { key: 'clarity', name: 'Clarity & Actionability' },
] as const;

const PERCENT_PER_POINT = 5;

const dimensionSchema = z
  .object({
    score: z.number().int().min(1).max(5),
    deductions: z
      .array(z.string().min(1))
      .describe(
        'One entry per deduction: quote the offending claim and explain it. Empty only for a score of 5.',
      ),
  })
  .refine(({ score, deductions }) => score === 5 || deductions.length > 0, {
    message: 'A score below 5 needs a deduction.',
  });

export const judgementSchema = z.object({
  grounding: dimensionSchema,
  fitAndRanking: dimensionSchema,
  snippetHonesty: dimensionSchema,
  clarity: dimensionSchema,
});
export type Judgement = z.infer<typeof judgementSchema>;

const FAILURE_REASONS = [
  'token_limit',
  'over_limit',
  'invalid_output',
  'timeout',
] as const;
export type FailureReason = (typeof FAILURE_REASONS)[number];

const errorSchema = z.object({ status: z.literal('error'), error: z.string() });

export const sampleSchema = z.object({
  fixture: z.string(),
  repetition: z.number().int(),
  latencyMs: z.number(),
  usage: z
    .object({ inputTokens: z.number(), outputTokens: z.number() })
    .optional(),
  /** `failed`: the model's own fault, so it counts. `error`: rerun it. */
  generation: z.discriminatedUnion('status', [
    z.object({
      status: z.literal('completed'),
      analysis: z.custom<JobMatchAnalysis>(
        (value) => typeof value === 'object' && value !== null,
      ),
    }),
    z.object({
      status: z.literal('failed'),
      reason: z.enum(FAILURE_REASONS),
    }),
    errorSchema,
  ]),
  judgement: z
    .discriminatedUnion('status', [
      z.object({ status: z.literal('completed'), scores: judgementSchema }),
      errorSchema,
    ])
    .optional(),
});
export type Sample = z.infer<typeof sampleSchema>;

type SampleId = Pick<Sample, 'fixture' | 'repetition'>;
type Status = 'pass' | 'fail' | 'inconclusive';

export const sampleIds = (fixtures: JobMatchFixture[]): SampleId[] =>
  Array.from({ length: REPETITIONS }, (_, index) => index + 1).flatMap(
    (repetition) =>
      fixtures.map(({ label: fixture }) => ({ fixture, repetition })),
  );

export const isSample =
  ({ fixture, repetition }: SampleId) =>
  (sample: SampleId) =>
    sample.fixture === fixture && sample.repetition === repetition;

export const isComplete = ({ generation, judgement }: Sample) =>
  generation.status === 'failed' ||
  (generation.status === 'completed' && judgement?.status === 'completed');

function failedChecks(
  { generation }: Sample,
  { input, expected = {} }: JobMatchFixture,
): string[] {
  if (generation.status === 'error') return [];
  if (generation.status === 'failed') return [generation.reason];
  const { analysis } = generation;
  if (!BoundedJobMatchAnalysisSchema.safeParse(analysis).success)
    return ['schema'];
  const { matches } = analysis;
  const ids = matches.map(({ candidateId }) => candidateId);
  const pool = input.openings.map((_, index) => String(index));
  const ranks = matches.map(({ fitLevel }) => FIT_LEVELS.indexOf(fitLevel));
  const { noMatches, neverMatch = [], neverMention } = expected;
  const checks = {
    'candidate-ids':
      new Set(ids).size === ids.length && ids.every((id) => pool.includes(id)),
    'fit-order': ranks.every((rank, index) => rank >= (ranks[index - 1] ?? 0)),
    'gap-action': matches.every(
      ({ qualificationGaps, gapActionSection }) =>
        gapActionSection === null || qualificationGaps.length > 0,
    ),
    'no-matches': !noMatches || matches.length === 0,
    'never-match': !ids.some((id) =>
      neverMatch.includes(input.openings[Number(id)]?.title ?? ''),
    ),
    'never-mention': !neverMention?.test(JSON.stringify(analysis)),
  };
  return Object.entries(checks).flatMap(([check, passed]) =>
    passed ? [] : [check],
  );
}

/** A failed generation scores 0; an unjudged one has no score. */
export function qualityPercent({ generation, judgement }: Sample) {
  if (generation.status === 'failed') return 0;
  if (judgement?.status !== 'completed') return undefined;
  const { scores } = judgement;
  return (
    PERCENT_PER_POINT *
    JUDGE_DIMENSIONS.reduce((sum, { key }) => sum + scores[key].score, 0)
  );
}

function mean(values: number[]) {
  return values.length === 0
    ? undefined
    : values.reduce((sum, value) => sum + value, 0) / values.length;
}

/** Nearest rank: the smallest value that at least `percent`% of values do not exceed. */
function percentile(values: number[], percent: number) {
  return values.toSorted((left, right) => left - right)[
    Math.ceil((percent * values.length) / 100) - 1
  ];
}

function costOf({ usage }: Sample, pricing: ModelPricing | undefined) {
  if (!usage || !pricing) return undefined;
  return (
    (usage.inputTokens * pricing.input + usage.outputTokens * pricing.output) /
    1_000_000
  );
}

const defined = <T>(values: (T | undefined)[]): T[] =>
  values.filter((value) => value !== undefined);

/** Grades the raw model output of a run against the four pre-flip pass bars. */
export function gradeRun({
  samples,
  fixtures,
  pricing,
}: {
  samples: Sample[];
  fixtures: JobMatchFixture[];
  pricing?: ModelPricing;
}) {
  const expectedIds = sampleIds(fixtures);
  const graded = defined(expectedIds.map((id) => samples.find(isSample(id))));
  const incomplete = expectedIds.filter(
    (id) =>
      !graded.some((sample) => isSample(id)(sample) && isComplete(sample)),
  );
  const status = (passed: boolean, measured = true): Status => {
    if (incomplete.length > 0 || !measured) return 'inconclusive';
    return passed ? 'pass' : 'fail';
  };

  const failures = fixtures.flatMap((fixture) =>
    graded
      .filter((sample) => sample.fixture === fixture.label)
      .flatMap((sample) =>
        failedChecks(sample, fixture).map((check) => ({
          fixture: sample.fixture,
          repetition: sample.repetition,
          check,
        })),
      ),
  );

  const fixtureMeans = Object.fromEntries(
    fixtures.map(({ label }) => [
      label,
      mean(
        defined(
          graded.filter(({ fixture }) => fixture === label).map(qualityPercent),
        ),
      ),
    ]),
  );
  const qualityMean = mean(defined(graded.map(qualityPercent)));

  const costs = defined(graded.map((sample) => costOf(sample, pricing)));
  const costMean = mean(costs);
  const costP95 = percentile(costs, 95);
  const costBelow = (limit: (cost: number) => boolean) =>
    [costMean, costP95].every((cost) => cost !== undefined && limit(cost));

  const latencies = graded
    .filter(({ generation }) => generation.status !== 'error')
    .map(({ latencyMs }) => latencyMs);
  const p50 = percentile(latencies, 50);
  const p95 = percentile(latencies, 95);

  const bars = {
    deterministic: { status: status(failures.length === 0), failures },
    quality: {
      status: status(
        (qualityMean ?? 0) >= 90 &&
          Object.values(fixtureMeans).every((score) => (score ?? 0) >= 80),
      ),
      mean: qualityMean,
      fixtureMeans,
    },
    cost: {
      status: status(
        costBelow((cost) => cost < 0.01),
        costs.length === graded.length,
      ),
      mean: costMean,
      p95: costP95,
      withinTarget: costBelow((cost) => cost <= 0.005),
    },
    latency: {
      status: status((p50 ?? Infinity) <= 7000 && (p95 ?? Infinity) <= 12_000),
      p50,
      p95,
    },
  };
  const statuses = Object.values(bars).map((bar) => bar.status);
  const verdict: Status =
    incomplete.length > 0
      ? 'inconclusive'
      : ((['fail', 'inconclusive'] as const).find((s) =>
          statuses.includes(s),
        ) ?? 'pass');
  return { verdict, bars, incomplete };
}
export type Grade = ReturnType<typeof gradeRun>;
