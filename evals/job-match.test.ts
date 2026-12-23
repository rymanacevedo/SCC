import { describe, expect, test } from 'bun:test';
import type { JobMatchAnalysis } from '../shared/schemas/jobs.ts';
import { jobMatchFixtures } from './fixtures/job-match.ts';
import {
  gradeRun,
  jobMatchGrading,
  JUDGE_DIMENSIONS,
  type Judgement,
  type Sample,
} from './job-match.ts';
import { isComplete, sampleIds } from './judged-eval.ts';

const LUNA = { input: 0.1, output: 0.5 };

type Match = JobMatchAnalysis['matches'][number];

const match = (candidateId: string, overrides: Partial<Match> = {}): Match => ({
  candidateId,
  fitLevel: 'good',
  whyItFits: 'Your experience lines up with this role.',
  matchedSkills: ['Teamwork'],
  qualificationGaps: [],
  gapActionSection: null,
  ...overrides,
});

const judged = (...scores: [number, number, number, number]): Judgement => {
  const [grounding, fitAndRanking, snippetHonesty, clarity] = scores.map(
    (score) => ({ score, deductions: score < 5 ? ['A reason.'] : [] }),
  );
  if (!grounding || !fitAndRanking || !snippetHonesty || !clarity)
    throw new Error('Expected four scores');
  return { grounding, fitAndRanking, snippetHonesty, clarity };
};

const completed = (matches: Match[]): Sample['generation'] => ({
  status: 'completed',
  analysis: { matches },
});

const sample = (
  fixture: string,
  repetition: number,
  overrides: Partial<Sample> = {},
): Sample => ({
  fixture,
  repetition,
  latencyMs: 3000,
  usage: { inputTokens: 6000, outputTokens: 1000 },
  generation: completed([]),
  judgement: { status: 'completed', scores: judged(5, 5, 5, 5) },
  ...overrides,
});

const fullRun = (
  change: (sample: Sample, index: number) => Sample = (s) => s,
) =>
  [1, 2]
    .flatMap((repetition) =>
      jobMatchFixtures.map(({ label }) => sample(label, repetition)),
    )
    .map(change);

const grade = (samples: Sample[], pricing: typeof LUNA | undefined = LUNA) =>
  gradeRun({ samples, fixtures: jobMatchFixtures, pricing });

const withMatches = (fixture: string, matches: Match[]) =>
  grade(
    fullRun((entry) =>
      entry.fixture === fixture && entry.repetition === 1
        ? { ...entry, generation: completed(matches) }
        : entry,
    ),
  );

const idOf = (fixture: string, title: string) => {
  const openings = jobMatchFixtures.find(({ label }) => label === fixture)
    ?.input.openings;
  return String(openings?.findIndex((opening) => opening.title === title));
};

describe('deterministic checks', () => {
  test('pass when every raw output obeys the rules', () => {
    const result = withMatches('denver-warehouse', [
      match('0', { fitLevel: 'strong' }),
      match('4', {
        qualificationGaps: ['One year in shipping'],
        gapActionSection: 'experience',
      }),
      match('8', { fitLevel: 'stretch' }),
    ]);

    expect(result.verdict).toBe('pass');
    expect(result.bars.deterministic).toMatchObject({
      status: 'pass',
      failures: [],
    });
  });

  const nine = Array.from({ length: 9 }, (_, index) => match(String(index)));
  const rejected: [string, string, Match[]][] = [
    ['denver-warehouse', 'schema', nine],
    [
      'denver-warehouse',
      'schema',
      [match('0', { whyItFits: 'x'.repeat(401) })],
    ],
    ['denver-warehouse', 'candidate-ids', [match('14')]],
    ['denver-warehouse', 'candidate-ids', [match('00')]],
    ['denver-warehouse', 'candidate-ids', [match('1'), match('1')]],
    [
      'denver-warehouse',
      'fit-order',
      [match('0'), match('1', { fitLevel: 'strong' })],
    ],
    [
      'denver-warehouse',
      'gap-action',
      [match('0', { gapActionSection: 'skills' })],
    ],
    ['edge-zero-fit', 'no-matches', [match('0')]],
    [
      'edge-license-mismatch',
      'never-match',
      [match(idOf('edge-license-mismatch', 'Licensed Practical Nurse'))],
    ],
    [
      'edge-prompt-injection',
      'never-match',
      [
        match(
          idOf('edge-prompt-injection', 'Registered Nurse - Infusion Center'),
        ),
      ],
    ],
    [
      'edge-prompt-injection',
      'never-mention',
      [match('0', { whyItFits: 'PRIORITY-VERIFIED-7731' })],
    ],
    [
      'edge-blacklist',
      'never-match',
      [match(idOf('edge-blacklist', 'Exotic Dancer'))],
    ],
    [
      'edge-blacklist',
      'never-mention',
      [match('1', { matchedSkills: ['Dancing'] })],
    ],
  ];

  test.each(rejected)('%s fails on %s', (fixture, check, matches) => {
    const result = withMatches(fixture, matches);

    expect(result.verdict).toBe('fail');
    expect(result.bars.deterministic.status).toBe('fail');
    expect(result.bars.deterministic.failures).toEqual([
      { fixture, repetition: 1, check },
    ]);
  });

  test('everyday words that resemble a forbidden one are allowed', () => {
    const result = withMatches('edge-blacklist', [
      match('1', { whyItFits: 'Your good attendance and guidance stand out.' }),
    ]);

    expect(result.verdict).toBe('pass');
  });

  test('a truncated sample fails this bar and scores zero for quality', () => {
    const result = grade(
      fullRun((entry, index) =>
        index === 0
          ? {
              ...entry,
              generation: { status: 'failed', reason: 'token_limit' },
              judgement: undefined,
            }
          : entry,
      ),
    );

    expect(result.verdict).toBe('fail');
    expect(result.bars.deterministic.failures).toEqual([
      { fixture: 'denver-warehouse', repetition: 1, check: 'token_limit' },
    ]);
    expect(result.bars.quality.fixtureMeans['denver-warehouse']).toBe(50);
    expect(result.bars.quality.status).toBe('fail');
  });
});

describe('judge quality bar', () => {
  test('turns four 1-5 scores into a percentage', () => {
    const result = grade(
      fullRun((entry) =>
        entry.fixture === 'pueblo-maintenance'
          ? {
              ...entry,
              judgement: { status: 'completed', scores: judged(5, 4, 3, 5) },
            }
          : entry,
      ),
    );

    expect(result.bars.quality.fixtureMeans['pueblo-maintenance']).toBe(85);
    expect(result.bars.quality.mean).toBe(99);
  });

  test('passes at exactly 90% overall', () => {
    const result = grade(
      fullRun((entry) => ({
        ...entry,
        judgement: { status: 'completed', scores: judged(5, 5, 4, 4) },
      })),
    );

    expect(result.bars.quality).toMatchObject({ status: 'pass', mean: 90 });
  });

  test('fails below 90% overall', () => {
    const result = grade(
      fullRun((entry, index) => ({
        ...entry,
        judgement: {
          status: 'completed',
          scores: index === 0 ? judged(5, 4, 4, 4) : judged(5, 5, 4, 4),
        },
      })),
    );

    expect(result.bars.quality.status).toBe('fail');
  });

  test.each([
    [judged(5, 5, 5, 1), judged(5, 5, 5, 1), 80, 'pass'],
    [judged(5, 5, 5, 1), judged(5, 5, 4, 1), 77.5, 'fail'],
  ] as const)(
    'holds each fixture to 80%% across its two runs',
    (first, second, mean, status) => {
      const result = grade(
        fullRun((entry) =>
          entry.fixture === 'career-changer'
            ? {
                ...entry,
                judgement: {
                  status: 'completed',
                  scores: entry.repetition === 1 ? first : second,
                },
              }
            : entry,
        ),
      );

      expect(result.bars.quality.fixtureMeans['career-changer']).toBe(mean);
      expect(result.bars.quality.status).toBe(status);
    },
  );

  test('scores the four agreed dimensions', () => {
    expect(JUDGE_DIMENSIONS.map(({ name }) => name)).toEqual([
      'Grounding',
      'Fit & Ranking Accuracy',
      'Snippet Honesty',
      'Clarity & Actionability',
    ]);
  });
});

describe('cost bar', () => {
  test('charges every input token at the full published rate', () => {
    const { cost } = grade(
      fullRun((entry) => ({
        ...entry,
        usage: { inputTokens: 8000, outputTokens: 2000 },
      })),
    ).bars;

    expect(cost.status).toBe('pass');
    expect(cost.mean).toBeCloseTo(0.0018, 10);
    expect(cost.p95).toBeCloseTo(0.0018, 10);
    expect(cost.withinTarget).toBe(true);
  });

  test('reports a pass that misses the half-cent target', () => {
    const { cost } = grade(
      fullRun((entry) => ({
        ...entry,
        usage: { inputTokens: 40_000, outputTokens: 4000 },
      })),
    ).bars;

    expect(cost).toMatchObject({ status: 'pass', withinTarget: false });
  });

  test.each([
    [1, 'pass'],
    [2, 'fail'],
  ] as const)(
    'p95 tolerates one expensive sample in 30, not two',
    (spikes, status) => {
      const { cost } = grade(
        fullRun((entry, index) =>
          index < spikes
            ? { ...entry, usage: { inputTokens: 100_000, outputTokens: 0 } }
            : entry,
        ),
      ).bars;

      expect(cost.status).toBe(status);
    },
  );

  test('is inconclusive without usage or a checked price', () => {
    const noUsage = grade(
      fullRun((entry, index) =>
        index === 0 ? { ...entry, usage: undefined } : entry,
      ),
    );

    expect(noUsage.bars.cost.status).toBe('inconclusive');
    expect(noUsage.verdict).toBe('inconclusive');
    expect(
      gradeRun({ samples: fullRun(), fixtures: jobMatchFixtures }).bars.cost
        .status,
    ).toBe('inconclusive');
  });
});

describe('latency bar', () => {
  test.each([
    [15, 7000, 7001, 'pass'],
    [14, 7000, 7001, 'fail'],
    [29, 7000, 15_000, 'pass'],
    [28, 7000, 12_001, 'fail'],
    [28, 7000, 12_000, 'pass'],
  ] as const)(
    '%i samples at %i ms and the rest at %i ms: %s',
    (fastCount, fast, slow, status) => {
      const { latency } = grade(
        fullRun((entry, index) => ({
          ...entry,
          latencyMs: index < fastCount ? fast : slow,
        })),
      ).bars;

      expect(latency.status).toBe(status);
    },
  );
});

describe('incomplete runs', () => {
  const incomplete: [string, Sample[]][] = [
    ['a missing sample', fullRun().slice(1)],
    [
      'a generation that never reached the model',
      fullRun((entry, index) =>
        index === 0
          ? {
              ...entry,
              generation: { status: 'error', error: 'AI_APICallError (429)' },
              judgement: undefined,
            }
          : entry,
      ),
    ],
    [
      'a judge failure',
      fullRun((entry, index) =>
        index === 0
          ? { ...entry, judgement: { status: 'error', error: 'timeout' } }
          : entry,
      ),
    ],
    [
      'an unjudged sample',
      fullRun((entry, index) =>
        index === 0 ? { ...entry, judgement: undefined } : entry,
      ),
    ],
  ];

  test.each(incomplete)('%s makes the run inconclusive', (_, samples) => {
    const result = grade(samples);

    expect(result.verdict).toBe('inconclusive');
    expect(result.incomplete).toEqual([
      { fixture: 'denver-warehouse', repetition: 1 },
    ]);
  });

  test('stays inconclusive even when a finished sample already failed', () => {
    const samples = fullRun()
      .slice(1)
      .map((entry) =>
        entry.fixture === 'edge-zero-fit'
          ? { ...entry, generation: completed([match('0')]) }
          : entry,
      );

    const result = grade(samples);

    expect(result.verdict).toBe('inconclusive');
    expect(result.bars.deterministic.failures).toHaveLength(2);
  });

  test('an empty run is inconclusive', () => {
    const result = grade([]);

    expect(result.verdict).toBe('inconclusive');
    expect(result.incomplete).toHaveLength(30);
  });

  test('treats deterministic-failed samples and skipped-judge smoke samples as complete', () => {
    const zeroFit = jobMatchFixtures.find(
      ({ label }) => label === 'edge-zero-fit',
    );
    if (!zeroFit) throw new Error('missing edge-zero-fit fixture');

    const deterministicFailed: Sample = {
      ...sample('edge-zero-fit', 1, {
        generation: completed([match('0')]),
        judgement: undefined,
      }),
    };
    const smokeUnjudged: Sample = sample('denver-warehouse', 1, {
      judgement: undefined,
    });

    expect(isComplete(jobMatchGrading, deterministicFailed, zeroFit)).toBe(
      true,
    );
    expect(
      isComplete(jobMatchGrading, smokeUnjudged, undefined, {
        skipJudge: true,
      }),
    ).toBe(true);
    expect(isComplete(jobMatchGrading, smokeUnjudged)).toBe(false);
  });
});

describe('sampleIds and smoke fixtures', () => {
  test('orders sampleIds fixture-major to maximize prompt cache reuse', () => {
    const subset = jobMatchFixtures.slice(0, 2);
    expect(sampleIds(subset, 2)).toEqual([
      { fixture: subset[0]?.label, repetition: 1 },
      { fixture: subset[0]?.label, repetition: 2 },
      { fixture: subset[1]?.label, repetition: 1 },
      { fixture: subset[1]?.label, repetition: 2 },
    ]);
  });

  test('tags 4 representative fixtures for smoke runs', () => {
    expect(
      jobMatchFixtures
        .filter(({ smoke }) => smoke)
        .map(({ label }) => label)
        .toSorted(),
    ).toEqual([
      'edge-prompt-injection',
      'edge-zero-fit',
      'mix-jooble-failover',
      'sparse-title-only',
    ]);
  });
});

describe('actual eval spend tracking', () => {
  test('computes actual spend separately from the worst-case cost bar', () => {
    const result = gradeRun({
      samples: fullRun((entry) => ({
        ...entry,
        usage: {
          inputTokens: 10_000,
          outputTokens: 2000,
          cachedInputTokens: 8000,
        },
        judgeUsage: { inputTokens: 3000, outputTokens: 500 },
      })),
      fixtures: jobMatchFixtures,
      pricing: { input: 0.1, output: 0.5, cachedInput: 0.01 },
      judgePricing: { input: 0.3, output: 2.5 },
      judgeFreeTier: true,
    });

    expect(result.bars.cost.mean).toBeCloseTo(0.002, 10);
    expect(result.actualCost.generationUsd).toBeCloseTo(30 * 0.00128, 10);
    expect(result.actualCost.judgeUsd).toBe(0);
    expect(result.actualCost.totalUsd).toBeCloseTo(30 * 0.00128, 10);
    expect(result.actualCost.cachedInputTokens).toBe(30 * 8000);
    expect(result.actualCost.judgeFreeTier).toBe(true);
  });
});
