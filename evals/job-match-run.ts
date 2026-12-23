import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { parseArgs } from 'node:util';
import {
  APICallError,
  type LanguageModel,
  NoObjectGeneratedError,
  NoOutputGeneratedError,
  Output,
  RetryError,
} from 'ai';
import { z } from 'zod';
import { sha256Hex } from '../shared/hash.ts';
import { UpstreamTimeoutError } from '../worker/lib/deadline.ts';
import {
  GeneratedOutputLimitError,
  generateStructured,
  SectionTokenLimitError,
} from '../worker/services/generation.ts';
import { analyzeMatches } from '../worker/services/job-match.ts';
import type { JobMatchFixture } from './fixtures/job-match.ts';
import {
  type FailureReason,
  isSample,
  judgementSchema,
  type Sample,
  sampleIds,
  sampleSchema,
} from './job-match.ts';
import { type BakeOffModelId, modelRoster } from './roster.ts';

const SOLO_BASELINE: BakeOffModelId = 'gpt-6-luna';
const JUDGE_DEADLINE_MS = 180_000;
const JUDGE_MAX_RETRIES = 2;
const JUDGE_MAX_OUTPUT_TOKENS = 16_000;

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

function failureReason(error: unknown): FailureReason | undefined {
  if (error instanceof SectionTokenLimitError) return 'token_limit';
  if (error instanceof GeneratedOutputLimitError) return 'over_limit';
  if (error instanceof UpstreamTimeoutError) return 'timeout';
  if (
    NoObjectGeneratedError.isInstance(error) ||
    NoOutputGeneratedError.isInstance(error)
  )
    return 'invalid_output';
  return undefined;
}

/** Leaves out the message, which can quote a key or the request. */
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
    const analysis = await analyzeMatches(
      input,
      model,
      undefined,
      ({ inputTokens, outputTokens }) => {
        if (inputTokens !== undefined && outputTokens !== undefined)
          usage = { inputTokens, outputTokens };
      },
    );
    generation = { status: 'completed', analysis };
  } catch (error) {
    const reason = failureReason(error);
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
    openings: openings.map(
      (
        {
          title,
          employer,
          location,
          workMode: mode,
          compensation,
          description,
        },
        index,
      ) => ({
        candidateId: String(index),
        title,
        employer,
        location,
        workMode: mode,
        compensation,
        description,
      }),
    ),
    matches,
  });
}

async function judgeMatches(
  fixture: JobMatchFixture,
  matches: unknown,
  model: LanguageModel,
  instructions: string,
): Promise<Sample['judgement']> {
  try {
    const scores = await generateStructured({
      model,
      instructions,
      prompt: judgePrompt(fixture, matches),
      output: Output.object({ schema: judgementSchema }),
      maxOutputTokens: JUDGE_MAX_OUTPUT_TOKENS,
      deadlineMs: JUDGE_DEADLINE_MS,
      maxRetries: JUDGE_MAX_RETRIES,
    });
    return { status: 'completed', scores };
  } catch (error) {
    return { status: 'error', error: errorLabel(error) };
  }
}

/** Completes `samples`, one call at a time, saving after each call. */
export async function runJobMatchEval({
  generator,
  judge,
  instructions,
  fixtures,
  samples: saved,
  save,
}: {
  generator: LanguageModel;
  judge: LanguageModel;
  instructions: string;
  fixtures: JobMatchFixture[];
  samples: Sample[];
  save: (samples: Sample[]) => Promise<void>;
}): Promise<Sample[]> {
  let samples = saved;
  const store = async (sample: Sample) => {
    const others = samples.filter((other) => !isSample(sample)(other));
    samples = [...others, sample];
    await save(samples);
  };
  for (const id of sampleIds(fixtures)) {
    const fixture = fixtures.find(({ label }) => label === id.fixture);
    if (!fixture) continue;
    let sample = samples.find(isSample(id));
    if (!sample || sample.generation.status === 'error') {
      sample = await generate(fixture, id.repetition, generator);
      await store(sample);
    }
    if (
      sample.generation.status === 'completed' &&
      sample.judgement?.status !== 'completed'
    ) {
      const { matches } = sample.generation.analysis;
      const judgement = await judgeMatches(
        fixture,
        matches,
        judge,
        instructions,
      );
      await store({ ...sample, judgement });
    }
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
    },
  });
  const { judge, model, run } = values;
  if (positionals.join(' ') !== 'job-match')
    throw new Error(
      'Usage: bun run evals job-match --judge <Gemini model id> [--model <roster model id>] [--run <name>]. Other Evals wait for the runner in #319.',
    );
  if (!judge) throw new Error('Name the judge model with --judge.');
  const entry = modelRoster.find(({ modelId }) => modelId === model);
  if (!entry)
    throw new Error(
      `--model must be one of: ${modelRoster.map(({ modelId }) => modelId).join(', ')}.`,
    );
  if (judge === model)
    throw new Error('The judge must differ from the generator.');
  if (!/^[\w-]+$/.test(run))
    throw new Error('--run may hold only letters, digits, "-" and "_".');
  return { generator: entry.modelId, judge, run };
}
