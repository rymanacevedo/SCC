import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { parseArgs } from 'node:util';
import { APICallError, type LanguageModel, Output, RetryError } from 'ai';
import { z } from 'zod';
import { sha256Hex } from '../shared/hash.ts';
import { generateStructured } from '../worker/services/generation.ts';
import {
  analyzeMatches,
  promptCandidates,
} from '../worker/services/job-match.ts';
import { extractUsage } from './cost.ts';
import {
  classifyGenerationFailure,
  runWithConcurrency,
  withRateLimitBackoff,
} from './execution.ts';
import type { JobMatchFixture } from './fixtures/job-match.ts';
import {
  failedChecks,
  isSample,
  judgementSchema,
  REPETITIONS,
  type Sample,
  sampleIds,
  sampleSchema,
} from './job-match.ts';
import {
  assertGeminiJudgeModel,
  type BakeOffModelId,
  findModelEntry,
  modelRoster,
  resolveModelId,
} from './roster.ts';

const SOLO_BASELINE: BakeOffModelId = 'gpt-6-luna';
const JUDGE_DEADLINE_MS = 180_000;
export const JUDGE_MAX_RETRIES = 2;
export const JUDGE_MAX_OUTPUT_TOKENS = 4_000;
export const DEFAULT_MAX_COST_USD = 0.25;
export const DEFAULT_JUDGE_CONCURRENCY = 1;

const REPOSITORY = join(import.meta.dir, '..');
const MEASURED_FILES = [
  'worker/services/job-match.ts',
  'worker/services/generation.ts',
  'shared/schemas/jobs.ts',
  'evals/fixtures/job-match.ts',
  'evals/fixtures/job-openings.ts',
];

export async function readJudgeInstructions() {
  const guide = await readFile(join(import.meta.dir, 'job-match.md'), 'utf8');
  const [, section] = guide.split('\n## Judge instructions\n');
  const instructions = section?.split('\n## ')[0]?.trim();
  if (!instructions)
    throw new Error('evals/job-match.md has no "Judge instructions" section.');
  return instructions;
}

/** Changes whenever saved results would no longer describe the same measurement. */
export async function measurementFingerprint(instructions: string) {
  const files = await Promise.all(
    MEASURED_FILES.map((file) => readFile(join(REPOSITORY, file), 'utf8')),
  );
  return (await sha256Hex(JSON.stringify([...files, instructions]))).slice(
    0,
    16,
  );
}

function errorLabel(error: unknown): string {
  if (RetryError.isInstance(error)) return errorLabel(error.lastError);
  if (APICallError.isInstance(error))
    return `${error.name} (${error.statusCode ?? 'no response'})`;
  return error instanceof Error ? error.name : 'Unknown error';
}

async function generate(
  { label, input }: JobMatchFixture,
  repetition: number,
  model: LanguageModel,
): Promise<Sample> {
  let usage: Sample['usage'];
  let generation: Sample['generation'];
  const startedAt = performance.now();
  try {
    const analysis = await analyzeMatches(input, model, undefined, (raw) => {
      usage = extractUsage(raw);
    });
    generation = { status: 'completed', analysis };
  } catch (error) {
    const reason = classifyGenerationFailure(error);
    generation = reason
      ? { status: 'failed', reason }
      : { status: 'error', error: errorLabel(error) };
  }
  return {
    fixture: label,
    repetition,
    latencyMs: Math.round(performance.now() - startedAt),
    usage,
    generation,
  };
}

function judgePrompt(
  { input: { area, workMode, targetRole, resume, openings } }: JobMatchFixture,
  matches: unknown,
) {
  return JSON.stringify({
    search_context: { area, workMode },
    target_role: targetRole,
    resume,
    openings: promptCandidates(openings),
    matches,
  });
}

async function judgeMatches(
  fixture: JobMatchFixture,
  matches: unknown,
  model: LanguageModel,
  instructions: string,
  rateLimitBackoff?: {
    maxAttempts?: number;
    baseDelayMs?: number;
    sleep?: (ms: number) => Promise<void>;
  },
): Promise<{
  judgement: Sample['judgement'];
  judgeUsage?: Sample['judgeUsage'];
}> {
  let judgeUsage: Sample['judgeUsage'];
  try {
    const scores = await withRateLimitBackoff(
      () =>
        generateStructured({
          model,
          instructions,
          prompt: judgePrompt(fixture, matches),
          output: Output.object({ schema: judgementSchema }),
          observeUsage: (raw) => {
            judgeUsage = extractUsage(raw);
          },
          maxOutputTokens: JUDGE_MAX_OUTPUT_TOKENS,
          deadlineMs: JUDGE_DEADLINE_MS,
          maxRetries: JUDGE_MAX_RETRIES,
        }),
      rateLimitBackoff,
    );
    return { judgement: { status: 'completed', scores }, judgeUsage };
  } catch (error) {
    return {
      judgement: { status: 'error', error: errorLabel(error) },
      judgeUsage,
    };
  }
}

/**
 * Phase-split runner:
 * - Phase 1 runs ALL generations sequentially (1 in flight) in fixture-major
 *   order, saving after each call so p50/p95 latency bars stay uncontended.
 * - Phase 2 runs judge calls ONLY for completed samples that passed
 *   deterministic checks, using bounded `judgeConcurrency` and 429 backoff.
 */
export async function runJobMatchEval({
  generator,
  judge,
  instructions,
  fixtures,
  samples: saved,
  save,
  repetitions = REPETITIONS,
  skipJudge = false,
  judgeConcurrency = DEFAULT_JUDGE_CONCURRENCY,
  rateLimitBackoff,
}: {
  generator: LanguageModel;
  judge?: LanguageModel;
  instructions: string;
  fixtures: JobMatchFixture[];
  samples: Sample[];
  save: (samples: Sample[]) => Promise<void>;
  repetitions?: number;
  skipJudge?: boolean;
  judgeConcurrency?: number;
  rateLimitBackoff?: {
    maxAttempts?: number;
    baseDelayMs?: number;
    sleep?: (ms: number) => Promise<void>;
  };
}): Promise<Sample[]> {
  let samples = saved;
  let saveQueue: Promise<void> = Promise.resolve();
  const store = (sample: Sample) => {
    const write = saveQueue.then(async () => {
      const others = samples.filter((other) => !isSample(sample)(other));
      samples = [...others, sample];
      await save(samples);
    });
    saveQueue = write.catch(() => {});
    return write;
  };

  const ids = sampleIds(fixtures, repetitions);
  const fixtureByLabel = new Map(
    fixtures.map((fixture) => [fixture.label, fixture]),
  );

  // Phase 1: sequential generations in fixture-major order.
  for (const id of ids) {
    const fixture = fixtureByLabel.get(id.fixture);
    if (!fixture) continue;
    const existing = samples.find(isSample(id));
    if (!existing || existing.generation.status === 'error') {
      const generated = await generate(fixture, id.repetition, generator);
      await store(generated);
    }
  }

  // Phase 2: judge only completed samples that passed deterministic checks.
  if (!skipJudge && judge) {
    const pendingJudgements = ids.flatMap((id) => {
      const fixture = fixtureByLabel.get(id.fixture);
      const sample = samples.find(isSample(id));
      if (!fixture || !sample) return [];
      if (sample.generation.status !== 'completed') return [];
      if (failedChecks(sample, fixture).length > 0) return [];
      if (sample.judgement?.status === 'completed') return [];
      return [{ sample, fixture }];
    });

    await runWithConcurrency(
      pendingJudgements,
      judgeConcurrency,
      async ({ sample, fixture }) => {
        if (sample.generation.status !== 'completed') return;
        const { matches } = sample.generation.analysis;
        const { judgement, judgeUsage } = await judgeMatches(
          fixture,
          matches,
          judge,
          instructions,
          rateLimitBackoff,
        );
        await store({
          ...sample,
          judgement,
          ...(judgeUsage ? { judgeUsage } : {}),
        });
      },
    );
  }

  return samples;
}

export type RunIdentity = {
  generator: string;
  judge: string;
  fingerprint: string;
};

const savedRunSchema = z.object({
  identity: z.object({
    generator: z.string(),
    judge: z.string(),
    fingerprint: z.string(),
  }),
  samples: z.array(sampleSchema),
});

/** Opens the saved results in `directory`, or starts an empty run there. */
export async function openRun(directory: string, identity: RunIdentity) {
  await mkdir(directory, { recursive: true });
  const path = join(directory, 'results.json');
  const file = Bun.file(path);
  let samples: Sample[] = [];
  if (await file.exists()) {
    const saved = savedRunSchema.parse(JSON.parse(await file.text()));
    for (const field of ['generator', 'judge', 'fingerprint'] as const)
      if (saved.identity[field] !== identity[field])
        throw new Error(
          `This run was started with another ${field} (${saved.identity[field]}, now ${identity[field]}). Start a new run.`,
        );
    samples = saved.samples;
  }
  return {
    samples,
    save: async (next: Sample[]) => {
      const pending = `${path}.pending`;
      await writeFile(
        pending,
        JSON.stringify({ identity, samples: next }, null, 2),
      );
      await rename(pending, path);
    },
  };
}

export function parseRunOptions(args: string[], now: Date) {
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
      'max-cost': { type: 'string', default: String(DEFAULT_MAX_COST_USD) },
      'judge-concurrency': {
        type: 'string',
        default: String(DEFAULT_JUDGE_CONCURRENCY),
      },
      'allow-paid-judge': { type: 'boolean', default: false },
    },
  });
  const {
    judge,
    model,
    run,
    smoke,
    'max-cost': maxCostRaw,
    'judge-concurrency': judgeConcurrencyRaw,
    'allow-paid-judge': allowPaidJudge,
  } = values;
  if (positionals.join(' ') !== 'job-match')
    throw new Error(
      'Usage: bun run evals job-match [--judge <Gemini model id>] [--model <roster model id>] [--run <name>] [--smoke] [--max-cost <usd>] [--judge-concurrency <n>] [--allow-paid-judge]. Other Evals wait for the runner in #319.',
    );
  if (!smoke && !judge) throw new Error('Name the judge model with --judge.');
  const entry = findModelEntry(model);
  if (!entry)
    throw new Error(
      `--model must be one of: ${modelRoster.map(({ modelId }) => modelId).join(', ')}.`,
    );
  const resolvedJudge = judge ? resolveModelId(judge) : 'skipped';
  if (judge && resolvedJudge === entry.modelId)
    throw new Error('The judge must differ from the generator.');
  if (judge) assertGeminiJudgeModel(resolvedJudge);
  if (!/^[\w-]+$/.test(run))
    throw new Error('--run may hold only letters, digits, "-" and "_".');
  const maxCostUsd = Number(maxCostRaw);
  if (!Number.isFinite(maxCostUsd) || maxCostUsd < 0)
    throw new Error('--max-cost must be a non-negative number.');
  const judgeConcurrency = Number(judgeConcurrencyRaw);
  if (!Number.isInteger(judgeConcurrency) || judgeConcurrency < 1)
    throw new Error('--judge-concurrency must be a positive integer.');
  return {
    generator: entry.modelId,
    judge: resolvedJudge,
    run,
    smoke,
    maxCostUsd,
    judgeConcurrency,
    allowPaidJudge,
  };
}
