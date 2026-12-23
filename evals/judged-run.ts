import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { parseArgs } from 'node:util';
import { APICallError, type LanguageModel, Output, RetryError } from 'ai';
import { z } from 'zod';
import { sha256Hex } from '../shared/hash.ts';
import {
  generateStructured,
  type ObserveUsage,
} from '../worker/services/generation.ts';
import { extractUsage } from './cost.ts';
import {
  classifyGenerationFailure,
  runWithConcurrency,
  withRateLimitBackoff,
} from './execution.ts';
import {
  type CompletedGeneration,
  type DimensionScore,
  type EvalFixture,
  type Grading,
  isSample,
  type JudgedSample,
  REPETITIONS,
  sampleIds,
} from './judged-eval.ts';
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
const DEFAULT_MAX_COST_USD = 0.25;
const DEFAULT_JUDGE_CONCURRENCY = 1;

const REPOSITORY = join(import.meta.dir, '..');

/** How one judged Eval calls its generator and shows the output to the judge. */
export type JudgedRunner<
  Fixture extends EvalFixture,
  Completed extends CompletedGeneration,
  Key extends string,
> = Pick<Grading<Fixture, Completed, Key>, 'failedChecks'> & {
  generate: (
    fixture: Fixture,
    model: LanguageModel,
    observeUsage: ObserveUsage,
  ) => Promise<Completed>;
  /** Everything the judge sees besides its instructions. */
  judgeInput: (fixture: Fixture, generation: Completed) => unknown;
  judgementSchema: z.ZodType<Record<Key, DimensionScore>>;
};

type RateLimitBackoff = Parameters<typeof withRateLimitBackoff>[1];

export type JudgedRunInput<Fixture, Sample> = {
  generator: LanguageModel;
  judge?: LanguageModel;
  instructions: string;
  fixtures: Fixture[];
  samples: Sample[];
  save: (samples: Sample[]) => Promise<void>;
  repetitions?: number;
  skipJudge?: boolean;
  judgeConcurrency?: number;
  rateLimitBackoff?: RateLimitBackoff;
};

/** The "Judge instructions" section of an Eval's guide in this folder. */
export async function readGuideJudgeInstructions(guideFile: string) {
  const guide = await readFile(join(import.meta.dir, guideFile), 'utf8');
  const [, section] = guide.split('\n## Judge instructions\n');
  const instructions = section?.split('\n## ')[0]?.trim();
  if (!instructions)
    throw new Error(`evals/${guideFile} has no "Judge instructions" section.`);
  return instructions;
}

/** Changes whenever saved results would no longer describe the same measurement. */
export async function fingerprintFiles(
  measuredFiles: string[],
  instructions: string,
) {
  const files = await Promise.all(
    measuredFiles.map((file) => readFile(join(REPOSITORY, file), 'utf8')),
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

async function generate<
  Fixture extends EvalFixture,
  Completed extends CompletedGeneration,
  Key extends string,
>(
  suite: JudgedRunner<Fixture, Completed, Key>,
  fixture: Fixture,
  repetition: number,
  model: LanguageModel,
): Promise<JudgedSample<Completed, Key>> {
  let usage: JudgedSample<Completed, Key>['usage'];
  let generation: JudgedSample<Completed, Key>['generation'];
  const startedAt = performance.now();
  try {
    generation = await suite.generate(fixture, model, (raw) => {
      usage = extractUsage(raw);
    });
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
    usage,
    generation,
  };
}

async function judgeOutput<
  Fixture extends EvalFixture,
  Completed extends CompletedGeneration,
  Key extends string,
>(
  suite: JudgedRunner<Fixture, Completed, Key>,
  fixture: Fixture,
  generation: Completed,
  model: LanguageModel,
  instructions: string,
  rateLimitBackoff?: RateLimitBackoff,
): Promise<Pick<JudgedSample<Completed, Key>, 'judgement' | 'judgeUsage'>> {
  let judgeUsage: JudgedSample<Completed, Key>['judgeUsage'];
  try {
    const scores = await withRateLimitBackoff(
      () =>
        generateStructured({
          model,
          instructions,
          prompt: JSON.stringify(suite.judgeInput(fixture, generation)),
          output: Output.object({ schema: suite.judgementSchema }),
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
export async function runJudgedEval<
  Fixture extends EvalFixture,
  Completed extends CompletedGeneration,
  Key extends string,
>(
  suite: JudgedRunner<Fixture, Completed, Key>,
  {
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
  }: JudgedRunInput<Fixture, JudgedSample<Completed, Key>>,
): Promise<JudgedSample<Completed, Key>[]> {
  let samples = saved;
  let saveQueue: Promise<void> = Promise.resolve();
  const store = (sample: JudgedSample<Completed, Key>) => {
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
      const generated = await generate(
        suite,
        fixture,
        id.repetition,
        generator,
      );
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
      if (suite.failedChecks(sample, fixture).length > 0) return [];
      if (sample.judgement?.status === 'completed') return [];
      return [{ sample, fixture }];
    });

    await runWithConcurrency(
      pendingJudgements,
      judgeConcurrency,
      async ({ sample, fixture }) => {
        if (sample.generation.status !== 'completed') return;
        const { judgement, judgeUsage } = await judgeOutput(
          suite,
          fixture,
          sample.generation,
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

const identitySchema = z.object({
  generator: z.string(),
  judge: z.string(),
  fingerprint: z.string(),
});

/** Opens the saved results in `directory`, or starts an empty run there. */
export async function openJudgedRun<Sample>(
  sampleSchema: z.ZodType<Sample>,
  directory: string,
  identity: RunIdentity,
) {
  const savedRunSchema = z.object({
    identity: identitySchema,
    samples: z.array(sampleSchema),
  });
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

export const judgedUsage = (command: string) =>
  `bun run evals ${command} --judge <id> [--model <id>] [--run <name>] [--smoke] [--max-cost <usd>] [--judge-concurrency <n>] [--allow-paid-judge]`;

export function parseJudgedRunOptions(
  command: string,
  args: string[],
  now: Date,
) {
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
  if (positionals.join(' ') !== command)
    throw new Error(`Usage: ${judgedUsage(command)}`);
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
