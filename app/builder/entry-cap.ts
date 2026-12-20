import { USER_LIMITS } from '../../shared/schemas/limits.ts';
import { z } from '../../shared/zod.ts';
import { type Drafts, type Envelope, entryId } from '../user.ts';

export const ENTRY_CAP_ERRORS = {
  experience: `You can add up to ${USER_LIMITS.experience.entries} jobs.`,
  education: 'You can add up to three schools.',
} as const satisfies Record<keyof Drafts, string>;

// Reports a full Section as a Form error unless the submission edits an entry
// the User already holds.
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
