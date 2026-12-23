import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { parseArgs } from 'node:util';
import { type LanguageModel, Output } from 'ai';
import { z } from 'zod';
import { sha256Hex } from '../shared/hash.ts';
import { BoundedSkillsSchema } from '../shared/schemas/generation.ts';
import {
  generateSkills,
  SECTION_MAX_OUTPUT_TOKENS,
} from '../worker/services/ai.ts';
import { generateStructured } from '../worker/services/generation.ts';
import {
  baselineCacheKey,
  baselineManifestKey,
  canonicalJson,
  readBaselineCache,
  writeBaselineCache,
} from './cache.ts';
import {
  actualCostUsd,
  extractUsage,
  type TokenUsage,
  worstCaseCostUsd,
} from './cost.ts';
import {
  classifyGenerationFailure,
  FAILURE_REASONS,
  runWithConcurrency,
  withRateLimitBackoff,
} from './execution.ts';
import type { SkillFixture } from './fixtures/skills.ts';
import {
  assertGeminiJudgeModel,
  type BakeOffModelId,
  findModelEntry,
  type ModelPricing,
  modelRoster,
  resolveModelId,
} from './roster.ts';
import {
  errorLabel,
  errorSchema,
  formatDollars,
  formatSeconds,
  formatTokenUsage,
  percentile,
  tokenUsageSchema,
} from './summaries-eval.ts';

export const SKILLS_SECTION = 'skills';
export const SKILLS_REPETITIONS = 2;
export const SKILLS_DEFAULT_CONCURRENCY = 4;
export const SKILLS_DEFAULT_JUDGE_CONCURRENCY = 1;
export const SKILLS_DEFAULT_MAX_COST_USD = 0.1;
export const SKILLS_MAX_INPUT_TOKENS_ESTIMATE = 1_500;
export const SKILLS_MAX_OUTPUT_TOKENS = SECTION_MAX_OUTPUT_TOKENS.skills;
export const SKILLS_JUDGE_MAX_INPUT_TOKENS_ESTIMATE = 2_000;
export const SKILLS_JUDGE_MAX_OUTPUT_TOKENS = 3_000;
export const SKILLS_JUDGE_MAX_RETRIES = 2;
export const SKILLS_JUDGE_DEADLINE_MS = 180_000;
export const SKILLS_MAX_REPLACEMENTS_THRESHOLD = 15;
export const SKILLS_FULL_DISPLAYED_CHOICES = 300;
export const SKILLS_MAX_REPLACEMENT_RATE =
  SKILLS_MAX_REPLACEMENTS_THRESHOLD / SKILLS_FULL_DISPLAYED_CHOICES;

const SOLO_BASELINE: BakeOffModelId = 'gpt-6-luna';
const REPOSITORY = join(import.meta.dir, '..');
const MEASURED_FILES = [
  'worker/services/ai.ts',
  'worker/services/skill-suggestions.ts',
  'worker/services/generation.ts',
  'shared/schemas/generation.ts',
  'shared/skill-suggestions.ts',
  'evals/fixtures/skills.ts',
];

export const SKILLS_JUDGE_DIMENSIONS = [
  { key: 'softSkillsOnly', name: 'Soft skills only' },
  { key: 'relevance', name: 'Relevance' },
  { key: 'clarity', name: 'Clarity' },
  { key: 'distinctConcepts', name: 'Distinct concepts' },
  { key: 'grounding', name: 'Grounding' },
] as const;

const PERCENT_PER_POINT = 4;

const dimensionSchema = z
  .object({
    score: z.number().int().min(1).max(5),
    deductions: z
      .array(z.string().min(1))
      .describe(
        'One entry per deduction: identify offending labels and explain it. Empty only for a score of 5.',
      ),
  })
  .refine(({ score, deductions }) => score === 5 || deductions.length > 0, {
    message: 'A score below 5 needs a deduction.',
  });

export const skillsJudgementSchema = z.object({
  softSkillsOnly: dimensionSchema,
  relevance: dimensionSchema,
  clarity: dimensionSchema,
  distinctConcepts: dimensionSchema,
  grounding: dimensionSchema,
  unsupportedTechnicalQualifications: z
    .array(z.string().min(1))
    .describe(
      'List each flagged unsupported technical qualification; empty if none.',
    ),
});
export type SkillsJudgement = z.infer<typeof skillsJudgementSchema>;

export const SKILLS_JUDGEMENT_SCHEMA_ID =
  'skills-judgement-v1:softSkillsOnly,relevance,clarity,distinctConcepts,grounding,unsupportedTechnicalQualifications';

export const skillsOutputSchema = z.object({
  expertRecommended: z.array(z.string()),
  other: z.array(z.string()),
});
export type SkillsOutput = z.infer<typeof skillsOutputSchema>;

export const skillsJudgementRecordSchema = z.discriminatedUnion('status', [
  z.object({
    status: z.literal('completed'),
    scores: skillsJudgementSchema,
    deduplicatedFrom: z.literal('raw').optional(),
  }),
  errorSchema,
]);
export type SkillsJudgementRecord = z.infer<typeof skillsJudgementRecordSchema>;

export const skillsSampleSchema = z.object({
  fixture: z.string(),
  repetition: z.number().int(),
  latencyMs: z.number(),
  usage: tokenUsageSchema.optional(),
  rawJudgeUsage: tokenUsageSchema.optional(),
  displayedJudgeUsage: tokenUsageSchema.optional(),
  generation: z.discriminatedUnion('status', [
    z.object({
      status: z.literal('completed'),
      raw: skillsOutputSchema,
      suggestions: skillsOutputSchema,
      replacements: z.number().int().min(0),
    }),
    z.object({
      status: z.literal('failed'),
      reason: z.enum(FAILURE_REASONS),
    }),
    errorSchema,
  ]),
  rawJudgement: skillsJudgementRecordSchema.optional(),
  displayedJudgement: skillsJudgementRecordSchema.optional(),
});
export type SkillsSample = z.infer<typeof skillsSampleSchema>;

export type SkillsSampleId = Pick<SkillsSample, 'fixture' | 'repetition'>;

export type SkillsJudgeSettings = {
  model: string;
  maxOutputTokens: number;
  maxRetries: number;
};

export type SkillsRunIdentity = {
  generator: string;
  judge: string;
  fingerprint: string;
  smoke: boolean;
};

export type SkillsBaselineEntry = {
  fixture: string;
  generator: string;
  judge: string;
  promptSchemaHash: string;
  smoke?: boolean;
  samples: SkillsSample[];
};

export type SkillsBaselineManifest = {
  key: string;
  generator: string;
  judge: string;
  promptSchemaHash: string;
  smoke?: boolean;
  entries: Record<string, string>;
  createdAt: string;
};

const savedSkillsRunSchema = z.object({
  identity: z.object({
    generator: z.string(),
    judge: z.string(),
    fingerprint: z.string(),
    smoke: z.boolean(),
  }),
  samples: z.array(skillsSampleSchema),
});

export async function readSkillsJudgeInstructions(): Promise<string> {
  const guide = await readFile(join(import.meta.dir, 'skills.md'), 'utf8');
  const [, section] = guide.split('\n## Judge instructions\n');
  const instructions = section?.split('\n## ')[0]?.trim();
  if (!instructions) {
    throw new Error('evals/skills.md has no "Judge instructions" section.');
  }
  return instructions;
}

export async function skillsPromptSchemaFingerprint(
  instructions: string,
  repoDir = REPOSITORY,
): Promise<string> {
  const files = await Promise.all(
    MEASURED_FILES.map((file) => readFile(join(repoDir, file), 'utf8')),
  );
  return (await sha256Hex(JSON.stringify([...files, instructions]))).slice(
    0,
    16,
  );
}

/** Fixture-major order (`f1 rep1, f1 rep2, f2 rep1, f2 rep2`) maximizes prompt cache hits. */
export const skillsSampleIds = (
  fixtures: readonly SkillFixture[],
  repetitions = SKILLS_REPETITIONS,
): SkillsSampleId[] =>
  fixtures.flatMap(({ label: fixture }) =>
    Array.from({ length: repetitions }, (_, index) => ({
      fixture,
      repetition: index + 1,
    })),
  );

export const isSkillsSample =
  ({ fixture, repetition }: SkillsSampleId) =>
  (sample: SkillsSampleId) =>
    sample.fixture === fixture && sample.repetition === repetition;

export function assertSkillsJudgePolicy({
  generator,
  judge,
  allowPaidJudge = false,
}: {
  generator: string;
  judge: string;
  allowPaidJudge?: boolean;
}): { resolvedGenerator: string; resolvedJudge: string; freeTier: boolean } {
  const resolvedGenerator = resolveModelId(generator);
  const resolvedJudge = resolveModelId(judge);
  if (resolvedGenerator === resolvedJudge) {
    throw new Error(
      `The judge (${judge} -> ${resolvedJudge}) must differ from the generator (${generator} -> ${resolvedGenerator}).`,
    );
  }
  assertGeminiJudgeModel(resolvedJudge);
  const judgeEntry = findModelEntry(resolvedJudge);
  const freeTier = judgeEntry?.freeTierEligible === true;
  if (!freeTier && !allowPaidJudge) {
    throw new Error(
      `Judge model "${resolvedJudge}" is not marked free-tier eligible. Pass --allow-paid-judge to opt in.`,
    );
  }
  return { resolvedGenerator, resolvedJudge, freeTier };
}

/**
 * Canonical serialized judge input used for exact byte-for-byte deduplication.
 * Includes exact label order, history, rubric, schema, and judge settings.
 * Never includes prompt version, git SHA, or baseline/candidate labels.
 */
export function serializeSkillsJudgeInput({
  history,
  labels,
  rubric,
  schema = SKILLS_JUDGEMENT_SCHEMA_ID,
  judgeSettings,
}: {
  history: string;
  labels: SkillsOutput;
  rubric: string;
  schema?: string;
  judgeSettings: SkillsJudgeSettings;
}): string {
  return canonicalJson({
    history,
    labels: {
      expertRecommended: labels.expertRecommended,
      other: labels.other,
    },
    rubric,
    schema,
    judgeSettings,
  });
}

function blindJudgePrompt(history: string, labels: SkillsOutput): string {
  return JSON.stringify({
    history,
    expertRecommended: labels.expertRecommended,
    other: labels.other,
  });
}

export function skillsQualityPercent(
  judgement: SkillsJudgementRecord | undefined,
  generationStatus: SkillsSample['generation']['status'],
): number | undefined {
  if (generationStatus === 'failed') return 0;
  if (judgement?.status !== 'completed') return undefined;
  return (
    PERCENT_PER_POINT *
    SKILLS_JUDGE_DIMENSIONS.reduce(
      (sum, { key }) => sum + judgement.scores[key].score,
      0,
    )
  );
}

function wordCount(label: string): number {
  const trimmed = label.trim();
  if (trimmed.length === 0) return 0;
  return trimmed.split(/\s+/u).length;
}

export type SkillsCheckFailure = {
  fixture: string;
  repetition: number;
  check: string;
  detail: string;
};

export function failedSkillsDisplayedChecks(
  sample: SkillsSample,
): SkillsCheckFailure[] {
  const { generation } = sample;
  if (generation.status === 'error') return [];
  if (generation.status === 'failed') {
    return [
      {
        fixture: sample.fixture,
        repetition: sample.repetition,
        check: generation.reason,
        detail: `Generation failed with reason "${generation.reason}".`,
      },
    ];
  }

  const parsed = BoundedSkillsSchema.safeParse(generation.suggestions);
  if (!parsed.success) {
    return [
      {
        fixture: sample.fixture,
        repetition: sample.repetition,
        check: 'schema',
        detail: 'Displayed suggestions failed BoundedSkillsSchema validation.',
      },
    ];
  }

  const { expertRecommended, other } = parsed.data;
  const failures: SkillsCheckFailure[] = [];
  const push = (check: string, detail: string) => {
    failures.push({
      fixture: sample.fixture,
      repetition: sample.repetition,
      check,
      detail,
    });
  };

  if (expertRecommended.length !== 5) {
    push(
      'expert-count',
      `Expected 5 expertRecommended labels, got ${expertRecommended.length}.`,
    );
  }
  if (other.length !== 5) {
    push('other-count', `Expected 5 other labels, got ${other.length}.`);
  }

  const allLabels = [...expertRecommended, ...other];
  const badWordCounts = allLabels.filter((label) => {
    const count = wordCount(label);
    return count < 1 || count > 4;
  });
  if (badWordCounts.length > 0) {
    push(
      'word-count',
      `Label(s) outside 1–4 words: ${badWordCounts.map((l) => JSON.stringify(l)).join(', ')}.`,
    );
  }

  const normalized = allLabels.map((label) => label.trim().toLowerCase());
  const uniqueCount = new Set(normalized).size;
  if (uniqueCount !== 10) {
    push(
      'unique-labels',
      `Expected 10 unique labels after trim + case-fold, got ${uniqueCount}.`,
    );
  }

  return failures;
}

function mean(values: readonly number[]): number | undefined {
  return values.length === 0
    ? undefined
    : values.reduce((sum, v) => sum + v, 0) / values.length;
}

function sum(values: readonly number[]): number {
  return values.reduce((total, v) => total + v, 0);
}

export function gradeSkillsRun({
  samples,
  fixtures,
  pricing,
  repetitions = SKILLS_REPETITIONS,
  skipJudge = false,
  judgePricing,
  judgeFreeTier = false,
  baseline,
}: {
  samples: readonly SkillsSample[];
  fixtures: readonly SkillFixture[];
  pricing?: ModelPricing;
  repetitions?: number;
  skipJudge?: boolean;
  judgePricing?: ModelPricing;
  judgeFreeTier?: boolean;
  baseline?: LoadedSkillsBaseline;
}) {
  const expectedIds = skillsSampleIds(fixtures, repetitions);
  const present = expectedIds
    .map((id) => samples.find(isSkillsSample(id)))
    .filter((sample): sample is SkillsSample => sample !== undefined);

  const displayedFailures = present.flatMap((sample) =>
    failedSkillsDisplayedChecks(sample),
  );

  const incomplete = expectedIds.filter((id) => {
    const sample = present.find(isSkillsSample(id));
    if (!sample) return true;
    if (sample.generation.status === 'failed') return false;
    if (sample.generation.status !== 'completed') return true;
    if (skipJudge) return false;
    if (failedSkillsDisplayedChecks(sample).length > 0) return false;
    return (
      sample.rawJudgement?.status !== 'completed' ||
      sample.displayedJudgement?.status !== 'completed'
    );
  });

  const completedSamples = present.filter(
    (s) => s.generation.status === 'completed',
  );
  const totalReplacements = sum(
    completedSamples.map((s) =>
      s.generation.status === 'completed' ? s.generation.replacements : 0,
    ),
  );
  const totalDisplayedChoices = completedSamples.length * 10;
  const replacementRate =
    totalDisplayedChoices > 0
      ? totalReplacements / totalDisplayedChoices
      : undefined;
  const replacementThresholdPass =
    totalReplacements <= SKILLS_MAX_REPLACEMENTS_THRESHOLD &&
    (replacementRate === undefined ||
      replacementRate <= SKILLS_MAX_REPLACEMENT_RATE);

  const rawScores = present
    .map((s) => skillsQualityPercent(s.rawJudgement, s.generation.status))
    .filter((v): v is number => v !== undefined);
  const displayedScores = present
    .map((s) => skillsQualityPercent(s.displayedJudgement, s.generation.status))
    .filter((v): v is number => v !== undefined);

  const rawMean = mean(rawScores);
  const displayedMean = mean(displayedScores);

  const fixtureRawMeans = Object.fromEntries(
    fixtures.map(({ label }) => {
      const scores = present
        .filter((s) => s.fixture === label)
        .map((s) => skillsQualityPercent(s.rawJudgement, s.generation.status))
        .filter((v): v is number => v !== undefined);
      return [label, mean(scores)];
    }),
  );

  const baselineRawScores = baseline
    ? expectedIds
        .map((id) => baseline.samples.find(isSkillsSample(id)))
        .filter((s): s is SkillsSample => s !== undefined)
        .map((s) => skillsQualityPercent(s.rawJudgement, s.generation.status))
        .filter((v): v is number => v !== undefined)
    : [];
  const baselineRawMean = mean(baselineRawScores);

  const unsupportedTechnicalFlags = present.flatMap((sample) => {
    if (sample.displayedJudgement?.status !== 'completed') return [];
    const items =
      sample.displayedJudgement.scores.unsupportedTechnicalQualifications;
    return items.map((item) => ({
      fixture: sample.fixture,
      repetition: sample.repetition,
      item,
    }));
  });

  const deduplicatedJudgeCalls = present.filter(
    (s) =>
      s.displayedJudgement?.status === 'completed' &&
      s.displayedJudgement.deduplicatedFrom === 'raw',
  ).length;

  const genUsages = present
    .map((s) => s.usage)
    .filter((u): u is TokenUsage => u !== undefined);
  const cachedInputTokens = sum(genUsages.map((u) => u.cachedInputTokens ?? 0));
  const generationActualUsd =
    pricing && genUsages.length === present.length
      ? sum(genUsages.map((u) => actualCostUsd(u, pricing)))
      : undefined;
  const worstCaseCosts =
    pricing && genUsages.length > 0
      ? genUsages.map((u) => worstCaseCostUsd(u, pricing))
      : [];
  const generationWorstCaseUsd =
    worstCaseCosts.length > 0 ? sum(worstCaseCosts) : undefined;
  const meanWorstCaseUsd = mean(worstCaseCosts);
  const p95WorstCaseUsd = percentile(worstCaseCosts, 95);

  const actualJudgeUsages = present.flatMap((s) => {
    const usages: TokenUsage[] = [];
    if (s.rawJudgeUsage) usages.push(s.rawJudgeUsage);
    if (
      s.displayedJudgeUsage &&
      !(
        s.displayedJudgement?.status === 'completed' &&
        s.displayedJudgement.deduplicatedFrom === 'raw'
      )
    ) {
      usages.push(s.displayedJudgeUsage);
    }
    return usages;
  });

  const judgeActualUsd = skipJudge
    ? 0
    : judgeFreeTier
      ? 0
      : judgePricing
        ? sum(
            actualJudgeUsages.map((u) =>
              actualCostUsd(u, judgePricing, { freeTier: judgeFreeTier }),
            ),
          )
        : actualJudgeUsages.length === 0
          ? 0
          : undefined;

  const latencies = present
    .filter((s) => s.generation.status !== 'error')
    .map((s) => s.latencyMs);

  const rawBarPass =
    rawMean !== undefined &&
    rawMean >= 90 &&
    Object.values(fixtureRawMeans).every((score) => (score ?? 0) >= 80) &&
    (baselineRawMean === undefined || rawMean >= baselineRawMean);

  const checksPass =
    displayedFailures.length === 0 &&
    replacementThresholdPass &&
    unsupportedTechnicalFlags.length === 0;

  const verdict: 'pass' | 'fail' | 'inconclusive' =
    incomplete.length > 0
      ? 'inconclusive'
      : skipJudge
        ? checksPass
          ? 'pass'
          : 'fail'
        : rawBarPass && checksPass
          ? 'pass'
          : 'fail';

  return {
    verdict,
    incomplete,
    displayedFailures,
    replacements: {
      total: totalReplacements,
      totalDisplayedChoices,
      rate: replacementRate,
      pass: replacementThresholdPass,
    },
    quality: {
      rawMean,
      rawBarPass,
      displayedMean,
      baselineRawMean,
      fixtureRawMeans,
      unsupportedTechnicalFlags,
      deduplicatedJudgeCalls,
    },
    costs: {
      generationActualUsd,
      judgeActualUsd,
      totalActualUsd:
        generationActualUsd !== undefined && judgeActualUsd !== undefined
          ? generationActualUsd + judgeActualUsd
          : undefined,
      generationWorstCaseUsd,
      meanWorstCaseUsd,
      p95WorstCaseUsd,
      cachedInputTokens,
      judgeFreeTier,
    },
    latency: {
      p50: percentile(latencies, 50),
      p95: percentile(latencies, 95),
    },
  };
}

async function generateSkillsSample(
  fixture: SkillFixture,
  repetition: number,
  model: LanguageModel,
): Promise<SkillsSample> {
  let usage: TokenUsage | undefined;
  let generation: SkillsSample['generation'];
  const startedAt = performance.now();
  try {
    const result = await generateSkills(
      fixture.prompt,
      model,
      undefined,
      (raw) => {
        usage = extractUsage(raw);
      },
    );
    generation = {
      status: 'completed',
      raw: result.raw,
      suggestions: result.suggestions,
      replacements: result.replacements,
    };
  } catch (error) {
    const reason = classifyGenerationFailure(error);
    generation = reason
      ? { status: 'failed', reason }
      : { status: 'error', error: errorLabel(error) };
  }
  return {
    fixture: fixture.label,
    repetition,
    latencyMs: Math.round(performance.now() - startedAt),
    ...(usage ? { usage } : {}),
    generation,
  };
}

async function judgeSkillsLabels(
  history: string,
  labels: SkillsOutput,
  judge: LanguageModel,
  instructions: string,
  rateLimitBackoff?: {
    maxAttempts?: number;
    baseDelayMs?: number;
    sleep?: (ms: number) => Promise<void>;
  },
): Promise<{
  judgement: SkillsJudgementRecord;
  usage?: TokenUsage;
}> {
  let usage: TokenUsage | undefined;
  try {
    const scores = await withRateLimitBackoff(
      () =>
        generateStructured({
          model: judge,
          instructions,
          prompt: blindJudgePrompt(history, labels),
          output: Output.object({ schema: skillsJudgementSchema }),
          observeUsage: (raw) => {
            usage = extractUsage(raw);
          },
          maxOutputTokens: SKILLS_JUDGE_MAX_OUTPUT_TOKENS,
          deadlineMs: SKILLS_JUDGE_DEADLINE_MS,
          maxRetries: SKILLS_JUDGE_MAX_RETRIES,
        }),
      rateLimitBackoff,
    );
    return { judgement: { status: 'completed', scores }, usage };
  } catch (error) {
    return {
      judgement: { status: 'error', error: errorLabel(error) },
      usage,
    };
  }
}

/**
 * Phase-split runner:
 * - Phase 1 runs ALL generations with bounded concurrency (default 4) in
 *   fixture-major order, persisting after each call.
 * - Phase 2 (skipped when `skipJudge` / `--smoke`) judges ONLY completed
 *   samples that passed displayed deterministic checks, with default judge
 *   concurrency 1 and 429 backoff. Within a sample, `displayed` reuses `raw`'s
 *   completed judgement when their canonical serialized judge inputs match
 *   byte-for-byte.
 */
export async function runSkillsEval({
  generator,
  judge,
  judgeModelId,
  instructions,
  fixtures,
  samples: saved,
  save,
  repetitions = SKILLS_REPETITIONS,
  skipJudge = false,
  concurrency = SKILLS_DEFAULT_CONCURRENCY,
  judgeConcurrency = SKILLS_DEFAULT_JUDGE_CONCURRENCY,
  rateLimitBackoff,
}: {
  generator: LanguageModel;
  judge?: LanguageModel;
  judgeModelId: string;
  instructions: string;
  fixtures: readonly SkillFixture[];
  samples: SkillsSample[];
  save: (samples: SkillsSample[]) => Promise<void>;
  repetitions?: number;
  skipJudge?: boolean;
  concurrency?: number;
  judgeConcurrency?: number;
  rateLimitBackoff?: {
    maxAttempts?: number;
    baseDelayMs?: number;
    sleep?: (ms: number) => Promise<void>;
  };
}): Promise<SkillsSample[]> {
  let samples = [...saved];
  let saveQueue: Promise<void> = Promise.resolve();
  const store = (sample: SkillsSample) => {
    const write = saveQueue.then(async () => {
      const others = samples.filter((other) => !isSkillsSample(sample)(other));
      samples = [...others, sample];
      await save(samples);
    });
    saveQueue = write.catch(() => {});
    return write;
  };

  const ids = skillsSampleIds(fixtures, repetitions);
  const fixtureByLabel = new Map(fixtures.map((f) => [f.label, f]));

  // Phase 1: run ALL generations in fixture-major order.
  const pendingGenerations = ids.filter((id) => {
    const existing = samples.find(isSkillsSample(id));
    return !existing || existing.generation.status === 'error';
  });

  await runWithConcurrency(pendingGenerations, concurrency, async (id) => {
    const fixture = fixtureByLabel.get(id.fixture);
    if (!fixture) return;
    const generated = await generateSkillsSample(
      fixture,
      id.repetition,
      generator,
    );
    await store(generated);
  });

  // Phase 2: judge only completed samples that passed displayed deterministic checks.
  if (!skipJudge && judge) {
    const judgeSettings: SkillsJudgeSettings = {
      model: resolveModelId(judgeModelId),
      maxOutputTokens: SKILLS_JUDGE_MAX_OUTPUT_TOKENS,
      maxRetries: SKILLS_JUDGE_MAX_RETRIES,
    };

    const pendingJudgements = ids.flatMap((id) => {
      const fixture = fixtureByLabel.get(id.fixture);
      const sample = samples.find(isSkillsSample(id));
      if (!fixture || !sample) return [];
      if (sample.generation.status !== 'completed') return [];
      if (failedSkillsDisplayedChecks(sample).length > 0) return [];
      if (
        sample.rawJudgement?.status === 'completed' &&
        sample.displayedJudgement?.status === 'completed'
      ) {
        return [];
      }
      return [{ id, fixture }];
    });

    await runWithConcurrency(
      pendingJudgements,
      judgeConcurrency,
      async ({ id, fixture }) => {
        let current = samples.find(isSkillsSample(id));
        if (!current || current.generation.status !== 'completed') return;

        const { raw, suggestions } = current.generation;

        // 1. Judge raw first if not yet completed.
        if (current.rawJudgement?.status !== 'completed') {
          const { judgement, usage } = await judgeSkillsLabels(
            fixture.prompt,
            raw,
            judge,
            instructions,
            rateLimitBackoff,
          );
          current = {
            ...current,
            rawJudgement: judgement,
            ...(usage ? { rawJudgeUsage: usage } : {}),
          };
          await store(current);
        }

        // 2. Judge displayed, deduplicating only on exact canonical serialized input match.
        if (current.displayedJudgement?.status !== 'completed') {
          const rawKey = serializeSkillsJudgeInput({
            history: fixture.prompt,
            labels: raw,
            rubric: instructions,
            judgeSettings,
          });
          const displayedKey = serializeSkillsJudgeInput({
            history: fixture.prompt,
            labels: suggestions,
            rubric: instructions,
            judgeSettings,
          });

          if (
            current.rawJudgement?.status === 'completed' &&
            displayedKey === rawKey
          ) {
            current = {
              ...current,
              displayedJudgement: {
                status: 'completed',
                scores: current.rawJudgement.scores,
                deduplicatedFrom: 'raw',
              },
            };
            await store(current);
          } else {
            const { judgement, usage } = await judgeSkillsLabels(
              fixture.prompt,
              suggestions,
              judge,
              instructions,
              rateLimitBackoff,
            );
            current = {
              ...current,
              displayedJudgement: judgement,
              ...(usage ? { displayedJudgeUsage: usage } : {}),
            };
            await store(current);
          }
        }
      },
    );
  }

  return samples;
}

export async function openSkillsRun(
  directory: string,
  identity: SkillsRunIdentity,
) {
  await mkdir(directory, { recursive: true });
  const path = join(directory, 'results.json');
  const file = Bun.file(path);
  let samples: SkillsSample[] = [];
  if (await file.exists()) {
    const saved = savedSkillsRunSchema.parse(JSON.parse(await file.text()));
    for (const field of [
      'generator',
      'judge',
      'fingerprint',
      'smoke',
    ] as const) {
      if (saved.identity[field] !== identity[field]) {
        throw new Error(
          `This run was started with another ${field} (${saved.identity[field]}, now ${identity[field]}). Start a new run.`,
        );
      }
    }
    samples = saved.samples;
  }
  return {
    samples,
    save: async (next: SkillsSample[]) => {
      const pending = `${path}.pending`;
      await writeFile(
        pending,
        JSON.stringify({ identity, samples: next }, null, 2),
      );
      await rename(pending, path);
    },
  };
}

export async function captureSkillsBaseline({
  cacheRoot,
  generator,
  judge,
  promptSchemaHash,
  smoke = false,
  fixtures,
  samples,
}: {
  cacheRoot: string;
  generator: string;
  judge: string;
  promptSchemaHash: string;
  smoke?: boolean;
  fixtures: readonly SkillFixture[];
  samples: readonly SkillsSample[];
}): Promise<SkillsBaselineManifest> {
  const resolvedJudge = resolveModelId(judge);
  const entries: Record<string, string> = {};
  for (const fixture of fixtures) {
    const fixtureSamples = samples.filter((s) => s.fixture === fixture.label);
    const key = await baselineCacheKey({
      section: SKILLS_SECTION,
      generator,
      judge: resolvedJudge,
      promptSchemaHash,
      smoke,
      fixture,
    });
    const entry: SkillsBaselineEntry = {
      fixture: fixture.label,
      generator,
      judge: resolvedJudge,
      promptSchemaHash,
      smoke,
      samples: fixtureSamples,
    };
    await writeBaselineCache(cacheRoot, SKILLS_SECTION, key, entry);
    entries[fixture.label] = key;
  }
  const manifestKey = await baselineManifestKey({
    section: SKILLS_SECTION,
    generator,
    judge: resolvedJudge,
    promptSchemaHash,
    smoke,
  });
  const manifest: SkillsBaselineManifest = {
    key: manifestKey,
    generator,
    judge: resolvedJudge,
    promptSchemaHash,
    smoke,
    entries,
    createdAt: new Date().toISOString(),
  };
  await writeBaselineCache(
    cacheRoot,
    SKILLS_SECTION,
    `manifest-${manifestKey}`,
    manifest,
  );
  return manifest;
}

export type LoadedSkillsBaseline = {
  key: string;
  generator: string;
  judge: string;
  promptSchemaHash: string;
  samples: SkillsSample[];
};

export async function loadSkillsBaseline(
  cacheRoot: string,
  key: string,
  identity: Pick<SkillsRunIdentity, 'generator' | 'judge'>,
): Promise<LoadedSkillsBaseline> {
  const manifest =
    (await readBaselineCache<SkillsBaselineManifest>(
      cacheRoot,
      SKILLS_SECTION,
      `manifest-${key}`,
    )) ??
    (await readBaselineCache<SkillsBaselineManifest>(
      cacheRoot,
      SKILLS_SECTION,
      key,
    ));

  let loaded: LoadedSkillsBaseline | undefined;
  if (manifest) {
    const samples: SkillsSample[] = [];
    for (const [fixtureLabel, entryKey] of Object.entries(manifest.entries)) {
      const entry = await readBaselineCache<SkillsBaselineEntry>(
        cacheRoot,
        SKILLS_SECTION,
        entryKey,
      );
      if (!entry) {
        throw new Error(
          `Skills baseline cache entry missing for fixture "${fixtureLabel}" (${entryKey}).`,
        );
      }
      samples.push(...entry.samples);
    }
    loaded = {
      key: manifest.key,
      generator: manifest.generator,
      judge: manifest.judge,
      promptSchemaHash: manifest.promptSchemaHash,
      samples,
    };
  } else {
    const runPath = join(cacheRoot, SKILLS_SECTION, key, 'results.json');
    const file = Bun.file(runPath);
    if (await file.exists()) {
      const saved = savedSkillsRunSchema.parse(JSON.parse(await file.text()));
      loaded = {
        key,
        generator: saved.identity.generator,
        judge: saved.identity.judge,
        promptSchemaHash: saved.identity.fingerprint,
        samples: saved.samples,
      };
    }
  }

  if (!loaded) {
    throw new Error(
      `Skills baseline "${key}" not found in ${join(cacheRoot, SKILLS_SECTION)}. Capture one with --capture-baseline first.`,
    );
  }

  if (loaded.generator !== identity.generator) {
    throw new Error(
      `Skills baseline "${key}" was captured with generator "${loaded.generator}", but current run uses "${identity.generator}".`,
    );
  }
  if (loaded.judge !== identity.judge) {
    throw new Error(
      `Skills baseline "${key}" was captured with judge "${loaded.judge}", but current run uses "${identity.judge}".`,
    );
  }

  return loaded;
}

const percent = (value: number | undefined) =>
  value === undefined ? 'not measured' : `${value.toFixed(1)}%`;

const jsonBlock = (value: unknown) =>
  ['```json', JSON.stringify(value, null, 2), '```'].join('\n');

export function renderSkillsReport({
  identity,
  samples,
  fixtures,
  pricing,
  repetitions = SKILLS_REPETITIONS,
  skipJudge = false,
  judgePricing,
  judgeFreeTier = false,
  baseline,
}: {
  identity: SkillsRunIdentity;
  samples: readonly SkillsSample[];
  fixtures: readonly SkillFixture[];
  pricing?: ModelPricing;
  repetitions?: number;
  skipJudge?: boolean;
  judgePricing?: ModelPricing;
  judgeFreeTier?: boolean;
  baseline?: LoadedSkillsBaseline;
}): string {
  const graded = gradeSkillsRun({
    samples,
    fixtures,
    pricing,
    repetitions,
    skipJudge,
    judgePricing,
    judgeFreeTier,
    baseline,
  });

  const ratesSummary = pricing
    ? `$${pricing.input} input${pricing.cachedInput !== undefined ? ` ($${pricing.cachedInput} cached)` : ''}, $${pricing.output} output`
    : 'not recorded';
  const judgeSpendLabel = skipJudge
    ? '$0.00000 (skipped)'
    : judgeFreeTier
      ? '$0.00000 (free tier)'
      : formatDollars(graded.costs.judgeActualUsd);

  const replacementRateText =
    graded.replacements.rate !== undefined
      ? `${(graded.replacements.rate * 100).toFixed(2)}%`
      : 'not measured';

  const metadata = [
    `Generator: \`${identity.generator}\``,
    `Judge: \`${identity.judge}\``,
    `Prompt + schema + rubric fingerprint: \`${identity.fingerprint}\``,
    `Mode: ${identity.smoke ? 'smoke (1 rep, judge skipped)' : `full (${repetitions} reps)`}`,
    baseline
      ? `Baseline: \`${baseline.key}\` (generator \`${baseline.generator}\`, judge \`${baseline.judge}\`, fingerprint \`${baseline.promptSchemaHash}\`)`
      : 'Baseline: none',
    `Published rates per 1M tokens: ${ratesSummary}`,
    `Actual eval spend: ${formatDollars(graded.costs.totalActualUsd)} (generation ${formatDollars(graded.costs.generationActualUsd)}, judge ${judgeSpendLabel}, ${graded.costs.cachedInputTokens} cached input tokens)`,
    `Worst-case production cost (uncached): total ${formatDollars(graded.costs.generationWorstCaseUsd)}, mean ${formatDollars(graded.costs.meanWorstCaseUsd)}, p95 ${formatDollars(graded.costs.p95WorstCaseUsd)}`,
    `Latency: p50 ${formatSeconds(graded.latency.p50)}, p95 ${formatSeconds(graded.latency.p95)}`,
    `Deduplicated displayed judge calls (exact serialized match): ${graded.quality.deduplicatedJudgeCalls}`,
  ];

  const fixtureSections = fixtures.flatMap((fixture) => {
    const ids = skillsSampleIds([fixture], repetitions);
    const heading = `### ${fixture.label}${fixture.smoke ? ' (smoke)' : ''}`;
    const blocks = ids.map((id) => {
      const sample = samples.find(isSkillsSample(id));
      if (!sample) return `#### Run ${id.repetition}\n\nMissing.`;
      const checks = failedSkillsDisplayedChecks(sample);
      const rawPct = skillsQualityPercent(
        sample.rawJudgement,
        sample.generation.status,
      );
      const dispPct = skillsQualityPercent(
        sample.displayedJudgement,
        sample.generation.status,
      );
      const dedupNote =
        sample.displayedJudgement?.status === 'completed' &&
        sample.displayedJudgement.deduplicatedFrom === 'raw'
          ? ' (deduplicated from raw)'
          : '';
      return [
        `#### Run ${id.repetition}`,
        `Raw judge ${percent(rawPct)}, Displayed judge ${percent(dispPct)}${dedupNote}, ${formatSeconds(sample.latencyMs)}, ${formatTokenUsage(sample.usage)}. Displayed checks: ${checks.length === 0 ? 'PASS' : `FAIL (${checks.map((c) => c.check).join(', ')})`}.`,
        sample.generation.status === 'completed'
          ? `Replacements: ${sample.generation.replacements}\n\nRaw:\n\n${jsonBlock(sample.generation.raw)}\n\nDisplayed:\n\n${jsonBlock(sample.generation.suggestions)}`
          : jsonBlock(sample.generation),
        ...(skipJudge
          ? []
          : [
              'Raw judgement:',
              jsonBlock(sample.rawJudgement ?? null),
              'Displayed judgement:',
              jsonBlock(sample.displayedJudgement ?? null),
            ]),
      ].join('\n\n');
    });
    return [heading, ...blocks];
  });

  const summaryTable = [
    '| Metric | Measured | Threshold | Result |',
    '| --- | --- | --- | --- |',
    `| Raw quality mean | ${percent(graded.quality.rawMean)} | >= 90%, >= 80% per fixture${graded.quality.baselineRawMean !== undefined ? ` and >= baseline (${percent(graded.quality.baselineRawMean)})` : ''} | ${skipJudge ? 'SKIPPED' : graded.quality.rawBarPass ? 'PASS' : 'FAIL'} |`,
    `| Displayed quality mean | ${percent(graded.quality.displayedMean)} | Informational | - |`,
    `| Displayed deterministic checks | ${graded.displayedFailures.length} failure(s) | 0 failures | ${graded.displayedFailures.length === 0 ? 'PASS' : 'FAIL'} |`,
    `| Curated replacements | ${graded.replacements.total}/${graded.replacements.totalDisplayedChoices} (${replacementRateText}) | <= ${SKILLS_MAX_REPLACEMENTS_THRESHOLD}/${SKILLS_FULL_DISPLAYED_CHOICES} (5.00%) | ${graded.replacements.pass ? 'PASS' : 'FAIL'} |`,
    `| Flagged unsupported technical quals | ${graded.quality.unsupportedTechnicalFlags.length} | 0 | ${graded.quality.unsupportedTechnicalFlags.length === 0 ? 'PASS' : 'FAIL'} |`,
  ].join('\n');

  const fixtureMeansTable = [
    '| Fixture | Raw mean |',
    '| --- | --- |',
    ...fixtures.map(
      ({ label }) =>
        `| ${label} | ${percent(graded.quality.fixtureRawMeans[label])} |`,
    ),
  ].join('\n');

  return `${[
    '# Skills Eval report',
    metadata.map((line) => `- ${line}`).join('\n'),
    `Automated verdict: **${graded.verdict.toUpperCase()}**`,
    summaryTable,
    '## Incomplete samples',
    graded.incomplete.length > 0
      ? graded.incomplete
          .map((id) => `- ${id.fixture}, run ${id.repetition}`)
          .join('\n')
      : 'None.',
    '## Displayed check failures',
    graded.displayedFailures.length > 0
      ? graded.displayedFailures
          .map(
            (f) =>
              `- ${f.fixture}, run ${f.repetition}: ${f.check} (${f.detail})`,
          )
          .join('\n')
      : 'None.',
    '## Raw judge means by fixture',
    fixtureMeansTable,
    '## Samples',
    ...fixtureSections,
    '## Human verdict',
    'Follow "Acceptance" in `evals/skills.md`.',
    '- Human verdict: pending\n- Reviewer:\n- Date:\n- Notes:',
  ].join('\n\n')}\n`;
}

export function parseSkillsRunOptions(args: string[], now: Date) {
  const { values, positionals } = parseArgs({
    args,
    allowPositionals: true,
    options: {
      judge: { type: 'string' },
      model: { type: 'string', default: SOLO_BASELINE },
      run: {
        type: 'string',
        default: now.toISOString().slice(0, 19).replaceAll(':', '-'),
      },
      smoke: { type: 'boolean', default: false },
      'max-cost': {
        type: 'string',
        default: String(SKILLS_DEFAULT_MAX_COST_USD),
      },
      concurrency: {
        type: 'string',
        default: String(SKILLS_DEFAULT_CONCURRENCY),
      },
      'judge-concurrency': {
        type: 'string',
        default: String(SKILLS_DEFAULT_JUDGE_CONCURRENCY),
      },
      'allow-paid-judge': { type: 'boolean', default: false },
      'capture-baseline': { type: 'boolean', default: false },
      baseline: { type: 'string' },
    },
  });

  if (positionals.join(' ') !== 'skills') {
    throw new Error(
      'Usage: bun run evals skills --judge <id> [--model <id>] [--run <name>] [--smoke] [--max-cost <usd>] [--concurrency <n>] [--judge-concurrency <n>] [--allow-paid-judge] [--capture-baseline | --baseline <key>]',
    );
  }
  if (!values.smoke && !values.judge) {
    throw new Error('Name the judge model with --judge.');
  }
  const entry = findModelEntry(values.model);
  if (!entry) {
    throw new Error(
      `--model must be one of: ${modelRoster.map(({ modelId }) => modelId).join(', ')}.`,
    );
  }
  const resolvedJudge = values.judge ? resolveModelId(values.judge) : 'skipped';
  if (values.judge && resolvedJudge === entry.modelId) {
    throw new Error('The judge must differ from the generator.');
  }
  if (!/^[\w-]+$/.test(values.run)) {
    throw new Error('--run may hold only letters, digits, "-" and "_".');
  }
  const maxCostUsd = Number(values['max-cost']);
  if (!Number.isFinite(maxCostUsd) || maxCostUsd < 0) {
    throw new Error('--max-cost must be a non-negative number.');
  }
  const concurrency = Number(values.concurrency);
  if (!Number.isInteger(concurrency) || concurrency < 1) {
    throw new Error('--concurrency must be a positive integer.');
  }
  const judgeConcurrency = Number(values['judge-concurrency']);
  if (!Number.isInteger(judgeConcurrency) || judgeConcurrency < 1) {
    throw new Error('--judge-concurrency must be a positive integer.');
  }
  if (values['capture-baseline'] && values.baseline) {
    throw new Error('Cannot combine --capture-baseline and --baseline.');
  }

  return {
    generator: entry.modelId,
    judge: resolvedJudge,
    rawJudge: values.judge,
    run: values.run,
    smoke: values.smoke,
    maxCostUsd,
    concurrency,
    judgeConcurrency,
    allowPaidJudge: values['allow-paid-judge'],
    captureBaseline: values['capture-baseline'],
    baselineKey: values.baseline,
  };
}
