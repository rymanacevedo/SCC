import { SECTION_LABELS } from '../../shared/resumeDiff.ts';
import { USER_LIMITS } from '../../shared/schemas/limits.ts';
import { sectionSchemas } from '../../shared/schemas/user.ts';
import { z } from '../../shared/zod.ts';
import {
  type Drafts,
  type Envelope,
  entryId,
  type Section,
  type User,
} from '../user.ts';

export const ENTRY_CAP_ERRORS = {
  experience: `You can add up to ${USER_LIMITS.experience.entries} jobs.`,
  education: 'You can add up to three schools.',
} as const satisfies Record<keyof Drafts, string>;

export const sectionLimitError = (section: Section) =>
  `Some of your ${SECTION_LABELS[section]} answers are over the limit. Edit ${SECTION_LABELS[section]} to fix them.`;

export function resumeLimitErrors(user: User): string[] {
  return (Object.keys(SECTION_LABELS) as Section[]).flatMap((section) => {
    const value = user[section];
    if (value === undefined || sectionSchemas[section].safeParse(value).success)
      return [];
    return (section === 'experience' || section === 'education') &&
      Array.isArray(value) &&
      value.length > USER_LIMITS[section].entries
      ? [ENTRY_CAP_ERRORS[section]]
      : [sectionLimitError(section)];
  });
}

export function withEntryCap<T extends z.ZodMiniType>(
  schema: T,
  section: keyof Drafts,
  envelope: Envelope,
  id: string | null | undefined,
) {
  const entries = envelope.user[section] ?? [];
  return schema.check(
    z.superRefine((_value, ctx) => {
      if (
        entries.length >= USER_LIMITS[section].entries &&
        !entries.some((entry) => entryId(entry) === id)
      )
        ctx.addIssue({
          code: 'custom',
          path: [],
          message: ENTRY_CAP_ERRORS[section],
        });
    }),
  );
}
