import { parseHttpsUrl } from '../https-url.ts';
import { textsIn } from '../text.ts';
import { z } from '../zod.ts';
import { USER_LIMITS } from './limits.ts';
import {
  LARGEST_SECTION_STRUCTURE,
  longest,
  SECTION_STRING_LENGTH,
  totalLength,
} from './section-size.ts';
import { skillsTotalCheck } from './skills.ts';
import { entrySchemas, sectionSchemas } from './user.ts';

export const COLORADO_AREAS = [
  'all-colorado',
  'denver-metro',
  'boulder-broomfield',
  'colorado-springs',
  'fort-collins-northern-co',
  'pueblo',
  'grand-junction',
] as const;
export type ColoradoArea = (typeof COLORADO_AREAS)[number];

export const WORK_MODES = ['any', 'remote', 'hybrid', 'onsite'] as const;
export type WorkMode = (typeof WORK_MODES)[number];

export const OPENING_WORK_MODES = [
  'remote',
  'hybrid',
  'telework',
  'onsite',
  'unknown',
] as const;
export type OpeningWorkMode = (typeof OPENING_WORK_MODES)[number];

export const JOB_PROVIDERS = ['jsearch', 'jooble', 'usajobs'] as const;
export type JobProvider = (typeof JOB_PROVIDERS)[number];

export const FIT_LEVELS = ['strong', 'good', 'stretch'] as const;
export type FitLevel = (typeof FIT_LEVELS)[number];

export const GAP_ACTION_SECTIONS = [
  'skills',
  'experience',
  'education',
  'summary',
] as const;
export type GapActionSection = (typeof GAP_ACTION_SECTIONS)[number];

export const TARGET_ROLE_MAX_LENGTH = 120;
export const JOB_MATCH_LIMITS = {
  matches: 8,
  whyItFits: 400,
  matchedSkills: 6,
  matchedSkill: 80,
  qualificationGaps: 4,
  qualificationGap: 240,
} as const;

/** Longest Opening facts, in code units. The Worker cuts text and drops a longer link. */
export const OPENING_LIMITS = {
  title: 200,
  employer: 200,
  location: 200,
  source: 100,
  compensation: 80,
  sourceUrl: 2_048,
} as const;

/** Trimmed free text in which blank means absent. */
export const optionalText = (maxLength: number) =>
  z.optional(
    z.pipe(
      z.string().check(z.trim(), z.maxLength(maxLength)),
      z.transform((text) => text || undefined),
    ),
  );

export const jobSearchResumeSchema = z
  .strictObject({
    experience: z.optional(
      z
        .array(
          z.strictObject(
            z.omit(entrySchemas.experience, { jobId: true }).shape,
          ),
        )
        .check(z.maxLength(USER_LIMITS.experience.entries)),
    ),
    education: z.optional(
      z
        .array(
          z.strictObject(
            z.omit(entrySchemas.education, { educationId: true }).shape,
          ),
        )
        .check(z.maxLength(USER_LIMITS.education.entries)),
    ),
    skills: z.optional(
      z.strictObject(sectionSchemas.skills.shape).check(skillsTotalCheck),
    ),
    summary: z.optional(z.strictObject(sectionSchemas.summary.shape)),
  })
  .check(
    z.refine(
      (resume) => textsIn(resume).some((text) => text.trim() !== ''),
      'Select at least one Section with content.',
    ),
  );
export type JobSearchResume = z.infer<typeof jobSearchResumeSchema>;

export const jobSearchRequestSchema = z.strictObject({
  area: z.enum(COLORADO_AREAS),
  workMode: z.enum(WORK_MODES),
  targetRole: optionalText(TARGET_ROLE_MAX_LENGTH),
  resume: jobSearchResumeSchema,
});
export type JobSearchRequest = z.infer<typeof jobSearchRequestSchema>;

export const jobSearchTexts = ({ targetRole, resume }: JobSearchRequest) =>
  textsIn([targetRole, resume]);

const { info: _info, ...matchedSectionLengths } = SECTION_STRING_LENGTH;
export const JOB_SEARCH_RESUME_STRING_LENGTH = totalLength(
  Object.values(matchedSectionLengths),
);

export const JOB_SEARCH_REQUEST_SIZE = {
  stringLength: TARGET_ROLE_MAX_LENGTH + JOB_SEARCH_RESUME_STRING_LENGTH,
  structureBytes: JSON.stringify({
    area: longest(COLORADO_AREAS),
    workMode: longest(WORK_MODES),
    targetRole: '',
    resume: LARGEST_SECTION_STRUCTURE,
  } satisfies JobSearchRequest).length,
} as const;

function matchFields(bounded: boolean) {
  const text = (limit: number) =>
    bounded ? z.string().check(z.maxLength(limit)) : z.string();
  const list = (limit: number, length: number) =>
    bounded
      ? z.array(text(length)).check(z.maxLength(limit))
      : z.array(text(length));
  const limits = JOB_MATCH_LIMITS;
  return {
    fitLevel: z
      .enum(FIT_LEVELS)
      .check(z.describe('How well the Resume fits this opening.')),
    whyItFits: text(limits.whyItFits).check(
      z.describe(
        `One or two plain second-person sentences grounded in the Resume, at most ${limits.whyItFits} characters.`,
      ),
    ),
    matchedSkills: list(limits.matchedSkills, limits.matchedSkill).check(
      z.describe(
        `Up to ${limits.matchedSkills} skills the Resume states and the opening uses, each at most ${limits.matchedSkill} characters.`,
      ),
    ),
    qualificationGaps: list(
      limits.qualificationGaps,
      limits.qualificationGap,
    ).check(
      z.describe(
        `Up to ${limits.qualificationGaps} requirements the opening states and the Resume does not show, each at most ${limits.qualificationGap} characters. Empty when none are stated.`,
      ),
    ),
  };
}

function jobMatchAnalysisSchema(bounded = false) {
  const matches = z.array(
    z.object({
      candidateId: z
        .string()
        .check(z.describe('The candidateId of one supplied opening.')),
      ...matchFields(bounded),
      gapActionSection: z
        .nullable(z.enum(GAP_ACTION_SECTIONS))
        .check(
          z.describe(
            'The Resume section where the user may add evidence they already have for a gap, or null.',
          ),
        ),
    }),
  );
  return z.object({
    matches: bounded
      ? matches.check(z.maxLength(JOB_MATCH_LIMITS.matches))
      : matches,
  });
}

export const JobMatchAnalysisSchema = jobMatchAnalysisSchema();
export const BoundedJobMatchAnalysisSchema = jobMatchAnalysisSchema(true);
export type JobMatchAnalysis = z.infer<typeof JobMatchAnalysisSchema>;

const httpsUrlSchema = z
  .url({ protocol: /^https$/ })
  .check(z.refine((url) => parseHttpsUrl(url) !== undefined));

const openingText = (field: keyof typeof OPENING_LIMITS) =>
  z.string().check(z.maxLength(OPENING_LIMITS[field]));

export const openingSchema = z.object({
  id: z.string().check(z.minLength(1), z.maxLength(32)),
  title: openingText('title'),
  employer: openingText('employer'),
  location: openingText('location'),
  workMode: z.enum(OPENING_WORK_MODES),
  provider: z.enum(JOB_PROVIDERS),
  source: openingText('source'),
  sourceUrl: httpsUrlSchema.check(z.maxLength(OPENING_LIMITS.sourceUrl)),
  urlType: z.enum(['direct_employer', 'vendor_redirect']),
  fairChance: z.enum(['verified', 'unknown']),
  compensation: z.optional(openingText('compensation')),
  postedAt: z.optional(z.iso.datetime()),
  closesAt: z.optional(z.iso.datetime()),
});
export type Opening = z.infer<typeof openingSchema>;

export const matchedOpeningSchema = z.extend(openingSchema, {
  match: z.object({
    ...matchFields(true),
    gapActionSection: z.optional(z.enum(GAP_ACTION_SECTIONS)),
  }),
});
export type MatchedOpening = z.infer<typeof matchedOpeningSchema>;

export const attributionSchema = z.object({
  provider: z.enum(JOB_PROVIDERS),
  label: z.string(),
  url: httpsUrlSchema,
});
export type Attribution = z.infer<typeof attributionSchema>;

export const jobSearchResponseSchema = z.object({
  searchedAt: z.iso.datetime(),
  partialSources: z.boolean(),
  attributions: z.array(attributionSchema),
  results: z
    .array(matchedOpeningSchema)
    .check(z.maxLength(JOB_MATCH_LIMITS.matches)),
});
export type JobSearchResponse = z.infer<typeof jobSearchResponseSchema>;
