import {
  analyzeMatches,
  promptCandidates,
} from '../worker/services/job-match.ts';
import type { JobMatchFixture } from './fixtures/job-match.ts';
import {
  failedChecks,
  judgementSchema,
  type Sample,
  sampleSchema,
} from './job-match.ts';
import {
  fingerprintFiles,
  type JudgedRunInput,
  openJudgedRun,
  parseJudgedRunOptions,
  readGuideJudgeInstructions,
  runJudgedEval,
  type RunIdentity,
} from './judged-run.ts';

export {
  JUDGE_MAX_OUTPUT_TOKENS,
  JUDGE_MAX_RETRIES,
  type RunIdentity,
} from './judged-run.ts';

const MEASURED_FILES = [
  'worker/services/job-match.ts',
  'worker/services/generation.ts',
  'shared/schemas/jobs.ts',
  'evals/fixtures/job-match.ts',
  'evals/fixtures/resume.ts',
  'evals/fixtures/job-openings.ts',
];

export const readJudgeInstructions = () =>
  readGuideJudgeInstructions('job-match.md');

export const measurementFingerprint = (instructions: string) =>
  fingerprintFiles(MEASURED_FILES, instructions);

export const runJobMatchEval = (
  input: JudgedRunInput<JobMatchFixture, Sample>,
): Promise<Sample[]> =>
  runJudgedEval(
    {
      failedChecks,
      judgementSchema,
      generate: async ({ input: search }, model, observeUsage) => ({
        status: 'completed',
        analysis: await analyzeMatches(search, model, undefined, observeUsage),
      }),
      judgeInput: (
        { input: { area, workMode, targetRole, resume, openings } },
        { analysis },
      ) => ({
        search_context: { area, workMode },
        target_role: targetRole,
        resume,
        openings: promptCandidates(openings),
        matches: analysis.matches,
      }),
    },
    input,
  );

export const openRun = (directory: string, identity: RunIdentity) =>
  openJudgedRun(sampleSchema, directory, identity);

export const parseRunOptions = (args: string[], now: Date) =>
  parseJudgedRunOptions('job-match', args, now);
