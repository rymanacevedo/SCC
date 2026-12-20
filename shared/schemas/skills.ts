import { z } from '../zod.ts';
import { USER_LIMITS } from './limits.ts';

const limits = USER_LIMITS.skills;

export const SkillListSchema = z
  .array(z.string())
  .check(
    z.refine(
      (skills) => skills.every((skill) => skill.length <= limits.skill),
      `Each skill must be ${limits.skill} characters or fewer.`,
    ),
  );

export const skillsTotalCheck = z.refine<{
  expertRecommended: string[];
  other: string[];
}>(
  (skills) =>
    skills.expertRecommended.length + skills.other.length <= limits.total,
  { path: ['other'], message: 'You can add up to six skills.' },
);

export const SkillsSchema = z
  .object({ expertRecommended: SkillListSchema, other: SkillListSchema })
  .check(skillsTotalCheck);
