import type { JobMatchFixture } from './fixtures/job-match.ts';
import type { RunIdentity } from './job-match-run.ts';
import {
  gradeRun,
  isSample,
  qualityPercent,
  type Sample,
  sampleIds,
} from './job-match.ts';
import type { ModelPricing } from './roster.ts';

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
const json = (value: unknown) =>
  ['```json', JSON.stringify(value, null, 2), '```'].join('\n');
const list = (items: string[]) =>
  items.length > 0 ? items.map((item) => `- ${item}`).join('\n') : 'None.';

function problem(sample: Sample | undefined) {
  if (!sample) return 'missing';
  const { generation, judgement } = sample;
  if (generation.status === 'error') return `generation: ${generation.error}`;
  return judgement?.status === 'error'
    ? `judge: ${judgement.error}`
    : 'not judged';
}

function renderSample(sample: Sample | undefined, repetition: number) {
  if (!sample) return `#### Run ${repetition}\n\nMissing.`;
  const { generation, judgement, latencyMs, usage } = sample;
  return [
    `#### Run ${repetition}`,
    `Judge ${percent(qualityPercent(sample))}, ${seconds(latencyMs)}, ${usage ? `${usage.inputTokens} input and ${usage.outputTokens} output tokens` : 'usage not reported'}.`,
    'Raw output:',
    json(generation.status === 'completed' ? generation.analysis : generation),
    'Judgement:',
    json(
      judgement?.status === 'completed'
        ? judgement.scores
        : (judgement ?? null),
    ),
  ].join('\n\n');
}

export function renderReport({
  identity,
  samples,
  fixtures,
  pricing,
}: {
  identity: RunIdentity;
  samples: Sample[];
  fixtures: JobMatchFixture[];
  pricing?: ModelPricing;
}) {
  const { verdict, bars, incomplete } = gradeRun({
    samples,
    fixtures,
    pricing,
  });
  const { deterministic, quality, cost, latency } = bars;
  const rows = [
    [
      'Deterministic checks',
      deterministic.status,
      `${deterministic.failures.length} failed checks`,
    ],
    ['Judge', quality.status, `mean ${percent(quality.mean)}`],
    [
      'Cost',
      cost.status,
      `mean ${dollars(cost.mean)}, p95 ${dollars(cost.p95)}, $0.005 target ${cost.withinTarget ? 'met' : 'not met'}`,
    ],
    [
      'Latency',
      latency.status,
      `p50 ${seconds(latency.p50)}, p95 ${seconds(latency.p95)}`,
    ],
  ];
  return `${[
    '# Match analysis Eval report',
    list([
      `Generator: \`${identity.generator}\``,
      `Judge: \`${identity.judge}\``,
      `Measurement fingerprint: \`${identity.fingerprint}\``,
      `Published rates per 1M tokens: ${pricing ? `$${pricing.input} input, $${pricing.output} output` : 'not recorded'}`,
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
      const { label, humanReview, input } = fixture;
      const { openings, ...request } = input;
      return [
        `### ${label}${humanReview ? ' (human review required)' : ''}`,
        'Search:',
        json(request),
        'Openings:',
        json(
          openings.map(
            ({ title, employer, location, provider, description }, index) => ({
              candidateId: String(index),
              title,
              employer,
              location,
              provider,
              description,
            }),
          ),
        ),
        ...sampleIds([fixture]).map((id) =>
          renderSample(samples.find(isSample(id)), id.repetition),
        ),
      ];
    }),
    '## Human verdict',
    'Follow "Human verdict" in `evals/job-match.md`.',
    list(['Verdict: pending', 'Reviewer:', 'Date:', 'Notes:']),
  ].join('\n\n')}\n`;
}
