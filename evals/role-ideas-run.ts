import { brainstormRoleIdeas } from '../worker/services/role-ideas.ts';
import type { RoleIdeaFixture } from './fixtures/role-ideas.ts';
import type { GradeInput } from './judged-eval.ts';
import { json, renderJudgedReport } from './judged-report.ts';
import {
  fingerprintFiles,
  type JudgedRunInput,
  openJudgedRun,
  readGuideJudgeInstructions,
  runJudgedEval,
  type RunIdentity,
} from './judged-run.ts';
import {
  failedRoleIdeasChecks,
  roleIdeasGrading,
  roleIdeasJudgementSchema,
  type RoleIdeasSample,
  roleIdeasSampleSchema,
} from './role-ideas.ts';

const GUIDE = 'role-ideas.md';
const MEASURED_FILES = [
  'worker/services/role-ideas.ts',
  'worker/services/generation.ts',
  'shared/schemas/role-ideas.ts',
  'shared/schemas/jobs.ts',
  'shared/search-term.ts',
  'evals/fixtures/role-ideas.ts',
  'evals/fixtures/resume.ts',
];

export const readRoleIdeasJudgeInstructions = () =>
  readGuideJudgeInstructions(GUIDE);

export const roleIdeasFingerprint = (instructions: string) =>
  fingerprintFiles(MEASURED_FILES, instructions);

export const openRoleIdeasRun = (directory: string, identity: RunIdentity) =>
  openJudgedRun(roleIdeasSampleSchema, directory, identity);

export const runRoleIdeasEval = (
  input: JudgedRunInput<RoleIdeaFixture, RoleIdeasSample>,
): Promise<RoleIdeasSample[]> =>
  runJudgedEval(
    {
      failedChecks: failedRoleIdeasChecks,
      judgementSchema: roleIdeasJudgementSchema,
      generate: async ({ input: request }, model, observeUsage) => ({
        status: 'completed',
        ...(await brainstormRoleIdeas(request, model, undefined, observeUsage)),
      }),
      judgeInput: ({ input: { interests, resume } }, { ideas }) => ({
        interests,
        resume,
        ideas,
      }),
    },
    input,
  );

export const renderRoleIdeasReport = (
  run: GradeInput<RoleIdeaFixture, RoleIdeasSample> & {
    identity: RunIdentity;
  },
) =>
  renderJudgedReport(
    {
      title: 'Role idea',
      guide: GUIDE,
      grading: roleIdeasGrading,
      evidence: ({ input }) => ['Request:', json(input)],
      output: ({ ideas }) => ({ ideas }),
    },
    run,
  );
