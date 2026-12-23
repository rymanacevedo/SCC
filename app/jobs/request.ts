import { submittedSections } from '../../shared/resumeDiff.ts';
import {
  TARGET_ROLE_MAX_LENGTH,
  type ColoradoArea,
  type JobSearchRequest,
  type JobSearchResume,
  jobSearchRequestSchema,
  type WorkMode,
} from '../../shared/schemas/jobs.ts';
import { fitSearchTerm, searchTerm } from '../../shared/search-term.ts';
import type { User } from '../user.ts';

export type MatchSection = keyof JobSearchResume;

export interface JobSearchPreferences {
  area: ColoradoArea;
  workMode: WorkMode;
  targetRole: string;
}

export const MATCH_SECTIONS = [
  'experience',
  'skills',
  'education',
  'summary',
] as const satisfies readonly MatchSection[];

const isMatchSection = (value: unknown): value is MatchSection =>
  MATCH_SECTIONS.some((section) => section === value);

export function matchableSections(user: User): MatchSection[] {
  const submitted = submittedSections(user);
  return MATCH_SECTIONS.filter((section) => submitted.includes(section));
}

const sectionContent: {
  [K in MatchSection]-?: (user: User) => JobSearchResume[K];
} = {
  experience: ({ experience }) =>
    experience?.map(({ jobId: _jobId, ...entry }) => entry),
  skills: ({ skills }) => skills,
  education: ({ education }) =>
    education?.map(({ educationId: _educationId, ...entry }) => entry),
  summary: ({ summary }) => summary,
};

/**
 * The role the chosen Sections suggest: the current job title, then other job
 * titles, skills and degrees. It is already in the form job boards are sent.
 */
export function suggestedRole(user: User, sections: readonly MatchSection[]) {
  const chosen = <K extends MatchSection>(section: K) =>
    sections.includes(section) ? user[section] : undefined;
  const experience = chosen('experience') ?? [];
  const skills = chosen('skills');
  const term = [
    ...experience.filter(({ currentlyEmployed }) => currentlyEmployed),
    ...experience,
  ]
    .map(({ jobTitle }) => jobTitle)
    .concat(
      skills?.expertRecommended ?? [],
      skills?.other ?? [],
      (chosen('education') ?? []).map(({ degree }) => degree ?? ''),
    )
    .map(searchTerm)
    .find(Boolean);
  return fitSearchTerm(term ?? '', TARGET_ROLE_MAX_LENGTH);
}

export type BuiltJobSearch =
  | { ok: true; request: JobSearchRequest }
  | { ok: false; overLimit?: MatchSection };

export function buildJobSearch(
  user: User,
  preferences: JobSearchPreferences,
  sections: readonly MatchSection[],
): BuiltJobSearch {
  const parsed = jobSearchRequestSchema.safeParse({
    ...preferences,
    resume: Object.fromEntries(
      sections.map((section) => [section, sectionContent[section](user)]),
    ),
  });
  if (parsed.success) return { ok: true, request: parsed.data };
  const overLimit = parsed.error.issues
    .map(({ path }) => path[1])
    .find(isMatchSection);
  return { ok: false, overLimit };
}
