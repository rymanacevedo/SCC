import { z } from 'zod';
import { actualCostUsd, type TokenUsage, worstCaseCostUsd } from './cost.ts';
import { FAILURE_REASONS, type FailureReason } from './execution.ts';
import type { ModelPricing } from './roster.ts';

export const REPETITIONS = 2;

export const TOP_SCORE = 5;

export type EvalFixture = {
  label: string;
  /** A person must read this fixture's samples before giving a verdict. */
  humanReview?: true;
  /** Included in quick `--smoke` runs without a judge. */
  smoke?: boolean;
};

export const dimensionSchema = z
  .object({
    score: z.number().int().min(1).max(TOP_SCORE),
    deductions: z
      .array(z.string().min(1))
      .describe(
        'One entry per deduction: quote the offending claim and explain it. Empty only for a score of 5.',
      ),
  })
  .refine(
    ({ score, deductions }) => score === TOP_SCORE || deductions.length > 0,
    { message: 'A score below 5 needs a deduction.' },
  );
export type DimensionScore = z.infer<typeof dimensionSchema>;

const tokenUsageSchema = z.object({
  inputTokens: z.number(),
  outputTokens: z.number(),
  cachedInputTokens: z.number().optional(),
});

const errorSchema = z.object({
  status: z.literal('error'),
  error: z.string(),
});
const failedGenerationSchema = z.object({
  status: z.literal('failed'),
  reason: z.enum(FAILURE_REASONS),
});
/** A saved sample of one judged Eval, from the fields its completed generation adds and its judgement. */
export const judgedSampleSchema = <
  Output extends z.ZodRawShape,
  Judgement extends z.ZodType,
>(
  output: Output,
  judgementSchema: Judgement,
) =>
  z.object({
    fixture: z.string(),
    repetition: z.number().int(),
    latencyMs: z.number(),
    usage: tokenUsageSchema.optional(),
    judgeUsage: tokenUsageSchema.optional(),
    generation: z.discriminatedUnion('status', [
      z.object({ status: z.literal('completed'), ...output }),
      failedGenerationSchema,
      errorSchema,
    ]),
    judgement: z
      .discriminatedUnion('status', [
        z.object({ status: z.literal('completed'), scores: judgementSchema }),
        errorSchema,
      ])
      .optional(),
  });

export type CompletedGeneration = { status: 'completed' };

export type JudgedSample<
  Completed extends CompletedGeneration,
  Key extends string,
> = {
  fixture: string;
  repetition: number;
  latencyMs: number;
  usage?: TokenUsage | undefined;
  judgeUsage?: TokenUsage | undefined;
  /** `failed`: the model's own fault, so it counts. `error`: rerun it. */
  generation:
    | Completed
    | { status: 'failed'; reason: FailureReason }
    | { status: 'error'; error: string };
  judgement?:
    | { status: 'completed'; scores: Record<Key, DimensionScore> }
    | { status: 'error'; error: string }
    | undefined;
};

export type SampleId = { fixture: string; repetition: number };
type Status = 'pass' | 'fail' | 'inconclusive';

/** How one judged Eval checks, scores and bounds its samples. */
export type Grading<
  Fixture extends EvalFixture,
  Completed extends CompletedGeneration,
  Key extends string,
> = {
  dimensions: readonly { key: Key; name: string }[];
  failedChecks: (
    sample: JudgedSample<Completed, Key>,
    fixture: Fixture,
  ) => string[];
  /** The lowest score any judged sample may get on one dimension. */
  scoreFloor?: { key: Key; atLeast: number };
  limits: {
    /** Uncached mean and p95 per call must both stay below this. */
    costBelowUsd: number;
    /** Reported beside the bar, but never fails it. */
    costTargetUsd?: number;
    p50Ms: number;
    p95Ms: number;
  };
};

export type GradeInput<Fixture, Sample> = {
  samples: Sample[];
  fixtures: Fixture[];
  pricing?: ModelPricing;
  repetitions?: number;
  skipJudge?: boolean;
  judgePricing?: ModelPricing;
  judgeFreeTier?: boolean;
};

/** Fixture-major order (`f1 rep1, f1 rep2, f2 rep1, f2 rep2`) maximizes prompt cache hits. */
export const sampleIds = (
  fixtures: EvalFixture[],
  repetitions = REPETITIONS,
): SampleId[] =>
  fixtures.flatMap(({ label: fixture }) =>
    Array.from({ length: repetitions }, (_, index) => ({
      fixture,
      repetition: index + 1,
    })),
  );

export const isSample =
  ({ fixture, repetition }: SampleId) =>
  (sample: SampleId) =>
    sample.fixture === fixture && sample.repetition === repetition;

export function isComplete<
  Fixture extends EvalFixture,
  Completed extends CompletedGeneration,
  Key extends string,
>(
  { failedChecks }: Pick<Grading<Fixture, Completed, Key>, 'failedChecks'>,
  sample: JudgedSample<Completed, Key>,
  fixture?: Fixture,
  options: { skipJudge?: boolean } = {},
) {
  const { generation, judgement } = sample;
  if (generation.status === 'failed') return true;
  if (generation.status !== 'completed') return false;
  if (options.skipJudge) return true;
  if (fixture && failedChecks(sample, fixture).length > 0) return true;
  return judgement?.status === 'completed';
}

/** A failed generation scores 0; an unjudged one has no score. */
export function qualityPercent<
  Completed extends CompletedGeneration,
  Key extends string,
>(
  dimensions: readonly { key: Key }[],
  { generation, judgement }: JudgedSample<Completed, Key>,
) {
  if (generation.status === 'failed') return 0;
  if (judgement?.status !== 'completed') return undefined;
  const { scores } = judgement;
  return (
    (100 / (TOP_SCORE * dimensions.length)) *
    sum(dimensions.map(({ key }) => scores[key].score))
  );
}

function mean(values: number[]) {
  return values.length === 0 ? undefined : sum(values) / values.length;
}

function percentile(values: number[], percent: number) {
  return values.toSorted((left, right) => left - right)[
    Math.ceil((percent * values.length) / 100) - 1
  ];
}

function sum(values: number[]) {
  return values.reduce((total, value) => total + value, 0);
}

const defined = <T>(values: (T | undefined)[]): T[] =>
  values.filter((value) => value !== undefined);

function judgeCostUsd(
  judged: { judgeUsage?: TokenUsage | undefined }[],
  pricing: ModelPricing | undefined,
) {
  if (judged.length === 0) return 0;
  if (!pricing) return undefined;
  const costs = defined(
    judged.map(({ judgeUsage }) =>
      judgeUsage ? actualCostUsd(judgeUsage, pricing) : undefined,
    ),
  );
  return costs.length === judged.length ? sum(costs) : undefined;
}

/** Grades the raw model output of a run against its pre-flip pass bars. */
export function gradeJudgedRun<
  Fixture extends EvalFixture,
  Completed extends CompletedGeneration,
  Key extends string,
>(
  grading: Grading<Fixture, Completed, Key>,
  {
    samples,
    fixtures,
    pricing,
    repetitions = REPETITIONS,
    skipJudge = false,
    judgePricing,
    judgeFreeTier = false,
  }: GradeInput<Fixture, JudgedSample<Completed, Key>>,
) {
  const { dimensions, failedChecks, limits, scoreFloor } = grading;
  const quality = (sample: JudgedSample<Completed, Key>) =>
    qualityPercent(dimensions, sample);
  const expectedIds = sampleIds(fixtures, repetitions);
  const fixtureByLabel = new Map(
    fixtures.map((fixture) => [fixture.label, fixture]),
  );
  const graded = defined(expectedIds.map((id) => samples.find(isSample(id))));
  const incomplete = expectedIds.filter((id) => {
    const sample = graded.find(isSample(id));
    if (!sample) return true;
    return !isComplete(grading, sample, fixtureByLabel.get(id.fixture), {
      skipJudge,
    });
  });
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
        defined(graded.filter(({ fixture }) => fixture === label).map(quality)),
      ),
    ]),
  );
  const qualityMean = mean(defined(graded.map(quality)));

  const belowFloor = graded.flatMap(({ fixture, repetition, judgement }) => {
    if (!scoreFloor || judgement?.status !== 'completed') return [];
    const { score } = judgement.scores[scoreFloor.key];
    return score < scoreFloor.atLeast ? [{ fixture, repetition, score }] : [];
  });

  const costs = defined(
    graded.map((sample) =>
      sample.usage && pricing
        ? worstCaseCostUsd(sample.usage, pricing)
        : undefined,
    ),
  );
  const costMean = mean(costs);
  const costP95 = percentile(costs, 95);
  const costWithin = (limit: (cost: number) => boolean) =>
    [costMean, costP95].every((cost) => cost !== undefined && limit(cost));
  const { costTargetUsd } = limits;

  const actualGenCosts = defined(
    graded.map((sample) =>
      sample.usage && pricing
        ? actualCostUsd(sample.usage, pricing)
        : undefined,
    ),
  );
  const generationActualUsd =
    pricing && actualGenCosts.length === graded.length
      ? sum(actualGenCosts)
      : undefined;

  const judgedSamples = graded.filter(
    (sample) => sample.judgement?.status === 'completed',
  );
  const judgeActualUsd =
    skipJudge || judgeFreeTier ? 0 : judgeCostUsd(judgedSamples, judgePricing);
  const cachedInputTokens = sum(
    graded.map((sample) => sample.usage?.cachedInputTokens ?? 0),
  );
  const actualCost = {
    generationUsd: generationActualUsd,
    judgeUsd: judgeActualUsd,
    totalUsd:
      generationActualUsd !== undefined && judgeActualUsd !== undefined
        ? generationActualUsd + judgeActualUsd
        : undefined,
    cachedInputTokens,
    judgeFreeTier,
  };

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
        !skipJudge,
      ),
      mean: qualityMean,
      fixtureMeans,
    },
    ...(scoreFloor && {
      scoreFloor: {
        status: status(belowFloor.length === 0, !skipJudge),
        below: belowFloor,
      },
    }),
    cost: {
      status: status(
        costWithin((cost) => cost < limits.costBelowUsd),
        costs.length === graded.length,
      ),
      mean: costMean,
      p95: costP95,
      withinTarget:
        costTargetUsd === undefined
          ? undefined
          : costWithin((cost) => cost <= costTargetUsd),
    },
    latency: {
      status: status(
        (p50 ?? Infinity) <= limits.p50Ms && (p95 ?? Infinity) <= limits.p95Ms,
      ),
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
  return { verdict, bars, incomplete, actualCost };
}
