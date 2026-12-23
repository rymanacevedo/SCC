import type { TokenUsage } from './cost.ts';
import {
  type CompletedGeneration,
  type EvalFixture,
  type GradeInput,
  gradeJudgedRun,
  type Grading,
  isSample,
  type JudgedSample,
  qualityPercent,
  REPETITIONS,
  sampleIds,
  TOP_SCORE,
} from './judged-eval.ts';
import type { RunIdentity } from './judged-run.ts';

/** How one judged Eval names itself and shows a fixture and its raw output. */
export type JudgedReport<
  Fixture extends EvalFixture,
  Completed extends CompletedGeneration,
  Key extends string,
> = {
  title: string;
  /** The guide in this folder that holds the "Human verdict" steps. */
  guide: string;
  grading: Grading<Fixture, Completed, Key>;
  /** Markdown blocks a person needs to check the fixture's samples. */
  evidence: (fixture: Fixture) => string[];
  output: (generation: Completed) => unknown;
};

const NOT_MEASURED = 'not measured';
const format = (
  value: number | undefined,
  text: (measured: number) => string,
) => (value === undefined ? NOT_MEASURED : text(value));
const percent = (value: number | undefined) =>
  format(value, (score) => `${score.toFixed(1)}%`);
const dollars = (value: number | undefined) =>
  format(value, (cost) => `$${cost.toFixed(5)}`);
const seconds = (value: number | undefined) =>
  format(value, (ms) => `${(ms / 1000).toFixed(1)} s`);
export const json = (value: unknown) =>
  ['```json', JSON.stringify(value, null, 2), '```'].join('\n');
const list = (items: string[]) =>
  items.length > 0 ? items.map((item) => `- ${item}`).join('\n') : 'None.';

function problem(
  sample: JudgedSample<CompletedGeneration, string> | undefined,
) {
  if (!sample) return 'missing';
  const { generation, judgement } = sample;
  if (generation.status === 'error') return `generation: ${generation.error}`;
  return judgement?.status === 'error'
    ? `judge: ${judgement.error}`
    : 'not judged';
}

function formatUsage(usage: TokenUsage | undefined) {
  if (!usage) return 'usage not reported';
  const cached = usage.cachedInputTokens
    ? ` (${usage.cachedInputTokens} cached)`
    : '';
  const reasoning =
    usage.reasoningTokens !== undefined
      ? ` (${usage.reasoningTokens} reasoning)`
      : '';
  return `${usage.inputTokens} input${cached} and ${usage.outputTokens} output${reasoning} tokens`;
}

function judgeSpend(
  skipJudge: boolean,
  cost: { judgeFreeTier: boolean; judgeUsd: number | undefined },
) {
  if (skipJudge) return '$0.00000 (skipped)';
  return cost.judgeFreeTier ? '$0.00000 (free tier)' : dollars(cost.judgeUsd);
}

function renderSample<
  Fixture extends EvalFixture,
  Completed extends CompletedGeneration,
  Key extends string,
>(
  { grading, output }: JudgedReport<Fixture, Completed, Key>,
  sample: JudgedSample<Completed, Key> | undefined,
  repetition: number,
) {
  if (!sample) return `#### Run ${repetition}\n\nMissing.`;
  const { generation, judgement, latencyMs, usage } = sample;
  return [
    `#### Run ${repetition}`,
    `Judge ${percent(qualityPercent(grading.dimensions, sample))}, ${seconds(latencyMs)}, ${formatUsage(usage)}.`,
    'Raw output:',
    json(generation.status === 'completed' ? output(generation) : generation),
    'Judgement:',
    json(
      judgement?.status === 'completed'
        ? judgement.scores
        : (judgement ?? null),
    ),
  ].join('\n\n');
}

export function renderJudgedReport<
  Fixture extends EvalFixture,
  Completed extends CompletedGeneration,
  Key extends string,
>(
  report: JudgedReport<Fixture, Completed, Key>,
  {
    identity,
    ...run
  }: GradeInput<Fixture, JudgedSample<Completed, Key>> & {
    identity: RunIdentity;
  },
) {
  const {
    samples,
    fixtures,
    pricing,
    repetitions = REPETITIONS,
    skipJudge = false,
  } = run;
  const { verdict, bars, incomplete, actualCost } = gradeJudgedRun(
    report.grading,
    run,
  );
  const { deterministic, quality, cost, latency } = bars;
  const { dimensions, scoreFloor, limits } = report.grading;
  const { costTargetUsd } = limits;
  const floor = scoreFloor &&
    bars.scoreFloor && {
      ...bars.scoreFloor,
      name: dimensions.find(({ key }) => key === scoreFloor.key)?.name,
      atLeast: scoreFloor.atLeast,
    };
  const target =
    costTargetUsd === undefined
      ? ''
      : `, $${costTargetUsd} target ${cost.withinTarget ? 'met' : 'not met'}`;
  const rows = [
    [
      'Deterministic checks',
      deterministic.status,
      `${deterministic.failures.length} failed checks`,
    ],
    ['Judge', quality.status, `mean ${percent(quality.mean)}`],
    ...(floor
      ? [
          [
            floor.name,
            floor.status,
            `${floor.below.length} samples below ${floor.atLeast}`,
          ],
        ]
      : []),
    [
      'Cost',
      cost.status,
      `mean ${dollars(cost.mean)}, p95 ${dollars(cost.p95)}${target}`,
    ],
    [
      'Latency',
      latency.status,
      `p50 ${seconds(latency.p50)}, p95 ${seconds(latency.p95)}`,
    ],
  ];
  const ratesSummary = pricing
    ? `$${pricing.input} input${pricing.cachedInput !== undefined ? ` ($${pricing.cachedInput} cached)` : ''}, $${pricing.output} output`
    : 'not recorded';
  return `${[
    `# ${report.title} Eval report`,
    list([
      `Generator: \`${identity.generator}\``,
      `Judge: \`${identity.judge}\``,
      `Measurement fingerprint: \`${identity.fingerprint}\``,
      `Published rates per 1M tokens: ${ratesSummary}`,
      `Worst-case production cost bar (uncached): mean ${dollars(cost.mean)}, p95 ${dollars(cost.p95)}`,
      `Actual eval spend: ${dollars(actualCost.totalUsd)} (generation ${dollars(actualCost.generationUsd)}, judge ${judgeSpend(skipJudge, actualCost)}, ${actualCost.cachedInputTokens} cached input tokens)`,
    ]),
    `Automated verdict: **${verdict.toUpperCase()}**`,
    [
      '| Bar | Result | Measured |',
      '| --- | --- | --- |',
      ...rows.map(
        ([bar, status = '', measured]) =>
          `| ${bar} | ${status.toUpperCase()} | ${measured} |`,
      ),
    ].join('\n'),
    '## Incomplete samples',
    list(
      incomplete.map(
        (id) =>
          `${id.fixture}, run ${id.repetition}: ${problem(samples.find(isSample(id)))}`,
      ),
    ),
    '## Failed checks',
    list(
      deterministic.failures.map(
        ({ fixture, repetition, check }) =>
          `${fixture}, run ${repetition}: ${check}`,
      ),
    ),
    ...(floor
      ? [
          `## ${floor.name} below ${floor.atLeast}`,
          list(
            floor.below.map(
              ({ fixture, repetition, score }) =>
                `${fixture}, run ${repetition}: ${score} of ${TOP_SCORE}`,
            ),
          ),
        ]
      : []),
    '## Judge means',
    [
      '| Fixture | Mean of its runs |',
      '| --- | --- |',
      ...fixtures.map(
        ({ label }) => `| ${label} | ${percent(quality.fixtureMeans[label])} |`,
      ),
    ].join('\n'),
    '## Samples',
    ...fixtures.flatMap((fixture) => {
      const { label, humanReview } = fixture;
      return [
        `### ${label}${humanReview ? ' (human review required)' : ''}`,
        ...report.evidence(fixture),
        ...sampleIds([fixture], repetitions).map((id) =>
          renderSample(report, samples.find(isSample(id)), id.repetition),
        ),
      ];
    }),
    '## Human verdict',
    `Follow "Human verdict" in \`evals/${report.guide}\`.`,
    list(['Verdict: pending', 'Reviewer:', 'Date:', 'Notes:']),
  ].join('\n\n')}\n`;
}
