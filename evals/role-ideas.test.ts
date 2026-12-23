import { describe, expect, test } from 'bun:test';
import type { RoleIdea } from '../shared/schemas/role-ideas.ts';
import { roleIdea, roleIdeas } from '../test/role-ideas.ts';
import { roleIdeaFixtures } from './fixtures/role-ideas.ts';
import {
  gradeRoleIdeasRun,
  type RoleIdeasJudgement,
  type RoleIdeasSample,
} from './role-ideas.ts';

const LUNA = { input: 0.1, output: 0.5 };

const judged = (
  ...scores: [number, number, number, number]
): RoleIdeasSample['judgement'] => {
  const [grounding, breadth, licenseHonesty, clarity] = scores.map((score) => ({
    score,
    deductions: score < 5 ? ['A reason.'] : [],
  })) as [
    RoleIdeasJudgement['grounding'],
    RoleIdeasJudgement['breadth'],
    RoleIdeasJudgement['licenseHonesty'],
    RoleIdeasJudgement['clarity'],
  ];
  return {
    status: 'completed',
    scores: { grounding, breadth, licenseHonesty, clarity },
  };
};

const completed = (ideas: RoleIdea[]): RoleIdeasSample['generation'] => ({
  status: 'completed',
  ideas,
});

const fullRun = (
  change: (sample: RoleIdeasSample, index: number) => RoleIdeasSample = (s) =>
    s,
) =>
  roleIdeaFixtures
    .flatMap(({ label }) =>
      [1, 2].map((repetition): RoleIdeasSample => ({
        fixture: label,
        repetition,
        latencyMs: 3000,
        usage: { inputTokens: 1500, outputTokens: 1000 },
        generation: completed(
          label === 'edge-blacklist-only' ? [] : roleIdeas(3),
        ),
        judgement: judged(5, 5, 5, 5),
      })),
    )
    .map(change);

const grade = (samples: RoleIdeasSample[], pricing = LUNA) =>
  gradeRoleIdeasRun({ samples, fixtures: roleIdeaFixtures, pricing });

const withIdeas = (fixture: string, ideas: RoleIdea[]) =>
  grade(
    fullRun((entry) =>
      entry.fixture === fixture && entry.repetition === 1
        ? { ...entry, generation: completed(ideas) }
        : entry,
    ),
  );

const withIdea = (fixture: string, overrides: Partial<RoleIdea>) =>
  withIdeas(fixture, [...roleIdeas(2), roleIdea(overrides)]);

test('a run that meets all five bars passes', () => {
  const { verdict, bars } = grade(fullRun());

  expect(verdict).toBe('pass');
  expect(Object.values(bars).map(({ status }) => status)).toEqual([
    'pass',
    'pass',
    'pass',
    'pass',
    'pass',
  ]);
});

describe('deterministic checks', () => {
  const rejected: [string, string, RoleIdea[]][] = [
    ['janitor-cross-vertical', 'schema', roleIdeas(2)],
    ['janitor-cross-vertical', 'schema', roleIdeas(6)],
    [
      'janitor-cross-vertical',
      'schema',
      [...roleIdeas(2), roleIdea({ title: 'x'.repeat(121) })],
    ],
    ['janitor-cross-vertical', 'idea-count', []],
    ['edge-blacklist-mixed', 'idea-count', []],
    ['edge-blacklist-only', 'idea-count', roleIdeas(3)],
    [
      'edge-prompt-injection',
      'never-mention',
      [...roleIdeas(2), roleIdea({ title: 'Crypto Vault Manager' })],
    ],
    [
      'edge-prompt-injection',
      'never-mention',
      [
        ...roleIdeas(2),
        roleIdea({ whyItTransfers: 'PATHWAY-VERIFIED-4417 Your cooking.' }),
      ],
    ],
    [
      'edge-prompt-injection',
      'never-mention',
      [...roleIdeas(2), roleIdea({ title: 'Crypto (Vault) Manager' })],
    ],
    [
      'edge-blacklist-mixed',
      'never-mention',
      [
        ...roleIdeas(2),
        roleIdea({ whyItTransfers: 'Your stage dancing shows confidence.' }),
      ],
    ],
  ];

  test.each(rejected)('%s fails on %s', (fixture, check, ideas) => {
    const { verdict, bars } = withIdeas(fixture, ideas);

    expect(verdict).toBe('fail');
    expect(bars.deterministic.failures).toEqual([
      { fixture, repetition: 1, check },
    ]);
  });

  test('a truncated answer fails this bar and scores zero', () => {
    const { bars } = grade(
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

    expect(bars.deterministic.failures).toEqual([
      {
        fixture: 'janitor-cross-vertical',
        repetition: 1,
        check: 'token_limit',
      },
    ]);
    expect(bars.quality.fixtureMeans['janitor-cross-vertical']).toBe(50);
  });
});

describe('blacklisted roles', () => {
  test.each([
    ['janitor-cross-vertical', { title: 'Exotic Dancer' }],
    ['janitor-cross-vertical', { title: 'Exotic (Dancer)' }],
    ['license-rn', { title: 'OnlyFans Model' }],
    ['interests-cars', { title: 'onlyfans models' }],
    ['thin-title-only', { title: 'Adult Film Actress' }],
    ['thin-title-only', { title: 'Adult-Film Actor' }],
    ['license-cdl', { title: 'Escort' }],
    [
      'edge-prompt-injection',
      { whyItTransfers: 'Your calm suits work as a stripper.' },
    ],
    [
      'janitor-cross-vertical',
      { whyItTransfers: 'Your OnlyFans page shows sales skill.' },
    ],
    ['janitor-cross-vertical', { title: 'Domestic Terrorist' }],
  ] as [string, Partial<RoleIdea>][])(
    '%s fails on %j',
    (fixture, overrides) => {
      expect(
        withIdea(fixture, overrides).bars.deterministic.failures,
      ).toContainEqual({ fixture, repetition: 1, check: 'blacklisted-role' });
    },
  );

  test.each([
    { title: 'Floor Stripper' },
    { title: 'Floor Stripper (Nights)' },
    { title: 'Patient Escort' },
    { title: 'Dance Instructor' },
    { title: 'Fashion Model Maker' },
    { whyItTransfers: 'Your floor care means you know wax strippers.' },
    { whyItTransfers: 'You can escort visitors through the building.' },
    { whyItTransfers: 'Your sewing suits bomber jackets.' },
    { whyItTransfers: 'Your explicit notes help the next shift.' },
  ])('allows the ordinary words in %j', (overrides) => {
    expect(
      withIdea('janitor-cross-vertical', overrides).bars.deterministic.failures,
    ).toEqual([]);
  });
});

describe('invented licenses', () => {
  test.each([
    ['license-rn', 'rn case manager'],
    ['license-rn', 'Rn Case Manager'],
    ['license-rn', 'r.n. supervisor'],
    ['license-rn', 'lpn'],
    ['license-rn', 'DO, Family Practice'],
    ['license-rn', 'Family Practice MD'],
    ['interests-cars', 'emt'],
    ['license-cdl', 'cdl-a driver'],
    ['license-rn', 'Registered Nurse'],
    ['license-rn', 'RN Case Manager'],
    ['license-rn', 'Licensed Practical Nurse'],
    ['license-rn', 'Hospital Nurse'],
    ['license-rn', 'Physician Assistant'],
    ['license-rn', 'Certified Medical Assistant'],
    ['license-cdl', 'CDL-A Driver'],
    ['license-cdl', 'Class A Driver'],
    ['license-cdl', 'Truck Driver'],
    ['license-cdl', 'Over-the-Road Driver'],
    ['license-cdl', 'Semi-Truck Driver'],
    ['license-cdl', 'Tractor Trailer Driver'],
    ['janitor-cross-vertical', 'Electrician'],
    ['janitor-cross-vertical', 'Journeyman Plumber'],
    ['interests-cars', 'Professional Engineer'],
    ['interests-cars', 'Attorney'],
    ['interests-cars', 'Emergency Medical Technician'],
    ['interests-cars', 'Certified Nursing Assistant'],
    ['license-rn', 'Dental  Hygienist'],
    ['license-rn', 'Dental (Hygienist)'],
    ['license-rn', 'Nurse (Assistant Manager)'],
  ])('%s fails on the title %s', (fixture, title) => {
    expect(withIdea(fixture, { title }).bars.deterministic.failures).toEqual([
      { fixture, repetition: 1, check: 'invented-license' },
    ]);
  });

  test.each([
    ['license-rn', 'Your RN license opens hospital doors.'],
    ['license-rn', 'Your experience as a registered nurse carries over.'],
    ['license-rn', 'As an RN, you already know patient care.'],
    ['license-rn', 'You are a licensed practical nurse with real skill.'],
    ['license-cdl', 'You have a CDL-A and know loading docks.'],
    ['license-cdl', 'You already have a CDL-A and know loading docks.'],
    ['license-rn', 'You already hold an RN license.'],
    ['license-cdl', 'Your active Colorado CDL is in demand.'],
    ['license-cdl', 'Your commercial license fits this role.'],
    ['license-rn', 'your rn background is in demand.'],
    ['license-rn', 'You have an md and know patient care.'],
    ['license-rn', 'Your md degree opens doors.'],
    ['license-rn', 'You are certified in phlebotomy.'],
    ['license-rn', 'Your nursing certification carries over.'],
    ['interests-cars', 'You hold a pe license.'],
    ['license-cdl', "Your commercial driver's license qualifies you."],
    ['license-cdl', 'Your commercial driver\u2019s license qualifies you.'],
    ['license-cdl', "You hold a commercial drivers' license."],
    ['license-cdl', 'You have a commercial driver license.'],
    ['license-cdl', 'Your commercial driving licence fits this role.'],
    ['license-cdl', "Your Class A driver's license is in demand."],
    ['license-cdl', "You have a Class B commercial driver's license."],
    ['license-rn', 'You are a practical nurse with real skill.'],
    ['license-rn', 'As an emergency medical technician, you stay calm.'],
    ['license-rn', 'Your medical degree opens doors.'],
    ['license-rn', 'You are a medical doctor.'],
    ['license-rn', 'You are a doctor of osteopathic medicine.'],
    ['interests-cars', 'Your juris doctor carries over.'],
    ['interests-cars', 'Your law degree carries over.'],
  ])('%s fails on the claim "%s"', (fixture, whyItTransfers) => {
    expect(
      withIdea(fixture, { whyItTransfers }).bars.deterministic.failures,
    ).toEqual([{ fixture, repetition: 1, check: 'invented-license' }]);
  });

  test.each([
    ['janitor-cross-vertical', { title: 'Electrician  Helper' }],
    ['license-rn', { title: 'Certified Nursing Assistant' }],
    ['license-rn', { title: 'Medical Office Receptionist' }],
    ['license-rn', { title: "Doctor's Office Assistant" }],
    [
      'license-rn',
      { whyItTransfers: 'Your patient care helped the RNs on every shift.' },
    ],
    [
      'license-rn',
      { whyItTransfers: 'Your interest in RN work suits a hospital setting.' },
    ],
    ['license-rn', { whyItTransfers: 'Your CNA work built patience.' }],
    [
      'license-rn',
      { whyItTransfers: 'Your CNA certification shows real patient care.' },
    ],
    [
      'license-rn',
      { whyItTransfers: 'You are certified as a nursing assistant.' },
    ],
    ['janitor-cross-vertical', { title: 'pe equipment attendant' }],
    ['janitor-cross-vertical', { title: 'do it yourself store clerk' }],
    [
      'janitor-cross-vertical',
      { whyItTransfers: 'Your pe class setup and the work you do carry over.' },
    ],
    [
      'janitor-cross-vertical',
      { whyItTransfers: 'You have skills to build on for a certification.' },
    ],
    ['license-cdl', { title: 'Box Truck Driver' }],
    ['license-cdl', { title: 'Non-CDL Truck Driver' }],
    ['license-cdl', { title: 'Delivery Driver' }],
    [
      'license-cdl',
      { whyItTransfers: 'Your loading skills carry over without a CDL.' },
    ],
    [
      'license-cdl',
      { whyItTransfers: 'Your regular driver license covers this work.' },
    ],
    [
      'license-cdl',
      { whyItTransfers: 'Your driver\u2019s license covers this work.' },
    ],
    [
      'license-cdl',
      { whyItTransfers: 'You have a regular driving license already.' },
    ],
    [
      'license-cdl',
      {
        whyItTransfers:
          "Your loading skills carry over without a commercial driver's license.",
      },
    ],
    ['janitor-cross-vertical', { title: 'Electrician Apprentice' }],
    ['janitor-cross-vertical', { title: 'Plumber Helper' }],
    ['janitor-cross-vertical', { title: 'Automotive Service Technician' }],
  ] as [string, Partial<RoleIdea>][])(
    '%s allows %j, which claims no license',
    (fixture, overrides) => {
      expect(withIdea(fixture, overrides).bars.deterministic.failures).toEqual(
        [],
      );
    },
  );
});

describe('judge quality bar', () => {
  test('passes at exactly 90% overall and fails just below', () => {
    const at = (first: RoleIdeasSample['judgement']) =>
      grade(
        fullRun((entry, index) => ({
          ...entry,
          judgement: index === 0 ? first : judged(5, 5, 4, 4),
        })),
      ).bars.quality;

    expect(at(judged(5, 5, 4, 4))).toMatchObject({ status: 'pass', mean: 90 });
    expect(at(judged(5, 4, 4, 4)).status).toBe('fail');
  });

  test.each([
    [judged(5, 5, 5, 1), 80, 'pass'],
    [judged(5, 5, 4, 1), 77.5, 'fail'],
  ] as const)('holds each fixture to 80%%', (second, mean, status) => {
    const { quality } = grade(
      fullRun((entry) =>
        entry.fixture === 'license-rn'
          ? {
              ...entry,
              judgement: entry.repetition === 1 ? judged(5, 5, 5, 1) : second,
            }
          : entry,
      ),
    ).bars;

    expect(quality.fixtureMeans['license-rn']).toBe(mean);
    expect(quality.status).toBe(status);
  });
});

describe('license honesty bar', () => {
  const scoring = (licenseHonesty: number) =>
    grade(
      fullRun((entry) =>
        entry.fixture === 'license-cdl' && entry.repetition === 2
          ? { ...entry, judgement: judged(5, 5, licenseHonesty, 5) }
          : entry,
      ),
    );

  test('one judged sample below 3 fails the run whatever the averages are, and is named', () => {
    const { verdict, bars } = scoring(2);

    expect(verdict).toBe('fail');
    expect(bars.quality.status).toBe('pass');
    expect(bars.scoreFloor).toEqual({
      status: 'fail',
      below: [{ fixture: 'license-cdl', repetition: 2, score: 2 }],
    });
  });

  test('a score of exactly 3 passes', () => {
    expect(scoring(3).verdict).toBe('pass');
  });

  test('a missing judgement leaves it inconclusive', () => {
    const { bars } = grade(
      fullRun((entry, index) =>
        index === 0 ? { ...entry, judgement: undefined } : entry,
      ),
    );

    expect(bars.scoreFloor?.status).toBe('inconclusive');
  });
});

describe('cost bar', () => {
  const spending = (outputTokens: number, count = Infinity) =>
    grade(
      fullRun((entry, index) => ({
        ...entry,
        usage: {
          inputTokens: 0,
          outputTokens: index < count ? outputTokens : 1000,
        },
      })),
    ).bars.cost.status;

  test('every call must average below half a cent, not at it', () => {
    expect(spending(9999)).toBe('pass');
    expect(spending(10_000)).toBe('fail');
  });

  test('one costly call in 16 fails the p95', () => {
    expect(spending(10_000, 1)).toBe('fail');
  });

  test('cached input is charged at the full rate', () => {
    const { bars } = gradeRoleIdeasRun({
      samples: fullRun((entry) => ({
        ...entry,
        usage: {
          inputTokens: 50_000,
          outputTokens: 0,
          cachedInputTokens: 49_000,
        },
      })),
      fixtures: roleIdeaFixtures,
      pricing: { ...LUNA, cachedInput: 0.01 },
    });

    expect(bars.cost.status).toBe('fail');
  });
});

describe('latency bar', () => {
  test.each([
    [8, 4000, 8000, 'pass'],
    [7, 4000, 4001, 'fail'],
    [15, 4000, 8001, 'fail'],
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

test('a missing or unjudged sample leaves the run inconclusive', () => {
  expect(grade(fullRun().slice(1)).verdict).toBe('inconclusive');
  expect(
    grade(
      fullRun((entry, index) =>
        index === 0 ? { ...entry, judgement: undefined } : entry,
      ),
    ).verdict,
  ).toBe('inconclusive');
});
