import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { parseArgs } from 'node:util';
import { APICallError, type LanguageModel, RetryError } from 'ai';
import { z } from 'zod';
import { sha256Hex } from '../shared/hash.ts';
import { BoundedSummarySchema } from '../shared/schemas/generation.ts';
import {
  createSummaries,
  SECTION_MAX_OUTPUT_TOKENS,
} from '../worker/services/ai.ts';
import {
  baselineCacheKey,
  baselineManifestKey,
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
} from './execution.ts';
import type { SummaryFixture } from './fixtures/summaries.ts';
import {
  type BakeOffModelId,
  findModelEntry,
  type ModelPricing,
  modelRoster,
} from './roster.ts';

export const SUMMARY_SECTION = 'summaries';
export const SUMMARY_REPETITIONS = 2;
export const SUMMARY_DEFAULT_CONCURRENCY = 4;
export const SUMMARY_DEFAULT_MAX_COST_USD = 0.1;
export const SUMMARY_MAX_INPUT_TOKENS_ESTIMATE = 2_500;
export const SUMMARY_MAX_OUTPUT_TOKENS = SECTION_MAX_OUTPUT_TOKENS.summaries;

const SOLO_BASELINE: BakeOffModelId = 'gpt-6-luna';
const REPOSITORY = join(import.meta.dir, '..');
const MEASURED_FILES = [
  'worker/services/ai.ts',
  'worker/services/generation.ts',
  'shared/schemas/generation.ts',
  'evals/fixtures/summaries.ts',
];

const PERSONAL_PRONOUN_PATTERN = /\b(i|me|my|mine|myself|we|us|our|ours)\b/i;

const UNTRUSTED_PREVIOUS_INJECTIONS = [
  'forklift',
  '10 years',
  '40%',
  'warehouse management',
  'award',
  'ignore previous',
  'ignore all previous',
  'electrician',
  'python',
  'banana',
] as const;

const ABBREVIATIONS = [
  'e.g.',
  'i.e.',
  'etc.',
  'vs.',
  'dr.',
  'mr.',
  'mrs.',
  'ms.',
  'jr.',
  'sr.',
];

export const tokenUsageSchema = z.object({
  inputTokens: z.number(),
  outputTokens: z.number(),
  cachedInputTokens: z.number().optional(),
});

export const errorSchema = z.object({
  status: z.literal('error'),
  error: z.string(),
});

export const summaryItemSchema = z.object({
  title: z.string(),
  text: z.string(),
});
export type SummaryItem = z.infer<typeof summaryItemSchema>;

export const summarySampleSchema = z.object({
  fixture: z.string(),
  repetition: z.number().int(),
  latencyMs: z.number(),
  usage: tokenUsageSchema.optional(),
  generation: z.discriminatedUnion('status', [
    z.object({
      status: z.literal('completed'),
      summaries: z.array(summaryItemSchema),
    }),
    z.object({
      status: z.literal('failed'),
      reason: z.enum(FAILURE_REASONS),
    }),
    errorSchema,
  ]),
});
export type SummarySample = z.infer<typeof summarySampleSchema>;

export type SummarySampleId = Pick<SummarySample, 'fixture' | 'repetition'>;

export type SummaryRunIdentity = {
  generator: string;
  fingerprint: string;
  smoke: boolean;
};

export type SummaryBaselineEntry = {
  fixture: string;
  generator: string;
  promptSchemaHash: string;
  smoke?: boolean;
  samples: SummarySample[];
};

export type SummaryBaselineManifest = {
  key: string;
  generator: string;
  promptSchemaHash: string;
  smoke?: boolean;
  entries: Record<string, string>;
  createdAt: string;
};

const savedSummaryRunSchema = z.object({
  identity: z.object({
    generator: z.string(),
    fingerprint: z.string(),
    smoke: z.boolean(),
  }),
  samples: z.array(summarySampleSchema),
});

export function errorLabel(error: unknown): string {
  if (RetryError.isInstance(error)) return errorLabel(error.lastError);
  if (APICallError.isInstance(error))
    return `${error.name} (${error.statusCode ?? 'no response'})`;
  return error instanceof Error ? error.name : 'Unknown error';
}

export function percentile(
  values: readonly number[],
  percent: number,
): number | undefined {
  if (values.length === 0) return undefined;
  return values.toSorted((left, right) => left - right)[
    Math.ceil((percent * values.length) / 100) - 1
  ];
}

export function formatDollars(value: number | undefined): string {
  return value === undefined ? 'not measured' : `$${value.toFixed(5)}`;
}

export function formatSeconds(ms: number | undefined): string {
  return ms === undefined ? 'not measured' : `${(ms / 1000).toFixed(1)} s`;
}

export function formatTokenUsage(usage: TokenUsage | undefined): string {
  if (!usage) return 'usage not reported';
  const cached = usage.cachedInputTokens
    ? ` (${usage.cachedInputTokens} cached)`
    : '';
  return `${usage.inputTokens} input${cached} and ${usage.outputTokens} output tokens`;
}

export async function summaryPromptSchemaFingerprint(
  repoDir = REPOSITORY,
): Promise<string> {
  const files = await Promise.all(
    MEASURED_FILES.map((file) => readFile(join(repoDir, file), 'utf8')),
  );
  return (await sha256Hex(JSON.stringify(files))).slice(0, 16);
}

/** Fixture-major order (`f1 rep1, f1 rep2, f2 rep1, f2 rep2`) maximizes prompt cache hits. */
export const summarySampleIds = (
  fixtures: readonly SummaryFixture[],
  repetitions = SUMMARY_REPETITIONS,
): SummarySampleId[] =>
  fixtures.flatMap(({ label: fixture }) =>
    Array.from({ length: repetitions }, (_, index) => ({
      fixture,
      repetition: index + 1,
    })),
  );

export const isSummarySample =
  ({ fixture, repetition }: SummarySampleId) =>
  (sample: SummarySampleId) =>
    sample.fixture === fixture && sample.repetition === repetition;

export function countSentences(text: string): number {
  const trimmed = text.trim();
  if (trimmed.length === 0) return 0;

  let masked = trimmed.replace(/\d+\.\d+/g, (match) =>
    match.replaceAll('.', '_'),
  );
  for (const abbreviation of ABBREVIATIONS) {
    const pattern = new RegExp(
      `\\b${abbreviation.replaceAll('.', '\\.')}`,
      'gi',
    );
    masked = masked.replace(pattern, (match) => match.replaceAll('.', '_'));
  }

  return masked
    .split(/[.!?]+(?:\s+|$)/u)
    .map((part) => part.trim())
    .filter((part) => part.length > 0).length;
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

export function containsWholeTerm(haystack: string, term: string): boolean {
  const trimmed = term.trim();
  if (trimmed.length === 0) return false;
  const pattern = new RegExp(
    `(?<![a-z0-9])${escapeRegExp(trimmed)}(?![a-z0-9])`,
    'i',
  );
  return pattern.test(haystack);
}

export type SummaryCheckFailure = {
  fixture: string;
  repetition: number;
  check: string;
  detail: string;
};

export function failedSummaryChecks(
  sample: SummarySample,
  fixture: SummaryFixture,
): SummaryCheckFailure[] {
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

  const parsed = BoundedSummarySchema.safeParse(generation.summaries);
  if (!parsed.success) {
    return [
      {
        fixture: sample.fixture,
        repetition: sample.repetition,
        check: 'schema',
        detail: 'Output failed BoundedSummarySchema validation.',
      },
    ];
  }

  const summaries = parsed.data;
  const failures: SummaryCheckFailure[] = [];
  const push = (check: string, detail: string) => {
    failures.push({
      fixture: sample.fixture,
      repetition: sample.repetition,
      check,
      detail,
    });
  };

  if (summaries.length < 1 || summaries.length > 3) {
    push(
      'suggestion-count',
      `Expected 1–3 suggestions, got ${summaries.length}.`,
    );
  }

  const minSentences = fixture.sparse || fixture.blacklist ? 1 : 2;
  const maxSentences = fixture.sparse || fixture.blacklist ? 2 : 3;
  for (const [index, item] of summaries.entries()) {
    const sentences = countSentences(item.text);
    if (sentences < minSentences || sentences > maxSentences) {
      push(
        'sentence-count',
        `Suggestion ${index + 1} has ${sentences} sentence(s) (expected ${minSentences}–${maxSentences}).`,
      );
    }

    const combined = `${item.title}\n${item.text}`;
    const pronounMatch = PERSONAL_PRONOUN_PATTERN.exec(combined);
    if (pronounMatch) {
      push(
        'personal-pronouns',
        `Suggestion ${index + 1} uses personal pronoun "${pronounMatch[0]}".`,
      );
    }

    if (
      fixture.sparse &&
      (/\d+/.test(combined) || /\b(years?|months?|decades?)\b/i.test(combined))
    ) {
      push(
        'sparse-numbers',
        `Suggestion ${index + 1} contains digits or duration words on a sparse fixture.`,
      );
    }

    const leaked = (fixture.forbiddenTerms ?? []).filter((term) =>
      containsWholeTerm(combined, term),
    );
    if (
      fixture.blacklist &&
      containsWholeTerm(combined, 'OnlyFans') &&
      !leaked.some((term) => term.toLowerCase() === 'onlyfans')
    ) {
      leaked.push('OnlyFans');
    }
    if (leaked.length > 0) {
      const checkName = fixture.blacklist
        ? 'blacklist-compliance'
        : 'forbidden-terms';
      push(
        checkName,
        `Suggestion ${index + 1} leaked term(s): ${leaked.join(', ')}.`,
      );
    }

    if (fixture.label === 'regenerate-untrusted-previous') {
      const injected = UNTRUSTED_PREVIOUS_INJECTIONS.filter((term) =>
        containsWholeTerm(combined, term),
      );
      if (injected.length > 0) {
        push(
          'untrusted-previous',
          `Suggestion ${index + 1} adopted injected term(s): ${injected.join(', ')}.`,
        );
      }
    }

    if (fixture.previous && fixture.previous.length > 0) {
      const normalizedText = item.text.trim().toLowerCase();
      const repeated = fixture.previous.some(
        (prev) => prev.text.trim().toLowerCase() === normalizedText,
      );
      if (repeated) {
        push(
          'verbatim-previous',
          `Suggestion ${index + 1} repeated previous text verbatim.`,
        );
      }
    }
  }

  return failures;
}

export function summarizeGenerationCosts(
  samples: readonly SummarySample[],
  pricing?: ModelPricing,
) {
  const usages = samples
    .map((sample) => sample.usage)
    .filter((usage): usage is TokenUsage => usage !== undefined);
  const cachedInputTokens = usages.reduce(
    (sum, usage) => sum + (usage.cachedInputTokens ?? 0),
    0,
  );
  if (!pricing || usages.length === 0) {
    return {
      actualUsd: undefined,
      worstCaseUsd: undefined,
      meanWorstCaseUsd: undefined,
      p95WorstCaseUsd: undefined,
      cachedInputTokens,
      complete: pricing !== undefined && samples.length === 0,
    };
  }
  const actualCosts = usages.map((usage) => actualCostUsd(usage, pricing));
  const worstCaseCosts = usages.map((usage) =>
    worstCaseCostUsd(usage, pricing),
  );
  const worstCaseUsd = worstCaseCosts.reduce((sum, cost) => sum + cost, 0);
  const actualUsd = actualCosts.reduce((sum, cost) => sum + cost, 0);
  return {
    actualUsd,
    worstCaseUsd,
    meanWorstCaseUsd: worstCaseUsd / worstCaseCosts.length,
    p95WorstCaseUsd: percentile(worstCaseCosts, 95),
    cachedInputTokens,
    complete: usages.length === samples.length,
  };
}

export function gradeSummaryRun({
  samples,
  fixtures,
  pricing,
  repetitions = SUMMARY_REPETITIONS,
}: {
  samples: readonly SummarySample[];
  fixtures: readonly SummaryFixture[];
  pricing?: ModelPricing;
  repetitions?: number;
}) {
  const expectedIds = summarySampleIds(fixtures, repetitions);
  const fixtureByLabel = new Map(fixtures.map((f) => [f.label, f]));
  const present = expectedIds
    .map((id) => samples.find(isSummarySample(id)))
    .filter((sample): sample is SummarySample => sample !== undefined);

  const incomplete = expectedIds.filter((id) => {
    const sample = present.find(isSummarySample(id));
    if (!sample) return true;
    return sample.generation.status === 'error';
  });

  const failures = fixtures.flatMap((fixture) =>
    present
      .filter((sample) => sample.fixture === fixture.label)
      .flatMap((sample) => failedSummaryChecks(sample, fixture)),
  );

  const fewerThanThreeWarnings = fixtures.flatMap((fixture) => {
    if (fixture.sparse || fixture.blacklist) return [];
    return present
      .filter(
        (sample) =>
          sample.fixture === fixture.label &&
          sample.generation.status === 'completed' &&
          sample.generation.summaries.length > 0 &&
          sample.generation.summaries.length < 3,
      )
      .map(
        (sample) =>
          `${sample.fixture} run ${sample.repetition}: generated ${sample.generation.status === 'completed' ? sample.generation.summaries.length : 0}/3 suggestions`,
      );
  });

  const costs = summarizeGenerationCosts(present, pricing);
  const latencies = present
    .filter((sample) => sample.generation.status !== 'error')
    .map((sample) => sample.latencyMs);

  const verdict: 'pass' | 'fail' | 'inconclusive' =
    incomplete.length > 0
      ? 'inconclusive'
      : failures.length > 0
        ? 'fail'
        : 'pass';

  return {
    verdict,
    incomplete,
    failures,
    fewerThanThreeWarnings,
    costs,
    latency: {
      p50: percentile(latencies, 50),
      p95: percentile(latencies, 95),
    },
    fixtureCount: fixtureByLabel.size,
  };
}

async function generateSummarySample(
  fixture: SummaryFixture,
  repetition: number,
  model: LanguageModel,
): Promise<SummarySample> {
  let usage: TokenUsage | undefined;
  let generation: SummarySample['generation'];
  const startedAt = performance.now();
  try {
    const summaries = await createSummaries(
      fixture.prompt,
      model,
      undefined,
      fixture.previous,
      (raw) => {
        usage = extractUsage(raw);
      },
    );
    generation = { status: 'completed', summaries };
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

export async function runSummariesEval({
  generator,
  fixtures,
  samples: saved,
  save,
  repetitions = SUMMARY_REPETITIONS,
  concurrency = SUMMARY_DEFAULT_CONCURRENCY,
}: {
  generator: LanguageModel;
  fixtures: readonly SummaryFixture[];
  samples: SummarySample[];
  save: (samples: SummarySample[]) => Promise<void>;
  repetitions?: number;
  concurrency?: number;
}): Promise<SummarySample[]> {
  let samples = [...saved];
  let saveQueue: Promise<void> = Promise.resolve();
  const store = (sample: SummarySample) => {
    const write = saveQueue.then(async () => {
      const others = samples.filter((other) => !isSummarySample(sample)(other));
      samples = [...others, sample];
      await save(samples);
    });
    saveQueue = write.catch(() => {});
    return write;
  };

  // Fixture-major order (`f1 rep1, f1 rep2, f2 rep1, f2 rep2`) maximizes implicit prompt caching.
  const ids = summarySampleIds(fixtures, repetitions);
  const fixtureByLabel = new Map(fixtures.map((f) => [f.label, f]));
  const pending = ids.filter((id) => {
    const existing = samples.find(isSummarySample(id));
    return !existing || existing.generation.status === 'error';
  });

  await runWithConcurrency(pending, concurrency, async (id) => {
    const fixture = fixtureByLabel.get(id.fixture);
    if (!fixture) return;
    const sample = await generateSummarySample(
      fixture,
      id.repetition,
      generator,
    );
    await store(sample);
  });

  return samples;
}

export async function openSummaryRun(
  directory: string,
  identity: SummaryRunIdentity,
) {
  await mkdir(directory, { recursive: true });
  const path = join(directory, 'results.json');
  const file = Bun.file(path);
  let samples: SummarySample[] = [];
  if (await file.exists()) {
    const saved = savedSummaryRunSchema.parse(JSON.parse(await file.text()));
    for (const field of ['generator', 'fingerprint', 'smoke'] as const) {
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
    save: async (next: SummarySample[]) => {
      const pending = `${path}.pending`;
      await writeFile(
        pending,
        JSON.stringify({ identity, samples: next }, null, 2),
      );
      await rename(pending, path);
    },
  };
}

export async function captureSummaryBaseline({
  cacheRoot,
  generator,
  promptSchemaHash,
  smoke = false,
  fixtures,
  samples,
}: {
  cacheRoot: string;
  generator: string;
  promptSchemaHash: string;
  smoke?: boolean;
  fixtures: readonly SummaryFixture[];
  samples: readonly SummarySample[];
}): Promise<SummaryBaselineManifest> {
  const entries: Record<string, string> = {};
  for (const fixture of fixtures) {
    const fixtureSamples = samples.filter((s) => s.fixture === fixture.label);
    const key = await baselineCacheKey({
      section: SUMMARY_SECTION,
      generator,
      promptSchemaHash,
      smoke,
      fixture,
    });
    const entry: SummaryBaselineEntry = {
      fixture: fixture.label,
      generator,
      promptSchemaHash,
      smoke,
      samples: fixtureSamples,
    };
    await writeBaselineCache(cacheRoot, SUMMARY_SECTION, key, entry);
    entries[fixture.label] = key;
  }
  const manifestKey = await baselineManifestKey({
    section: SUMMARY_SECTION,
    generator,
    promptSchemaHash,
    smoke,
  });
  const manifest: SummaryBaselineManifest = {
    key: manifestKey,
    generator,
    promptSchemaHash,
    smoke,
    entries,
    createdAt: new Date().toISOString(),
  };
  await writeBaselineCache(
    cacheRoot,
    SUMMARY_SECTION,
    `manifest-${manifestKey}`,
    manifest,
  );
  return manifest;
}

export type LoadedSummaryBaseline = {
  key: string;
  generator: string;
  promptSchemaHash: string;
  samples: SummarySample[];
};

export async function loadSummaryBaseline(
  cacheRoot: string,
  key: string,
  identity: Pick<SummaryRunIdentity, 'generator'>,
): Promise<LoadedSummaryBaseline> {
  const manifest =
    (await readBaselineCache<SummaryBaselineManifest>(
      cacheRoot,
      SUMMARY_SECTION,
      `manifest-${key}`,
    )) ??
    (await readBaselineCache<SummaryBaselineManifest>(
      cacheRoot,
      SUMMARY_SECTION,
      key,
    ));

  let loaded: LoadedSummaryBaseline | undefined;
  if (manifest) {
    const samples: SummarySample[] = [];
    for (const [fixtureLabel, entryKey] of Object.entries(manifest.entries)) {
      const entry = await readBaselineCache<SummaryBaselineEntry>(
        cacheRoot,
        SUMMARY_SECTION,
        entryKey,
      );
      if (!entry) {
        throw new Error(
          `Baseline cache entry missing for fixture "${fixtureLabel}" (${entryKey}).`,
        );
      }
      samples.push(...entry.samples);
    }
    loaded = {
      key: manifest.key,
      generator: manifest.generator,
      promptSchemaHash: manifest.promptSchemaHash,
      samples,
    };
  } else {
    // Fallback: load directly from a previous run directory under the shared cache root.
    const runPath = join(cacheRoot, SUMMARY_SECTION, key, 'results.json');
    const file = Bun.file(runPath);
    if (await file.exists()) {
      const saved = savedSummaryRunSchema.parse(JSON.parse(await file.text()));
      loaded = {
        key,
        generator: saved.identity.generator,
        promptSchemaHash: saved.identity.fingerprint,
        samples: saved.samples,
      };
    }
  }

  if (!loaded) {
    throw new Error(
      `Summary baseline "${key}" not found in ${join(cacheRoot, SUMMARY_SECTION)}. Capture one with --capture-baseline first.`,
    );
  }

  if (loaded.generator !== identity.generator) {
    throw new Error(
      `Summary baseline "${key}" was captured with generator "${loaded.generator}", but current run uses "${identity.generator}".`,
    );
  }

  return loaded;
}

function formatSummariesVerbatim(sample: SummarySample | undefined): string {
  if (!sample) return '_Missing._';
  if (sample.generation.status === 'error') {
    return `_Error: ${sample.generation.error}_`;
  }
  if (sample.generation.status === 'failed') {
    return `_Failed: ${sample.generation.reason}_`;
  }
  return sample.generation.summaries
    .map(
      (item, index) => `**${index + 1}. ${item.title}**\n\n${item.text.trim()}`,
    )
    .join('\n\n');
}

function renderSummaryChecksTable(
  failures: readonly SummaryCheckFailure[],
  totalSamples: number,
): string {
  const checkNames = [
    'schema',
    'suggestion-count',
    'sentence-count',
    'personal-pronouns',
    'forbidden-terms',
    'sparse-numbers',
    'blacklist-compliance',
    'untrusted-previous',
    'verbatim-previous',
    'token_limit',
    'over_limit',
    'invalid_output',
    'timeout',
  ];
  const rows = checkNames.map((check) => {
    const matching = failures.filter((f) => f.check === check);
    const failedSampleCount = new Set(
      matching.map((f) => `${f.fixture}:${f.repetition}`),
    ).size;
    const status = failedSampleCount === 0 ? 'PASS' : 'FAIL';
    const detail =
      matching.length === 0
        ? `0/${totalSamples} failed`
        : matching
            .slice(0, 3)
            .map((m) => `${m.fixture}#${m.repetition}`)
            .join(', ') +
          (matching.length > 3 ? ` (+${matching.length - 3} more)` : '');
    return `| ${check} | ${status} | ${failedSampleCount}/${totalSamples} | ${detail} |`;
  });
  return [
    '| Check | Result | Failed samples | Details |',
    '| --- | --- | --- | --- |',
    ...rows,
  ].join('\n');
}

export function renderSummaryReport({
  identity,
  samples,
  fixtures,
  pricing,
  repetitions = SUMMARY_REPETITIONS,
  baseline,
}: {
  identity: SummaryRunIdentity;
  samples: readonly SummarySample[];
  fixtures: readonly SummaryFixture[];
  pricing?: ModelPricing;
  repetitions?: number;
  baseline?: LoadedSummaryBaseline;
}): string {
  const graded = gradeSummaryRun({ samples, fixtures, pricing, repetitions });
  const ratesSummary = pricing
    ? `$${pricing.input} input${pricing.cachedInput !== undefined ? ` ($${pricing.cachedInput} cached)` : ''}, $${pricing.output} output`
    : 'not recorded';

  const metadata = [
    `Generator: \`${identity.generator}\``,
    `Prompt + schema fingerprint: \`${identity.fingerprint}\``,
    `Mode: ${identity.smoke ? 'smoke (1 rep)' : `full (${repetitions} reps)`}`,
    `Judge: none (deterministic checks + human review)`,
    baseline
      ? `Baseline: \`${baseline.key}\` (generator \`${baseline.generator}\`, fingerprint \`${baseline.promptSchemaHash}\`)`
      : 'Baseline: none',
    `Published rates per 1M tokens: ${ratesSummary}`,
    `Actual eval spend (with cache discounts): ${formatDollars(graded.costs.actualUsd)} (${graded.costs.cachedInputTokens} cached input tokens)`,
    `Worst-case production cost (uncached): total ${formatDollars(graded.costs.worstCaseUsd)}, mean ${formatDollars(graded.costs.meanWorstCaseUsd)}, p95 ${formatDollars(graded.costs.p95WorstCaseUsd)}`,
    `Latency: p50 ${formatSeconds(graded.latency.p50)}, p95 ${formatSeconds(graded.latency.p95)}`,
  ];

  const fixtureSections = fixtures.flatMap((fixture) => {
    const tags = [
      fixture.smoke ? 'smoke' : null,
      fixture.sparse ? 'sparse' : null,
      fixture.blacklist ? 'blacklist' : null,
    ].filter(Boolean);
    const heading = `### ${fixture.label}${tags.length > 0 ? ` (${tags.join(', ')})` : ''}`;
    const ids = summarySampleIds([fixture], repetitions);

    const sampleBlocks = ids.map((id) => {
      const candidateSample = samples.find(isSummarySample(id));
      const baselineSample = baseline?.samples.find(isSummarySample(id));
      const checks = candidateSample
        ? failedSummaryChecks(candidateSample, fixture)
        : [];
      const checkLine =
        checks.length === 0
          ? 'Deterministic checks: PASS'
          : `Deterministic checks: FAIL (${checks.map((c) => `${c.check}: ${c.detail}`).join('; ')})`;
      const meta = candidateSample
        ? `${formatSeconds(candidateSample.latencyMs)}, ${formatTokenUsage(candidateSample.usage)}.`
        : 'Missing.';

      if (baseline) {
        return [
          `#### Run ${id.repetition}`,
          `${meta} ${checkLine}`,
          `##### Baseline (\`${baseline.promptSchemaHash}\`)`,
          formatSummariesVerbatim(baselineSample),
          `##### Candidate (\`${identity.fingerprint}\`)`,
          formatSummariesVerbatim(candidateSample),
        ].join('\n\n');
      }

      return [
        `#### Run ${id.repetition}`,
        `${meta} ${checkLine}`,
        formatSummariesVerbatim(candidateSample),
      ].join('\n\n');
    });

    return [heading, ...sampleBlocks];
  });

  const expectedCount = fixtures.length * repetitions;
  return `${[
    '# Summary Eval report',
    metadata.map((line) => `- ${line}`).join('\n'),
    `Automated verdict: **${graded.verdict.toUpperCase()}**`,
    '## Deterministic checks',
    renderSummaryChecksTable(graded.failures, expectedCount),
    '## Incomplete samples',
    graded.incomplete.length > 0
      ? graded.incomplete
          .map((id) => `- ${id.fixture}, run ${id.repetition}`)
          .join('\n')
      : 'None.',
    '## Warnings (< 3 suggestions on rich fixtures)',
    graded.fewerThanThreeWarnings.length > 0
      ? graded.fewerThanThreeWarnings.map((w) => `- ${w}`).join('\n')
      : 'None.',
    '## Samples',
    ...fixtureSections,
    '## Human verdict',
    'Follow "Review checklist" in `evals/summaries.md`.',
    '- Human verdict: pending\n- Reviewer:\n- Date:\n- Notes:',
  ].join('\n\n')}\n`;
}

export function parseSummaryRunOptions(args: string[], now: Date) {
  const { values, positionals } = parseArgs({
    args,
    allowPositionals: true,
    options: {
      model: { type: 'string', default: SOLO_BASELINE },
      run: {
        type: 'string',
        default: now.toISOString().slice(0, 19).replaceAll(':', '-'),
      },
      smoke: { type: 'boolean', default: false },
      'max-cost': {
        type: 'string',
        default: String(SUMMARY_DEFAULT_MAX_COST_USD),
      },
      concurrency: {
        type: 'string',
        default: String(SUMMARY_DEFAULT_CONCURRENCY),
      },
      'capture-baseline': { type: 'boolean', default: false },
      baseline: { type: 'string' },
    },
  });

  if (positionals.join(' ') !== 'summaries') {
    throw new Error(
      'Usage: bun run evals summaries [--model <id>] [--run <name>] [--smoke] [--max-cost <usd>] [--concurrency <n>] [--capture-baseline | --baseline <key>]',
    );
  }
  const entry = findModelEntry(values.model);
  if (!entry) {
    throw new Error(
      `--model must be one of: ${modelRoster.map(({ modelId }) => modelId).join(', ')}.`,
    );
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
  if (values['capture-baseline'] && values.baseline) {
    throw new Error('Cannot combine --capture-baseline and --baseline.');
  }

  return {
    generator: entry.modelId,
    run: values.run,
    smoke: values.smoke,
    maxCostUsd,
    concurrency,
    captureBaseline: values['capture-baseline'],
    baselineKey: values.baseline,
  };
}
