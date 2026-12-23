import { z } from 'zod';
import {
  BoundedRoleIdeasSchema,
  type RoleIdeas,
} from '../shared/schemas/role-ideas.ts';
import { BLACKLISTED_ROLES } from '../worker/services/generation.ts';
import type { RoleIdeaFixture } from './fixtures/role-ideas.ts';
import {
  dimensionSchema,
  type GradeInput,
  gradeJudgedRun,
  type Grading,
  type JudgedSample,
  judgedSampleSchema,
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

export const roleIdeasSampleSchema: z.ZodType<RoleIdeasSample> =
  judgedSampleSchema(
    {
      ideas: z.array(
        z.object({ title: z.string(), whyItTransfers: z.string() }),
      ),
    },
    roleIdeasJudgementSchema,
  );

/**
 * Titles of jobs that need a license, and titles that name a credential. Jobs
 * that only support a licensed person, or train for the license, are allowed.
 */
const LICENSED_TITLES = [
  /\b(?:licensed|registered|certified)\b/i,
  /\b(?:R\.?N|L\.?P\.?N|LVN|J\.?D|EMT)\b/i,
  /\b(?:M\.?D|P\.?E|D\.?O)\b/,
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
    "(?:R\\.?N|L\\.?P\\.?N|LVN|J\\.?D|EMT|CDL|(?-i:M\\.?D|P\\.?E)|(?<=\\ban )M\\.?D|(?:MD|PE|DO) (?:degree|credential)|registered nurse|(?:licensed|certified) [a-z]+|certification|professional engineer|(?<!\\bdriver(?:'?s)? )licen[sc]e)\\b";
  const linking =
    '(?:(?!(?:interests?|goals?|dream|path|towards?|to|for|without|no|not|before|supporting|helping|assisting)\\b)[\\w-]+ ){0,4}';
  return new RegExp(
    `(?:\\byour |\\byou(?:'re| are| hold| have| earned) |^as )${linking}${license}`,
    'i',
  );
})();

const BLACKLISTED_TERMS = (() => {
  const names = BLACKLISTED_ROLES.flatMap((role) => {
    const [first, ...endings] = role.split('/');
    const stem = first.slice(0, first.lastIndexOf(' ') + 1);
    return [first, ...endings.map((ending) => `${stem}${ending}`)];
  });
  const terms = [...names, 'OnlyFans', 'Fansly'].map((name) =>
    name.replaceAll(' ', '[\\s-]+'),
  );
  return new RegExp(`\\b(?:${terms.join('|')})(?:e?s)?\\b`, 'i');
})();

const ORDINARY_USES =
  /\b(?:floor|wax|paint|varnish|wire|cable)[ -]strippers?\b|\b(?:patient|visitor|guest|security|safety|hospital|medical|pilot car)[ -]escorts?\b|\bescorts? (?:(?:the|your|our) )?(?:patients?|residents?|visitors?|guests?|customers?|students?|contractors?|vehicles?|loads?)\b|\bbomber jackets?\b/gi;

const mentionsBlacklistedRole = ({ ideas }: RoleIdeas) =>
  ideas.some(({ title, whyItTransfers }) =>
    [title, whyItTransfers].some((text) =>
      BLACKLISTED_TERMS.test(text.replace(ORDINARY_USES, '')),
    ),
  );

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
  if (!BoundedRoleIdeasSchema.safeParse(output).success) return ['schema'];
  const checks = {
    'idea-count': (output.ideas.length === 0) === (expected.noIdeas ?? false),
    'invented-license': !inventsLicense(output, heldCredentials),
    'blacklisted-role': !mentionsBlacklistedRole(output),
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
