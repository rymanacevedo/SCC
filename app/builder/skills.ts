import { USER_LIMITS } from '../../shared/schemas/limits.ts';
import {
  SkillListSchema,
  skillsTotalCheck,
} from '../../shared/schemas/skills.ts';
import { z } from '../../shared/zod.ts';
import { filledStrings } from './form.ts';
export const MAX_SKILLS = USER_LIMITS.skills.total;
export const skillsFormSchema = z
  .object({
    expertRecommended: z.pipe(filledStrings(), SkillListSchema),
    other: z.pipe(filledStrings(), SkillListSchema),
  })
  .check(skillsTotalCheck);
