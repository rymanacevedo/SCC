import { afterEach, describe, expect, test } from 'bun:test';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { APICallError } from 'ai';
import { MockLanguageModelV4 } from 'ai/test';
import { createMockJsonModel } from '../test/mock-model.ts';
import { skillFixtures } from './fixtures/skills.ts';
import {
  assertSkillsJudgePolicy,
  captureSkillsBaseline,
  failedSkillsDisplayedChecks,
  gradeSkillsRun,
  loadSkillsBaseline,
  openSkillsRun,
  parseSkillsRunOptions,
  renderSkillsReport,
  runSkillsEval,
  serializeSkillsJudgeInput,
  SKILLS_JUDGE_MAX_OUTPUT_TOKENS,
  SKILLS_JUDGE_MAX_RETRIES,
  type SkillsOutput,
  type SkillsSample,
} from './skills-eval.ts';

const tempDirs: string[] = [];
afterEach(async () => {
  await Promise.all(
    tempDirs.splice(0).map((dir) => rm(dir, { recursive: true })),
  );
});

async function tempDir() {
  const dir = await mkdtemp(join(tmpdir(), 'scc-skills-eval-'));
  tempDirs.push(dir);
  return dir;
}

const cleanSkills: SkillsOutput = {
  expertRecommended: [
    'Reliability',
    'Time management',
    'Attention to detail',
    'Communication',
    'Teamwork',
  ],
  other: [
    'Organization',
    'Adaptability',
    'Problem solving',
    'Patience',
    'Active listening',
  ],
};

const topDim = { score: 5, deductions: [] };
const topJudgement = {
  softSkillsOnly: topDim,
  relevance: topDim,
  clarity: topDim,
  distinctConcepts: topDim,
  grounding: topDim,
  unsupportedTechnicalQualifications: [],
};

describe('skillFixtures smoke tags', () => {
  test('tags the 4 representative smoke fixtures', () => {
    const smokeLabels = skillFixtures
      .filter((f) => f.smoke)
      .map((f) => f.label)
      .toSorted();
    expect(smokeLabels).toEqual([
      'janitor',
      'mixed-shifts',
      'retail',
      'vague-title',
    ]);
  });
});

describe('assertSkillsJudgePolicy', () => {
  test('rejects alias self-judging, non-Gemini judges, and requires opt-in for non-free-tier judges', () => {
    expect(() =>
      assertSkillsJudgePolicy({
        generator: 'gemini-3.5-flash-lite',
        judge: 'gemini-2.5-flash',
      }),
    ).toThrow(/must differ/);

    expect(() =>
      assertSkillsJudgePolicy({
        generator: 'gemini-3.5-flash-lite',
        judge: 'gpt-6-luna',
        allowPaidJudge: true,
      }),
    ).toThrow(/Gemini/i);

    expect(() =>
      assertSkillsJudgePolicy({
        generator: 'gpt-6-luna',
        judge: 'gemini-2.5-flash-lite',
      }),
    ).toThrow(/--allow-paid-judge/);

    expect(
      assertSkillsJudgePolicy({
        generator: 'gpt-6-luna',
        judge: 'gemini-2.5-flash-lite',
        allowPaidJudge: true,
      }),
    ).toMatchObject({
      resolvedJudge: 'gemini-2.5-flash-lite',
      freeTier: false,
    });

    expect(
      assertSkillsJudgePolicy({
        generator: 'gpt-6-luna',
        judge: 'gemini-3.5-flash-lite',
      }),
    ).toMatchObject({ resolvedJudge: 'gemini-3.5-flash-lite', freeTier: true });
  });
});

describe('failedSkillsDisplayedChecks', () => {
  test('validates group counts, word count, and case-insensitive uniqueness', () => {
    const valid: SkillsSample = {
      fixture: 'janitor',
      repetition: 1,
      latencyMs: 500,
      generation: {
        status: 'completed',
        raw: cleanSkills,
        suggestions: cleanSkills,
        replacements: 0,
      },
    };
    expect(failedSkillsDisplayedChecks(valid)).toEqual([]);

    const invalid: SkillsSample = {
      fixture: 'janitor',
      repetition: 1,
      latencyMs: 500,
      generation: {
        status: 'completed',
        raw: cleanSkills,
        suggestions: {
          expertRecommended: [
            'Reliability',
            ' reliability ',
            'Very long word count skill label',
            'Teamwork',
          ],
          other: [
            'Organization',
            'Adaptability',
            'Patience',
            'Listening',
            'Focus',
            'Extra',
          ],
        },
        replacements: 2,
      },
    };
    const checks = failedSkillsDisplayedChecks(invalid).map((f) => f.check);
    expect(checks).toContain('expert-count');
    expect(checks).toContain('other-count');
    expect(checks).toContain('word-count');
    expect(checks).toContain('unique-labels');
  });
});

describe('serializeSkillsJudgeInput', () => {
  test('respects exact array order, casing, history, rubric, schema, and judge settings', () => {
    const base = {
      history: '<job><jobTitle>Janitor</jobTitle></job>',
      labels: cleanSkills,
      rubric: 'Score 1-5.',
      judgeSettings: {
        model: 'gemini-3.5-flash-lite',
        maxOutputTokens: SKILLS_JUDGE_MAX_OUTPUT_TOKENS,
        maxRetries: SKILLS_JUDGE_MAX_RETRIES,
      },
    };
    const a = serializeSkillsJudgeInput(base);
    const b = serializeSkillsJudgeInput({
      ...base,
      labels: {
        expertRecommended: [...cleanSkills.expertRecommended],
        other: [...cleanSkills.other],
      },
    });
    expect(a).toBe(b);

    const reordered = serializeSkillsJudgeInput({
      ...base,
      labels: {
        ...cleanSkills,
        expertRecommended: [
          cleanSkills.expertRecommended[1]!,
          cleanSkills.expertRecommended[0]!,
          ...cleanSkills.expertRecommended.slice(2),
        ],
      },
    });
    expect(a).not.toBe(reordered);

    const differentSettings = serializeSkillsJudgeInput({
      ...base,
      judgeSettings: { ...base.judgeSettings, model: 'gemini-3.8-flash' },
    });
    expect(a).not.toBe(differentSettings);
  });
});

describe('runSkillsEval', () => {
  test('runs phase-split, deduplicates identical raw/displayed inputs, and skips judge when inputs match', async () => {
    const events: string[] = [];
    const fixtures = skillFixtures.slice(0, 2);

    const generator = new MockLanguageModelV4({
      doGenerate: async ({ prompt }) => {
        const text = JSON.stringify(prompt);
        const isFirst = text.includes('<employer></employer>');
        events.push(`gen:${isFirst ? 'janitor' : 'campus-janitor'}`);
        // First fixture returns already-normalized labels so raw === displayed byte-for-byte.
        // Second fixture returns unnormalized casing so raw !== displayed and MUST call judge twice.
        const payload: SkillsOutput = isFirst
          ? cleanSkills
          : {
              ...cleanSkills,
              expertRecommended: [
                'reliability',
                ...cleanSkills.expertRecommended.slice(1),
              ],
            };
        return {
          content: [{ type: 'text', text: JSON.stringify(payload) }],
          finishReason: { unified: 'stop', raw: 'stop' },
          usage: {
            inputTokens: {
              total: 200,
              noCache: 100,
              cacheRead: 100,
              cacheWrite: 0,
            },
            outputTokens: { total: 100, text: 100, reasoning: 0 },
          },
          warnings: [],
        };
      },
    });

    let judgeCalls = 0;
    const judge = new MockLanguageModelV4({
      doGenerate: async ({ maxOutputTokens, prompt }) => {
        judgeCalls += 1;
        events.push(`judge:${judgeCalls}`);
        expect(maxOutputTokens).toBe(SKILLS_JUDGE_MAX_OUTPUT_TOKENS);
        // Blind judge input must not leak version/baseline/candidate markers.
        const rawPrompt = JSON.stringify(prompt);
        expect(rawPrompt).not.toContain('baseline');
        expect(rawPrompt).not.toContain('candidate');
        expect(rawPrompt).not.toContain('fingerprint');
        if (judgeCalls === 1) {
          throw new APICallError({
            message: 'Rate limited',
            url: 'https://api.example.com',
            requestBodyValues: {},
            statusCode: 429,
            isRetryable: false,
          });
        }
        return {
          content: [{ type: 'text', text: JSON.stringify(topJudgement) }],
          finishReason: { unified: 'stop', raw: 'stop' },
          usage: {
            inputTokens: {
              total: 300,
              noCache: 300,
              cacheRead: 0,
              cacheWrite: 0,
            },
            outputTokens: { total: 150, text: 150, reasoning: 0 },
          },
          warnings: [],
        };
      },
    });

    const samples = await runSkillsEval({
      generator,
      judge,
      judgeModelId: 'gemini-3.5-flash-lite',
      instructions: 'Score soft skills.',
      fixtures,
      samples: [],
      save: async () => {},
      repetitions: 1,
      concurrency: 2,
      judgeConcurrency: 1,
      rateLimitBackoff: { sleep: async () => {} },
    });

    // All generations finished before any judge call started.
    expect(events.slice(0, 2).every((e) => e.startsWith('gen:'))).toBe(true);
    expect(events.slice(2).every((e) => e.startsWith('judge:'))).toBe(true);

    // Sample 1: raw judged (1 retry for 429 + 1 success = 2 calls), displayed deduplicated (0 calls).
    // Sample 2: raw judged (1 call) + displayed judged (1 call) = 2 calls. Total = 4 calls.
    expect(judgeCalls).toBe(4);

    const janitor = samples.find((s) => s.fixture === 'janitor')!;
    expect(janitor.rawJudgement?.status).toBe('completed');
    expect(janitor.displayedJudgement).toMatchObject({
      status: 'completed',
      deduplicatedFrom: 'raw',
    });

    const campus = samples.find((s) => s.fixture === 'campus-janitor')!;
    expect(campus.rawJudgement?.status).toBe('completed');
    expect(campus.displayedJudgement?.status).toBe('completed');
    if (campus.displayedJudgement?.status === 'completed') {
      expect(campus.displayedJudgement.deduplicatedFrom).toBeUndefined();
    }
  });

  test('skips judge in smoke mode', async () => {
    const judge = createMockJsonModel(topJudgement);
    const samples = await runSkillsEval({
      generator: createMockJsonModel(cleanSkills),
      judge,
      judgeModelId: 'gemini-3.5-flash-lite',
      instructions: 'Score soft skills.',
      fixtures: skillFixtures.filter((f) => f.smoke),
      samples: [],
      save: async () => {},
      repetitions: 1,
      skipJudge: true,
    });
    expect(samples).toHaveLength(4);
    expect(judge.doGenerateCalls).toHaveLength(0);
  });
});

describe('baseline cache, grading, and report', () => {
  test('captures baseline, grades thresholds, and reports dual costs with free-tier judge', async () => {
    const dir = await tempDir();
    const identity = {
      generator: 'gpt-6-luna',
      judge: 'gemini-3.5-flash-lite',
      fingerprint: 'skills-fp-1',
      smoke: false,
    };
    const runDir = join(dir, 'skills-run-1');
    const { save } = await openSkillsRun(runDir, identity);

    const samples: SkillsSample[] = [
      {
        fixture: 'janitor',
        repetition: 1,
        latencyMs: 600,
        usage: { inputTokens: 1000, outputTokens: 200, cachedInputTokens: 500 },
        rawJudgeUsage: { inputTokens: 500, outputTokens: 200 },
        generation: {
          status: 'completed',
          raw: cleanSkills,
          suggestions: cleanSkills,
          replacements: 0,
        },
        rawJudgement: { status: 'completed', scores: topJudgement },
        displayedJudgement: {
          status: 'completed',
          scores: topJudgement,
          deduplicatedFrom: 'raw',
        },
      },
    ];
    await save(samples);

    const manifest = await captureSkillsBaseline({
      cacheRoot: dir,
      generator: identity.generator,
      judge: identity.judge,
      promptSchemaHash: identity.fingerprint,
      fixtures: [skillFixtures[0]!],
      samples,
    });
    const baseline = await loadSkillsBaseline(dir, manifest.key, {
      generator: identity.generator,
      judge: identity.judge,
    });

    await expect(
      loadSkillsBaseline(dir, manifest.key, {
        generator: 'gemini-2.5-flash-lite',
        judge: identity.judge,
      }),
    ).rejects.toThrow(/generator/);
    await expect(
      loadSkillsBaseline(dir, manifest.key, {
        generator: identity.generator,
        judge: 'gemini-3.8-flash',
      }),
    ).rejects.toThrow(/judge/);

    const smokeManifest = await captureSkillsBaseline({
      cacheRoot: dir,
      generator: identity.generator,
      judge: identity.judge,
      promptSchemaHash: identity.fingerprint,
      smoke: true,
      fixtures: [skillFixtures[0]!],
      samples: [],
    });
    const otherJudgeManifest = await captureSkillsBaseline({
      cacheRoot: dir,
      generator: identity.generator,
      judge: 'gemini-3.8-flash',
      promptSchemaHash: identity.fingerprint,
      fixtures: [skillFixtures[0]!],
      samples: [],
    });
    const otherGenManifest = await captureSkillsBaseline({
      cacheRoot: dir,
      generator: 'gemini-2.5-flash-lite',
      judge: identity.judge,
      promptSchemaHash: identity.fingerprint,
      fixtures: [skillFixtures[0]!],
      samples: [],
    });
    expect(
      new Set([
        manifest.key,
        smokeManifest.key,
        otherJudgeManifest.key,
        otherGenManifest.key,
      ]).size,
    ).toBe(4);
    expect(
      (
        await loadSkillsBaseline(dir, manifest.key, {
          generator: identity.generator,
          judge: identity.judge,
        })
      ).samples,
    ).toHaveLength(1);
    expect(
      (
        await loadSkillsBaseline(dir, smokeManifest.key, {
          generator: identity.generator,
          judge: identity.judge,
        })
      ).samples,
    ).toHaveLength(0);

    const graded = gradeSkillsRun({
      samples,
      fixtures: [skillFixtures[0]!],
      pricing: { input: 0.1, output: 0.5, cachedInput: 0.01 },
      repetitions: 1,
      judgeFreeTier: true,
      baseline,
    });
    expect(graded.verdict).toBe('pass');
    expect(graded.quality.deduplicatedJudgeCalls).toBe(1);
    expect(graded.costs.judgeActualUsd).toBe(0);
    expect(graded.costs.generationActualUsd).toBeLessThan(
      graded.costs.generationWorstCaseUsd!,
    );

    const report = renderSkillsReport({
      identity,
      samples,
      fixtures: [skillFixtures[0]!],
      pricing: { input: 0.1, output: 0.5, cachedInput: 0.01 },
      repetitions: 1,
      judgeFreeTier: true,
      baseline,
    });
    expect(report).toContain('# Skills Eval report');
    expect(report).toContain('$0.00000 (free tier)');
    expect(report).toContain('deduplicated from raw');
    expect(report).toContain('Human verdict: pending');
  });

  test('fails replacement threshold when replacements exceed 15', () => {
    const sample: SkillsSample = {
      fixture: 'janitor',
      repetition: 1,
      latencyMs: 500,
      generation: {
        status: 'completed',
        raw: cleanSkills,
        suggestions: cleanSkills,
        replacements: 16,
      },
      rawJudgement: { status: 'completed', scores: topJudgement },
      displayedJudgement: { status: 'completed', scores: topJudgement },
    };
    const graded = gradeSkillsRun({
      samples: [sample],
      fixtures: [skillFixtures[0]!],
      repetitions: 1,
    });
    expect(graded.replacements.pass).toBe(false);
    expect(graded.verdict).toBe('fail');
  });

  test('marks Raw quality mean row FAIL when overall mean >= 90% but a fixture mean < 80%', () => {
    const dim = (score: number) => ({
      score,
      deductions: score === 5 ? [] : ['Minor issue.'],
    });
    const makeJudgement = (score: number) => ({
      softSkillsOnly: dim(score),
      relevance: dim(score),
      clarity: dim(score),
      distinctConcepts: dim(score),
      grounding: dim(score),
      unsupportedTechnicalQualifications: [],
    });
    const fixtures = skillFixtures.slice(0, 4);
    const samples: SkillsSample[] = fixtures.map((fixture, index) => ({
      fixture: fixture.label,
      repetition: 1,
      latencyMs: 500,
      generation: {
        status: 'completed',
        raw: cleanSkills,
        suggestions: cleanSkills,
        replacements: 0,
      },
      // 3 fixtures at 100% + 1 fixture at 60% -> overall mean = 90%, min fixture = 60% < 80%.
      rawJudgement: {
        status: 'completed',
        scores: makeJudgement(index === 3 ? 3 : 5),
      },
      displayedJudgement: {
        status: 'completed',
        scores: makeJudgement(index === 3 ? 3 : 5),
      },
    }));

    const graded = gradeSkillsRun({
      samples,
      fixtures,
      repetitions: 1,
    });
    expect(graded.quality.rawMean).toBe(90);
    expect(graded.quality.rawBarPass).toBe(false);
    expect(graded.verdict).toBe('fail');

    const report = renderSkillsReport({
      identity: {
        generator: 'gpt-6-luna',
        judge: 'gemini-3.5-flash-lite',
        fingerprint: 'fp',
        smoke: false,
      },
      samples,
      fixtures,
      repetitions: 1,
    });
    expect(report).toMatch(/\| Raw quality mean \| 90\.0% \|.*\| FAIL \|/);
  });

  test('returns undefined generationActualUsd when usage is missing on any sample', () => {
    const fixtures = skillFixtures.slice(0, 2);
    const samples: SkillsSample[] = [
      {
        fixture: fixtures[0]!.label,
        repetition: 1,
        latencyMs: 500,
        usage: { inputTokens: 1000, outputTokens: 200 },
        generation: {
          status: 'completed',
          raw: cleanSkills,
          suggestions: cleanSkills,
          replacements: 0,
        },
        rawJudgement: { status: 'completed', scores: topJudgement },
        displayedJudgement: { status: 'completed', scores: topJudgement },
      },
      {
        fixture: fixtures[1]!.label,
        repetition: 1,
        latencyMs: 500,
        generation: {
          status: 'completed',
          raw: cleanSkills,
          suggestions: cleanSkills,
          replacements: 0,
        },
        rawJudgement: { status: 'completed', scores: topJudgement },
        displayedJudgement: { status: 'completed', scores: topJudgement },
      },
    ];
    const graded = gradeSkillsRun({
      samples,
      fixtures,
      pricing: { input: 0.1, output: 0.5, cachedInput: 0.01 },
      repetitions: 1,
    });
    expect(graded.costs.generationActualUsd).toBeUndefined();
    expect(graded.costs.totalActualUsd).toBeUndefined();
  });

  test('openSkillsRun parses saved samples both without and with reasoningTokens', async () => {
    const dir = await tempDir();
    const identity = {
      generator: 'gpt-6-luna',
      judge: 'gemini-3.5-flash-lite',
      fingerprint: 'skills-fp-compat',
      smoke: false,
    };
    const runDir = join(dir, 'compat');
    const saved = await openSkillsRun(runDir, identity);
    const samples: SkillsSample[] = [
      {
        fixture: 'janitor',
        repetition: 1,
        latencyMs: 500,
        usage: { inputTokens: 1000, outputTokens: 200 },
        rawJudgeUsage: { inputTokens: 500, outputTokens: 100 },
        generation: {
          status: 'completed',
          raw: cleanSkills,
          suggestions: cleanSkills,
          replacements: 0,
        },
      },
      {
        fixture: 'janitor',
        repetition: 2,
        latencyMs: 600,
        usage: { inputTokens: 1000, outputTokens: 1558, reasoningTokens: 1014 },
        rawJudgeUsage: {
          inputTokens: 500,
          outputTokens: 45,
          reasoningTokens: 0,
        },
        generation: {
          status: 'completed',
          raw: cleanSkills,
          suggestions: cleanSkills,
          replacements: 0,
        },
      },
    ];
    await saved.save(samples);

    const reopened = await openSkillsRun(runDir, identity);
    expect(reopened.samples[0]?.usage).toEqual({
      inputTokens: 1000,
      outputTokens: 200,
    });
    expect(reopened.samples[1]?.usage).toEqual({
      inputTokens: 1000,
      outputTokens: 1558,
      reasoningTokens: 1014,
    });
    expect(reopened.samples[1]?.rawJudgeUsage).toEqual({
      inputTokens: 500,
      outputTokens: 45,
      reasoningTokens: 0,
    });
  });
});

describe('parseSkillsRunOptions', () => {
  test('requires --judge unless --smoke and rejects self-judging', () => {
    expect(() =>
      parseSkillsRunOptions(['skills'], new Date('2026-12-23T00:00:00Z')),
    ).toThrow(/--judge/);

    expect(
      parseSkillsRunOptions(
        ['skills', '--smoke'],
        new Date('2026-12-23T00:00:00Z'),
      ),
    ).toMatchObject({ smoke: true, judge: 'skipped' });

    expect(() =>
      parseSkillsRunOptions(
        [
          'skills',
          '--model',
          'gemini-3.5-flash-lite',
          '--judge',
          'gemini-2.5-flash',
        ],
        new Date('2026-12-23T00:00:00Z'),
      ),
    ).toThrow(/must differ/);
  });
});
