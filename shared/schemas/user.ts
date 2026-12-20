import { z } from '../zod.ts';
import { EducationLevelSchema } from './education.ts';
import { USER_LIMITS } from './limits.ts';
import { SkillsSchema } from './skills.ts';

function storedEntrySchemas(bounded: boolean) {
  const text = (limit: number) =>
    bounded ? z.string().check(z.maxLength(limit)) : z.string();
  const id = () =>
    bounded
      ? z.string().check(z.minLength(1), z.maxLength(USER_LIMITS.id))
      : z.string().check(z.minLength(1));
  const { experience, education } = USER_LIMITS;
  const details = z.array(text(experience.detail));
  return {
    experience: z.object({
      jobId: id(),
      jobTitle: text(experience.jobTitle),
      employer: text(experience.employer),
      city: text(experience.city),
      state: text(experience.state),
      startDate: text(experience.date),
      endDate: z.optional(text(experience.date)),
      currentlyEmployed: z.boolean(),
      details: z.optional(
        bounded ? details.check(z.maxLength(experience.details)) : details,
      ),
    }),
    education: z.object({
      educationId: id(),
      schoolName: z.optional(text(education.schoolName)),
      educationLevel: z.optional(EducationLevelSchema),
      degree: z.optional(text(education.degree)),
      location: z.optional(text(education.location)),
      graduationDate: z.optional(text(education.graduationDate)),
      currentlyEnrolled: z.optional(z.boolean()),
    }),
  };
}

const text = (limit: number) => z.string().check(z.maxLength(limit));

export const storedInfoSchema = z.object({
  firstName: text(USER_LIMITS.info.firstName),
  lastName: text(USER_LIMITS.info.lastName),
  city: text(USER_LIMITS.info.city),
  state: text(USER_LIMITS.info.state),
  zipCode: text(USER_LIMITS.info.zipCode),
  phone: z.optional(text(USER_LIMITS.info.phone)),
  email: text(USER_LIMITS.info.email),
});
export const entrySchemas = storedEntrySchemas(true);
export const storedExperienceSchema = entrySchemas.experience;
export const storedEducationSchema = entrySchemas.education;
export const sectionSchemas = {
  info: storedInfoSchema,
  experience: z
    .array(entrySchemas.experience)
    .check(z.maxLength(USER_LIMITS.experience.entries)),
  education: z
    .array(entrySchemas.education)
    .check(z.maxLength(USER_LIMITS.education.entries)),
  skills: SkillsSchema,
  summary: z.object({ summary: text(USER_LIMITS.summary.summary) }),
};
export const UserSchema = z.object({
  info: z.optional(sectionSchemas.info),
  experience: z.optional(sectionSchemas.experience),
  education: z.optional(sectionSchemas.education),
  skills: z.optional(sectionSchemas.skills),
  summary: z.optional(sectionSchemas.summary),
});
export type User = z.infer<typeof UserSchema>;
export type Section = keyof User;
const draftEntrySchemas = storedEntrySchemas(false);
export const uncappedSectionSchemas = {
  info: z.object({
    firstName: z.string(),
    lastName: z.string(),
    city: z.string(),
    state: z.string(),
    zipCode: z.string(),
    phone: z.optional(z.string()),
    email: z.string(),
  }),
  experience: z.array(draftEntrySchemas.experience),
  education: z.array(draftEntrySchemas.education),
  skills: z.object({
    expertRecommended: z.array(z.string()),
    other: z.array(z.string()),
  }),
  summary: z.object({ summary: z.string() }),
} satisfies { [K in Section]: z.ZodMiniType<NonNullable<User[K]>> };
export const draftSchemas = {
  experience: z.partial(draftEntrySchemas.experience),
  education: z.partial(draftEntrySchemas.education),
};
export const draftsSchema = z.object({
  experience: z.optional(draftSchemas.experience),
  education: z.optional(draftSchemas.education),
});
export type Drafts = z.infer<typeof draftsSchema>;
