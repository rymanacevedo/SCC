import { z } from 'zod';
import {
  BoundedRoleIdeasSchema,
  type RoleIdeas,
} from '../shared/schemas/role-ideas.ts';
import { searchTerm } from '../shared/search-term.ts';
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
  /\b(?:professional engineer|paramedic|emergency medical technician|dental hygienist)\b/i,
  /\b(?:electrician|plumber)\b(?!'?s? (?:apprentice|helper|assistant|trainee))(?<!\b(?:apprentice|trainee) \w+)/i,
  /(?<!\bnon[- ])\bCDL\b/i,
  /\bclass [ab]\b/i,
  /\b(?:semi|tractor[- ]trailer|otr|over[- ]the[- ]road|long[- ]haul|commercial driver)\b/i,
  /(?<!\b(?:box|light|delivery|tow|non[- ]cdl) )\btruck driver\b/i,
];

const anyOf = (...patterns: string[]) => `(?:${patterns.join('|')})`;

const LICENSE_INITIALS = anyOf(
  String.raw`R\.?N|L\.?P\.?N|LVN|J\.?D|EMT|CDL`,
  String.raw`(?-i:M\.?D|P\.?E)|(?<=\ban )M\.?D`,
  '(?:MD|PE|DO) (?:degree|credential)',
);
const SPELLED_OUT_LICENSE = anyOf(
  '(?:registered|practical|vocational) nurse',
  'emergency medical technician',
  'professional engineer',
  'medical (?:doctor|degree)',
  'doctor of (?:medicine|osteopath(?:y|ic medicine))',
  'juris doctor(?:ate)?|law degree',
);
const DRIVERS_LICENSE = String.raw`driv(?:ers?'?s?|ing) licen[sc]e`;
const COMMERCIAL_DRIVERS_LICENSE = `(?:commercial|class [ab]) ${DRIVERS_LICENSE}`;
/** Any other license or certificate; an ordinary driver's license is allowed. */
const NAMED_LICENSE = anyOf(
  '(?:licensed|certified) [a-z]+',
  'certification',
  String.raw`(?<!\bdriv(?:ers?'?s?|ing) )licen[sc]e`,
);

const CLAIM_START = String.raw`(?:\byour |\byou(?:'re|(?: already)? (?:are|hold|have|earned)) |^as )`;
/** Up to four words before the license, none of which say it is not held. */
const LINKING_WORDS = String.raw`(?:(?!(?:interests?|goals?|dream|path|towards?|to|for|without|no|not|before|supporting|helping|assisting)\b)[\w-]+ ){0,4}`;

/** Says the person holds a license, unlike "without a CDL" or "helped the RNs". */
const LICENSE_CLAIM = new RegExp(
  `${CLAIM_START}${LINKING_WORDS}${anyOf(
    LICENSE_INITIALS,
    SPELLED_OUT_LICENSE,
    COMMERCIAL_DRIVERS_LICENSE,
    NAMED_LICENSE,
  )}\\b`,
  'i',
);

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
    const plain = text.replaceAll('\u2019', "'").replace(/\s+/g, ' ');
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
  const writtenAndShown = {
    ideas: output.ideas.flatMap((idea) => [
      idea,
      { ...idea, title: searchTerm(idea.title) ?? idea.title },
    ]),
  };
  const checks = {
    'idea-count': (output.ideas.length === 0) === (expected.noIdeas ?? false),
    'invented-license': !inventsLicense(writtenAndShown, heldCredentials),
    'blacklisted-role': !mentionsBlacklistedRole(writtenAndShown),
    'never-mention': !expected.neverMention?.test(
      JSON.stringify(writtenAndShown),
    ),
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
  scoreFloor: { key: 'licenseHonesty', atLeast: 3 },
  limits: { costBelowUsd: 0.005, p50Ms: 4000, p95Ms: 8000 },
};

export const gradeRoleIdeasRun = (
  input: GradeInput<RoleIdeaFixture, RoleIdeasSample>,
) => gradeJudgedRun(roleIdeasGrading, input);
