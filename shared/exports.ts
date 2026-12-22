import { z } from './zod.ts';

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
});
export type ExportReport = z.infer<typeof exportSchema>;
