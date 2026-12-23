import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { JOB_MATCH_MAX_OUTPUT_TOKENS } from '../worker/services/job-match.ts';
import { resolveEvalCacheRoot } from './cache.ts';
import { assertCostGuardrails, estimateMaxRunCost } from './cost.ts';
import {
  type EvalCredentialNeed,
  type EvalEnvironment,
  loadEvalCredentials,
} from './env.ts';
import { jobMatchFixtures } from './fixtures/job-match.ts';
import { skillFixtures } from './fixtures/skills.ts';
import { summaryFixtures } from './fixtures/summaries.ts';
import { renderReport } from './job-match-report.ts';
import {
  JUDGE_MAX_OUTPUT_TOKENS as JOB_MATCH_JUDGE_MAX_OUTPUT_TOKENS,
  measurementFingerprint,
  openRun,
  parseRunOptions,
  readJudgeInstructions,
  runJobMatchEval,
} from './job-match-run.ts';
import { gradeRun, REPETITIONS as JOB_MATCH_REPETITIONS } from './job-match.ts';
import { createJudgeModel, findModelEntry } from './roster.ts';
import {
  assertSkillsJudgePolicy,
  captureSkillsBaseline,
  gradeSkillsRun,
  loadSkillsBaseline,
  openSkillsRun,
  parseSkillsRunOptions,
  readSkillsJudgeInstructions,
  renderSkillsReport,
  runSkillsEval,
  SKILLS_JUDGE_MAX_INPUT_TOKENS_ESTIMATE,
  SKILLS_JUDGE_MAX_OUTPUT_TOKENS,
  SKILLS_MAX_INPUT_TOKENS_ESTIMATE,
  SKILLS_MAX_OUTPUT_TOKENS,
  SKILLS_REPETITIONS,
  SKILLS_SECTION,
  skillsPromptSchemaFingerprint,
} from './skills-eval.ts';
import {
  captureSummaryBaseline,
  gradeSummaryRun,
  loadSummaryBaseline,
  openSummaryRun,
  parseSummaryRunOptions,
  renderSummaryReport,
  runSummariesEval,
  SUMMARY_MAX_INPUT_TOKENS_ESTIMATE,
  SUMMARY_MAX_OUTPUT_TOKENS,
  SUMMARY_REPETITIONS,
  SUMMARY_SECTION,
  summaryPromptSchemaFingerprint,
} from './summaries-eval.ts';

const EXIT_CODES = { pass: 0, fail: 1, inconclusive: 2 } as const;
const REPOSITORY = join(import.meta.dir, '..');
const JOB_MATCH_GEN_MAX_INPUT_TOKENS = 4_000;
const JOB_MATCH_JUDGE_MAX_INPUT_TOKENS = 4_500;

export type RunCliDependencies = {
  repository?: string;
  now?: () => Date;
  stdout?: (text: string) => void;
  stderr?: (text: string) => void;
  loadCredentials?: (
    repoDir: string,
    need: EvalCredentialNeed,
  ) => Promise<Partial<EvalEnvironment>>;
  resolveCacheRoot?: (repoDir: string) => Promise<string>;
};

function formatPreflightEstimate({
  suite,
  generator,
  judge,
  generationCalls,
  judgeCalls,
  judgeFreeTier,
  estimate,
  maxCostUsd,
}: {
  suite: string;
  generator: string;
  judge: string;
  generationCalls: number;
  judgeCalls: number;
  judgeFreeTier: boolean;
  estimate: { generationUsd: number; judgeUsd: number; totalUsd: number };
  maxCostUsd: number;
}): string {
  const judgeLabel =
    judgeCalls === 0
      ? '0 calls'
      : judgeFreeTier
        ? `${judgeCalls} calls ($0.00000 free tier)`
        : `${judgeCalls} calls ($${estimate.judgeUsd.toFixed(4)} max)`;
  return [
    `Pre-flight cost estimate [${suite}]:`,
    `  generator: ${generator} (${generationCalls} calls, $${estimate.generationUsd.toFixed(4)} max uncached)`,
    `  judge: ${judge} (${judgeLabel})`,
    `  total worst-case: $${estimate.totalUsd.toFixed(4)} (limit --max-cost: $${maxCostUsd.toFixed(4)})`,
    '',
  ].join('\n');
}

function requiredCredentials({
  generatorProvider,
  judgeActive,
}: {
  generatorProvider: 'openai' | 'gemini';
  judgeActive: boolean;
}): EvalCredentialNeed {
  return {
    openai: generatorProvider === 'openai',
    gemini: generatorProvider === 'gemini' || judgeActive,
  };
}

function usageMessage(): string {
  return [
    'Usage:',
    '  bun run evals job-match --judge <id> [--model <id>] [--run <name>] [--smoke] [--max-cost <usd>] [--judge-concurrency <n>] [--allow-paid-judge]',
    '  bun run evals summaries [--model <id>] [--run <name>] [--smoke] [--max-cost <usd>] [--concurrency <n>] [--capture-baseline | --baseline <key>]',
    '  bun run evals skills --judge <id> [--model <id>] [--run <name>] [--smoke] [--max-cost <usd>] [--concurrency <n>] [--judge-concurrency <n>] [--allow-paid-judge] [--capture-baseline | --baseline <key>]',
  ].join('\n');
}

export async function runCli(
  argv: string[],
  deps: RunCliDependencies = {},
): Promise<number> {
  const repository = deps.repository ?? REPOSITORY;
  const now = deps.now ? deps.now() : new Date();
  const stdout = deps.stdout ?? ((text: string) => process.stdout.write(text));
  const stderr = deps.stderr ?? ((text: string) => process.stderr.write(text));
  const loadCredentials = deps.loadCredentials ?? loadEvalCredentials;
  const resolveCache = deps.resolveCacheRoot ?? resolveEvalCacheRoot;

  try {
    const command = argv[0];
    if (!command || command.startsWith('-')) {
      throw new Error(usageMessage());
    }

    if (command === 'job-match') {
      const options = parseRunOptions(argv, now);
      const generatorEntry = findModelEntry(options.generator);
      if (!generatorEntry) {
        throw new Error(`${options.generator} is not in the roster.`);
      }
      const fixtures = options.smoke
        ? jobMatchFixtures.filter((fixture) => fixture.smoke)
        : jobMatchFixtures;
      const repetitions = options.smoke ? 1 : JOB_MATCH_REPETITIONS;
      const skipJudge = options.smoke;
      const judgeEntry = !skipJudge ? findModelEntry(options.judge) : undefined;
      const judgeFreeTier = judgeEntry?.freeTierEligible === true;
      const generationCalls = fixtures.length * repetitions;
      const judgeCalls = skipJudge ? 0 : generationCalls;

      const estimate = estimateMaxRunCost({
        generationCalls,
        maxInputTokensPerGen: JOB_MATCH_GEN_MAX_INPUT_TOKENS,
        maxOutputTokensPerGen: JOB_MATCH_MAX_OUTPUT_TOKENS,
        generatorPricing: generatorEntry.pricing,
        judgeCalls,
        maxInputTokensPerJudge: JOB_MATCH_JUDGE_MAX_INPUT_TOKENS,
        maxOutputTokensPerJudge: JOB_MATCH_JUDGE_MAX_OUTPUT_TOKENS,
        judgePricing: judgeEntry?.pricing,
        judgeFreeTier,
      });

      stdout(
        formatPreflightEstimate({
          suite: 'job-match',
          generator: options.generator,
          judge: skipJudge ? 'skipped' : options.judge,
          generationCalls,
          judgeCalls,
          judgeFreeTier,
          estimate,
          maxCostUsd: options.maxCostUsd,
        }),
      );

      assertCostGuardrails({
        estimatedUsd: estimate.totalUsd,
        maxCostUsd: options.maxCostUsd,
        judgeCalls,
        judgeFreeTier,
        allowPaidJudge: options.allowPaidJudge,
      });

      const environment = (await loadCredentials(
        repository,
        requiredCredentials({
          generatorProvider: generatorEntry.provider,
          judgeActive: !skipJudge,
        }),
      )) as EvalEnvironment;
      const instructions = await readJudgeInstructions();
      const identity = {
        generator: options.generator,
        judge: skipJudge ? 'skipped' : options.judge,
        fingerprint: await measurementFingerprint(instructions),
      };
      const cacheRoot = await resolveCache(repository);
      const directory = join(cacheRoot, 'job-match', options.run);
      const { samples: saved, save } = await openRun(directory, identity);
      const samples = await runJobMatchEval({
        generator: generatorEntry.createModel(environment),
        judge: skipJudge
          ? undefined
          : createJudgeModel(options.judge)(environment),
        instructions,
        fixtures,
        samples: saved,
        save,
        repetitions,
        skipJudge,
        judgeConcurrency: options.judgeConcurrency,
      });
      const graded = {
        samples,
        fixtures,
        pricing: generatorEntry.pricing,
        repetitions,
        skipJudge,
        judgePricing: judgeEntry?.pricing,
        judgeFreeTier,
      };
      const report = join(directory, 'report.md');
      await writeFile(report, renderReport({ identity, ...graded }));
      const { verdict } = gradeRun(graded);
      stdout(
        `Automated verdict: ${verdict}. A human verdict is still needed.\nReport: ${report}\nRun name: ${options.run}\n`,
      );
      return EXIT_CODES[verdict];
    }

    if (command === 'summaries') {
      const options = parseSummaryRunOptions(argv, now);
      const generatorEntry = findModelEntry(options.generator);
      if (!generatorEntry) {
        throw new Error(`${options.generator} is not in the roster.`);
      }
      const fixtures = options.smoke
        ? summaryFixtures.filter((fixture) => fixture.smoke)
        : summaryFixtures;
      const repetitions = options.smoke ? 1 : SUMMARY_REPETITIONS;
      const generationCalls = fixtures.length * repetitions;

      const estimate = estimateMaxRunCost({
        generationCalls,
        maxInputTokensPerGen: SUMMARY_MAX_INPUT_TOKENS_ESTIMATE,
        maxOutputTokensPerGen: SUMMARY_MAX_OUTPUT_TOKENS,
        generatorPricing: generatorEntry.pricing,
        judgeCalls: 0,
        maxInputTokensPerJudge: 0,
        maxOutputTokensPerJudge: 0,
        judgeFreeTier: true,
      });

      stdout(
        formatPreflightEstimate({
          suite: 'summaries',
          generator: options.generator,
          judge: 'none',
          generationCalls,
          judgeCalls: 0,
          judgeFreeTier: true,
          estimate,
          maxCostUsd: options.maxCostUsd,
        }),
      );

      assertCostGuardrails({
        estimatedUsd: estimate.totalUsd,
        maxCostUsd: options.maxCostUsd,
        judgeCalls: 0,
        judgeFreeTier: true,
        allowPaidJudge: false,
      });

      const cacheRoot = await resolveCache(repository);
      const baseline = options.baselineKey
        ? await loadSummaryBaseline(cacheRoot, options.baselineKey, {
            generator: options.generator,
          })
        : undefined;

      const environment = (await loadCredentials(
        repository,
        requiredCredentials({
          generatorProvider: generatorEntry.provider,
          judgeActive: false,
        }),
      )) as EvalEnvironment;

      const fingerprint = await summaryPromptSchemaFingerprint(repository);
      const identity = {
        generator: options.generator,
        fingerprint,
        smoke: options.smoke,
      };
      const directory = join(cacheRoot, SUMMARY_SECTION, options.run);
      const { samples: saved, save } = await openSummaryRun(
        directory,
        identity,
      );
      const samples = await runSummariesEval({
        generator: generatorEntry.createModel(environment),
        fixtures,
        samples: saved,
        save,
        repetitions,
        concurrency: options.concurrency,
      });

      if (options.captureBaseline) {
        const manifest = await captureSummaryBaseline({
          cacheRoot,
          generator: options.generator,
          promptSchemaHash: fingerprint,
          smoke: options.smoke,
          fixtures,
          samples,
        });
        stdout(`Captured summary baseline: ${manifest.key}\n`);
      }

      const report = join(directory, 'report.md');
      await writeFile(
        report,
        renderSummaryReport({
          identity,
          samples,
          fixtures,
          pricing: generatorEntry.pricing,
          repetitions,
          baseline,
        }),
      );
      const { verdict } = gradeSummaryRun({
        samples,
        fixtures,
        pricing: generatorEntry.pricing,
        repetitions,
      });
      stdout(
        `Automated verdict: ${verdict}. Human review is required (no LLM judge).\nReport: ${report}\nRun name: ${options.run}\n`,
      );
      return EXIT_CODES[verdict];
    }

    if (command === 'skills') {
      const options = parseSkillsRunOptions(argv, now);
      const generatorEntry = findModelEntry(options.generator);
      if (!generatorEntry) {
        throw new Error(`${options.generator} is not in the roster.`);
      }
      const fixtures = options.smoke
        ? skillFixtures.filter((fixture) => fixture.smoke)
        : skillFixtures;
      const repetitions = options.smoke ? 1 : SKILLS_REPETITIONS;
      const skipJudge = options.smoke;

      const judgePolicy = skipJudge
        ? {
            resolvedJudge: 'skipped',
            freeTier: true,
          }
        : assertSkillsJudgePolicy({
            generator: options.generator,
            judge: options.judge,
            allowPaidJudge: options.allowPaidJudge,
          });
      const judgeEntry = !skipJudge
        ? findModelEntry(judgePolicy.resolvedJudge)
        : undefined;
      const generationCalls = fixtures.length * repetitions;
      // Worst case: 2 judge calls per sample (raw + displayed) before deduplication.
      const judgeCalls = skipJudge ? 0 : generationCalls * 2;

      const estimate = estimateMaxRunCost({
        generationCalls,
        maxInputTokensPerGen: SKILLS_MAX_INPUT_TOKENS_ESTIMATE,
        maxOutputTokensPerGen: SKILLS_MAX_OUTPUT_TOKENS,
        generatorPricing: generatorEntry.pricing,
        judgeCalls,
        maxInputTokensPerJudge: SKILLS_JUDGE_MAX_INPUT_TOKENS_ESTIMATE,
        maxOutputTokensPerJudge: SKILLS_JUDGE_MAX_OUTPUT_TOKENS,
        judgePricing: judgeEntry?.pricing,
        judgeFreeTier: judgePolicy.freeTier,
      });

      stdout(
        formatPreflightEstimate({
          suite: 'skills',
          generator: options.generator,
          judge: judgePolicy.resolvedJudge,
          generationCalls,
          judgeCalls,
          judgeFreeTier: judgePolicy.freeTier,
          estimate,
          maxCostUsd: options.maxCostUsd,
        }),
      );

      assertCostGuardrails({
        estimatedUsd: estimate.totalUsd,
        maxCostUsd: options.maxCostUsd,
        judgeCalls,
        judgeFreeTier: judgePolicy.freeTier,
        allowPaidJudge: options.allowPaidJudge,
      });

      const cacheRoot = await resolveCache(repository);
      const baseline = options.baselineKey
        ? await loadSkillsBaseline(cacheRoot, options.baselineKey, {
            generator: options.generator,
            judge: judgePolicy.resolvedJudge,
          })
        : undefined;

      const environment = (await loadCredentials(
        repository,
        requiredCredentials({
          generatorProvider: generatorEntry.provider,
          judgeActive: !skipJudge,
        }),
      )) as EvalEnvironment;

      const instructions = await readSkillsJudgeInstructions();
      const fingerprint = await skillsPromptSchemaFingerprint(
        instructions,
        repository,
      );
      const identity = {
        generator: options.generator,
        judge: judgePolicy.resolvedJudge,
        fingerprint,
        smoke: options.smoke,
      };
      const directory = join(cacheRoot, SKILLS_SECTION, options.run);
      const { samples: saved, save } = await openSkillsRun(directory, identity);
      const samples = await runSkillsEval({
        generator: generatorEntry.createModel(environment),
        judge: skipJudge
          ? undefined
          : createJudgeModel(judgePolicy.resolvedJudge)(environment),
        judgeModelId: judgePolicy.resolvedJudge,
        instructions,
        fixtures,
        samples: saved,
        save,
        repetitions,
        skipJudge,
        concurrency: options.concurrency,
        judgeConcurrency: options.judgeConcurrency,
      });

      if (options.captureBaseline) {
        const manifest = await captureSkillsBaseline({
          cacheRoot,
          generator: options.generator,
          judge: judgePolicy.resolvedJudge,
          promptSchemaHash: fingerprint,
          smoke: options.smoke,
          fixtures,
          samples,
        });
        stdout(`Captured skills baseline: ${manifest.key}\n`);
      }

      const report = join(directory, 'report.md');
      await writeFile(
        report,
        renderSkillsReport({
          identity,
          samples,
          fixtures,
          pricing: generatorEntry.pricing,
          repetitions,
          skipJudge,
          judgePricing: judgeEntry?.pricing,
          judgeFreeTier: judgePolicy.freeTier,
          baseline,
        }),
      );
      const { verdict } = gradeSkillsRun({
        samples,
        fixtures,
        pricing: generatorEntry.pricing,
        repetitions,
        skipJudge,
        judgePricing: judgeEntry?.pricing,
        judgeFreeTier: judgePolicy.freeTier,
        baseline,
      });
      stdout(
        `Automated verdict: ${verdict}. A human verdict is still needed.\nReport: ${report}\nRun name: ${options.run}\n`,
      );
      return EXIT_CODES[verdict];
    }

    throw new Error(`Unknown eval command "${command}".\n${usageMessage()}`);
  } catch (error) {
    stderr(
      `${error instanceof Error ? error.message : 'The Eval failed.'}\n`,
    );
    return EXIT_CODES.inconclusive;
  }
}

if (import.meta.main) {
  process.exitCode = await runCli(process.argv.slice(2));
}
