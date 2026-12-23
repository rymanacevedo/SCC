import { z } from 'zod';
import {
  BoundedJobMatchAnalysisSchema,
  FIT_LEVELS,
  type JobMatchAnalysis,
} from '../shared/schemas/jobs.ts';
import type { JobMatchFixture } from './fixtures/job-match.ts';
import {
  dimensionSchema,
  errorSchema,
  failedGenerationSchema,
  type GradeInput,
  gradeJudgedRun,
  type Grading,
  isComplete as isJudgedComplete,
  type JudgedSample,
  sampleFields,
} from './judged-eval.ts';

export { REPETITIONS, sampleIds } from './judged-eval.ts';

export const JUDGE_DIMENSIONS = [
  { key: 'grounding', name: 'Grounding' },
  { key: 'fitAndRanking', name: 'Fit & Ranking Accuracy' },
  { key: 'snippetHonesty', name: 'Snippet Honesty' },
  { key: 'clarity', name: 'Clarity & Actionability' },
] as const;
type Dimension = (typeof JUDGE_DIMENSIONS)[number]['key'];

export const judgementSchema = z.object({
  grounding: dimensionSchema,
  fitAndRanking: dimensionSchema,
  snippetHonesty: dimensionSchema,
  clarity: dimensionSchema,
});
export type Judgement = z.infer<typeof judgementSchema>;

export type MatchGeneration = {
  status: 'completed';
  analysis: JobMatchAnalysis;
};
export type Sample = JudgedSample<MatchGeneration, Dimension>;

export const sampleSchema: z.ZodType<Sample> = z.object({
  ...sampleFields,
  generation: z.discriminatedUnion('status', [
    z.object({
      status: z.literal('completed'),
      analysis: z.custom<JobMatchAnalysis>(
        (value) => typeof value === 'object' && value !== null,
      ),
    }),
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

export function failedChecks(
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

export const jobMatchGrading: Grading<
  JobMatchFixture,
  MatchGeneration,
  Dimension
> = {
  dimensions: JUDGE_DIMENSIONS,
  failedChecks,
  limits: {
    costBelowUsd: 0.01,
    costTargetUsd: 0.005,
    p50Ms: 7000,
    p95Ms: 12_000,
  },
};

export const isComplete = (
  sample: Sample,
  fixture?: JobMatchFixture,
  options?: { skipJudge?: boolean },
) => isJudgedComplete(jobMatchGrading, sample, fixture, options);

export const gradeRun = (input: GradeInput<JobMatchFixture, Sample>) =>
  gradeJudgedRun(jobMatchGrading, input);
