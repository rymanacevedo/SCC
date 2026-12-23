import { z } from '../zod.ts';

export const GENERATED_OUTPUT_LIMITS = { items: 50, length: 2_000 } as const;

function outputCaps(bounded: boolean) {
  const { items, length } = GENERATED_OUTPUT_LIMITS;
  return {
    text: <S extends z.ZodMiniString>(schema: S) =>
      bounded ? schema.check(z.maxLength(length)) : schema,
    list: <S extends z.ZodMiniArray>(schema: S) =>
      bounded ? schema.check(z.maxLength(items)) : schema,
  };
}

function suggestionsSchema(kind: 'skills' | 'experience', bounded = false) {
  const { text, list } = outputCaps(bounded);
  return z.object({
    expertRecommended: list(z.array(text(z.string()))).check(
      z.describe(
        kind === 'skills'
          ? 'Five most relevant transferable soft skills, one per label, up to four words each.'
          : `The top 5 ${kind} necessary for the job.`,
      ),
    ),
    other: list(
      z.array(
        text(z.string()).check(
          z.describe(
            kind === 'skills'
              ? 'An additional distinct soft skill, up to four words. Return five alternatives.'
              : `The other ${kind} necessary for the job.`,
          ),
        ),
      ),
    ),
  });
}

function summarySchema(bounded = false) {
  const { text, list } = outputCaps(bounded);
  return list(
    z.array(
      z.object({
        title: text(z.string()).check(
          z.describe(
            'A short transferable strength heading that frames the summary arc (e.g., Communication, Reliability, Organization).',
          ),
        ),
        text: text(z.string()).check(
          z.describe(
            'A cohesive 2–3 sentence transferable Professional Summary arc in implied first person: open with broad transferable positioning, highlight grounded value or impact drawn only from supplied experience (citing years, scale, or metrics only when supplied), and convey transferable focus areas for how this helps teams, customers, or operations. Use a conservative 2-sentence draft for sparse title-only inputs. Omit personal pronouns, specific past job titles, employers, duty lists, tools, buzzwords, and unsupported claims.',
          ),
        ),
      }),
    ),
  ).check(
    z.describe(
      'Aim for three distinct standalone Summary Suggestions grounded only in the supplied experience, or one to two when evidence cannot support three.',
    ),
  );
}

export const SkillsSchema = suggestionsSchema('skills');
export const ExperienceSchema = suggestionsSchema('experience');
export const SummarySchema = summarySchema();

export const BoundedSkillsSchema = suggestionsSchema('skills', true);
export const BoundedExperienceSchema = suggestionsSchema('experience', true);
export const BoundedSummarySchema = summarySchema(true);

export const MAX_PROMPT_LENGTH = 50_000;

export const generationRequestSchema = z.object({
  prompt: z.string().check(z.minLength(1), z.maxLength(MAX_PROMPT_LENGTH)),
});
export const summaryRequestSchema = z.extend(generationRequestSchema, {
  previous: z.optional(BoundedSummarySchema),
});
export type SummaryRequest = z.infer<typeof summaryRequestSchema>;
export type GenerationRequest = z.infer<typeof generationRequestSchema>;
