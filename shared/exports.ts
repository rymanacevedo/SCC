import { z } from './zod.ts';

export const MIN_COMPLETION_MINUTES = 1;
export const MAX_COMPLETION_MINUTES = 480;

export function isValidDurationMinutes(value: unknown): value is number {
  return (
    typeof value === 'number' &&
    Number.isInteger(value) &&
    value >= MIN_COMPLETION_MINUTES &&
    value <= MAX_COMPLETION_MINUTES
  );
}

const fingerprint = z.string().check(z.regex(/^[0-9a-f]{64}$/));
const section = z.optional(fingerprint);
export const exportSchema = z.strictObject({
  visitor: fingerprint,
  format: z.enum(['pdf', 'docx']),
  sections: z
    .strictObject({
      info: section,
      experience: section,
      education: section,
      skills: section,
      summary: section,
    })
    .check(z.refine((value) => Object.keys(value).length > 0)),
  durationMinutes: z.optional(
    z
      .int()
      .check(
        z.minimum(MIN_COMPLETION_MINUTES),
        z.maximum(MAX_COMPLETION_MINUTES),
      ),
  ),
});
export type ExportReport = z.infer<typeof exportSchema>;
