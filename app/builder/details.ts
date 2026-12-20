import { DetailsSchema } from '../../shared/schemas/experience.ts';
import { USER_LIMITS } from '../../shared/schemas/limits.ts';
import { z } from '../../shared/zod.ts';
import { filledStrings } from './form.ts';
export const MAX_DETAILS = USER_LIMITS.experience.details;
export const detailsFormSchema = z.object({
  jobId: z.string().check(z.minLength(1)),
  details: z.pipe(filledStrings(), DetailsSchema),
});
