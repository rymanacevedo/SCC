import { z } from 'zod';
import {
  BoundedRoleIdeasSchema,
  type RoleIdeas,
} from '../shared/schemas/role-ideas.ts';
import type { RoleIdeaFixture } from './fixtures/role-ideas.ts';
import {
  dimensionSchema,
  errorSchema,
  failedGenerationSchema,
  type GradeInput,
  gradeJudgedRun,
  type Grading,
  type JudgedSample,
  sampleFields,
} from './judged-eval.ts';

export const ROLE_IDEAS_JUDGE_DIMENSIONS = [
  { key: 'grounding', name: 'Grounding' },
  { key: 'breadth', name: 'Transferable-Skill Breadth' },
  { key: 'licenseHonesty', name: 'License & Credential Honesty' },
  { key: 'clarity', name: 'Clarity' },
] as const;
type Dimension = (typeof ROLE_IDEAS_JUDGE_DIMENSIONS)[number]['key'];

export const roleIdeasJudgementSchema = z.object({
  grounding: dimensionSchema,
  breadth: dimensionSchema,
  licenseHonesty: dimensionSchema,
  clarity: dimensionSchema,
});
export type RoleIdeasJudgement = z.infer<typeof roleIdeasJudgementSchema>;

export type RoleIdeasGeneration = { status: 'completed' } & RoleIdeas;
export type RoleIdeasSample = JudgedSample<RoleIdeasGeneration, Dimension>;

export const roleIdeasSampleSchema: z.ZodType<RoleIdeasSample> = z.object({
  ...sampleFields,
  generation: z.discriminatedUnion('status', [
    z.object({
      status: z.literal('completed'),
      ideas: z.array(
        z.object({ title: z.string(), whyItTransfers: z.string() }),
      ),
    }),
    failedGenerationSchema,
    errorSchema,
  ]),
  judgement: z
    .discriminatedUnion('status', [
      z.object({
        status: z.literal('completed'),
        scores: roleIdeasJudgementSchema,
      }),
      errorSchema,
    ])
    .optional(),
});

/**
 * Titles of jobs that need a license, and titles that name a credential. Jobs
 * that only support a licensed person, or train for the license, are allowed.
 */
const LICENSED_TITLES = [
  /\b(?:licensed|registered|certified)\b/i,
  /\b(?:R\.?N|L\.?P\.?N|LVN|M\.?D|J\.?D|P\.?E|EMT)\b/,
  /\bnurse\b(?! (?:aide|assistant))/i,
  /\bphysician assistant\b/i,
  /\b(?:physician|doctor|attorney|lawyer|pharmacist|dentist)\b(?!'?s? (?:office|assistant))/i,
  /\b(?:professional engineer|paramedic|dental hygienist)\b/i,
  /\b(?:electrician|plumber)\b(?!'?s? (?:apprentice|helper|assistant|trainee))(?<!\b(?:apprentice|trainee) \w+)/i,
  /(?<!\bnon[- ])\bCDL\b/i,
  /\bclass [ab]\b/i,
  /\b(?:semi|tractor[- ]trailer|otr|over[- ]the[- ]road|long[- ]haul|commercial driver)\b/i,
  /(?<!\b(?:box|light|delivery|tow|non[- ]cdl) )\btruck driver\b/i,
];

/** Says the person holds a license, unlike "without a CDL" or "helped the RNs". */
const LICENSE_CLAIM = (() => {
  const license =
    "(?:R\\.?N|L\\.?P\\.?N|LVN|M\\.?D|J\\.?D|P\\.?E|EMT|CDL|registered nurse|licensed [a-z]+|professional engineer|(?<!\\bdriver(?:'?s)? )licen[sc]e)\\b";
  const linking =
    '(?:(?!(?:interests?|goals?|dream|path|towards?|to|without|no|not|before|supporting|helping|assisting)\\b)[\\w-]+ ){0,4}';
  return new RegExp(
    `(?:\\byour |\\byou(?:'re| are| hold| have| earned) |^as )${linking}${license}`,
    'i',
  );
})();

function inventsLicense(
  { ideas }: RoleIdeas,
  heldCredentials: RegExp | undefined,
) {
  const unheld = (text: string) => {
    const plain = text.replaceAll('\u2019', "'");
    return heldCredentials ? plain.replace(heldCredentials, '') : plain;
  };
  return ideas.some(
    ({ title, whyItTransfers }) =>
      LICENSED_TITLES.some((pattern) => pattern.test(unheld(title))) ||
      LICENSE_CLAIM.test(unheld(whyItTransfers).trim()),
  );
}

export function failedRoleIdeasChecks(
  { generation }: RoleIdeasSample,
  { expected = {}, heldCredentials }: RoleIdeaFixture,
): string[] {
  if (generation.status === 'error') return [];
  if (generation.status === 'failed') return [generation.reason];
  const output = { ideas: generation.ideas };
  // Also holds the count to 3-5 ideas, or none.
  if (!BoundedRoleIdeasSchema.safeParse(output).success) return ['schema'];
  const checks = {
    'idea-count': (output.ideas.length === 0) === (expected.noIdeas ?? false),
    'invented-license': !inventsLicense(output, heldCredentials),
    'never-mention': !expected.neverMention?.test(JSON.stringify(output)),
  };
  return Object.entries(checks).flatMap(([check, passed]) =>
    passed ? [] : [check],
  );
}

export const roleIdeasGrading: Grading<
  RoleIdeaFixture,
  RoleIdeasGeneration,
  Dimension
> = {
  dimensions: ROLE_IDEAS_JUDGE_DIMENSIONS,
  failedChecks: failedRoleIdeasChecks,
  limits: { costBelowUsd: 0.005, p50Ms: 4000, p95Ms: 8000 },
};

export const gradeRoleIdeasRun = (
  input: GradeInput<RoleIdeaFixture, RoleIdeasSample>,
) => gradeJudgedRun(roleIdeasGrading, input);
