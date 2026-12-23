import { searchTerm } from '../search-term.ts';
import { textsIn } from '../text.ts';
import { z } from '../zod.ts';
import {
  JOB_SEARCH_RESUME_STRING_LENGTH,
  jobSearchResumeSchema,
  optionalText,
  TARGET_ROLE_MAX_LENGTH,
} from './jobs.ts';
import { LARGEST_SECTION_STRUCTURE } from './section-size.ts';

export const ROLE_IDEA_INTERESTS_MAX_LENGTH = 200;
export const ROLE_IDEA_LIMITS = {
  minIdeas: 3,
  maxIdeas: 5,
  title: TARGET_ROLE_MAX_LENGTH,
  whyItTransfers: 240,
} as const;

export const roleIdeasRequestSchema = z.strictObject({
  interests: optionalText(ROLE_IDEA_INTERESTS_MAX_LENGTH),
  resume: jobSearchResumeSchema,
});
export type RoleIdeasRequest = z.infer<typeof roleIdeasRequestSchema>;

export const roleIdeasTexts = ({ interests, resume }: RoleIdeasRequest) =>
  textsIn([interests, resume]);

export const ROLE_IDEAS_REQUEST_SIZE = {
  stringLength:
    ROLE_IDEA_INTERESTS_MAX_LENGTH + JOB_SEARCH_RESUME_STRING_LENGTH,
  structureBytes: JSON.stringify({
    interests: '',
    resume: LARGEST_SECTION_STRUCTURE,
  } satisfies RoleIdeasRequest).length,
} as const;

function roleIdeasSchema(bounded = false) {
  const limits = ROLE_IDEA_LIMITS;
  const title = z.string();
  const whyItTransfers = z.string();
  const ideas = z.array(
    z.object({
      title: (bounded
        ? title.check(
            z.maxLength(limits.title),
            z.refine((text) => searchTerm(text) !== undefined),
          )
        : title
      ).check(
        z.describe(
          `A common, searchable job title, at most ${limits.title} characters.`,
        ),
      ),
      whyItTransfers: (bounded
        ? whyItTransfers.check(
            z.maxLength(limits.whyItTransfers),
            z.refine((text) => text.trim() !== ''),
          )
        : whyItTransfers
      ).check(
        z.describe(
          `One plain second-person sentence grounded in the Resume, at most ${limits.whyItTransfers} characters.`,
        ),
      ),
    }),
  );
  return z.object({
    ideas: bounded
      ? ideas.check(
          z.maxLength(limits.maxIdeas),
          // None at all is the answer to a Resume with only blacklisted content.
          z.refine(({ length }) => length === 0 || length >= limits.minIdeas),
        )
      : ideas,
  });
}

export const RoleIdeasSchema = roleIdeasSchema();
export const BoundedRoleIdeasSchema = roleIdeasSchema(true);
export type RoleIdeas = z.infer<typeof RoleIdeasSchema>;
export type RoleIdea = RoleIdeas['ideas'][number];
