import { z } from '../zod.ts';
import { educationLevels } from './education.ts';
import { USER_LIMITS } from './limits.ts';
import type { User } from './user.ts';

export const SIGN_IN_EMAIL_MAX_LENGTH = 254;

// Canonical form of a Sign-in email: surrounding whitespace and letter case
// never distinguish two owners, but `+` subaddresses and dots do.
export const signInEmailSchema = z.pipe(
  z.pipe(
    z.string(),
    z.transform((email) => email.trim().toLowerCase()),
  ),
  z.email('Invalid email address').check(z.maxLength(SIGN_IN_EMAIL_MAX_LENGTH)),
);

export const TIMELINE_ID_MAX_LENGTH = 64;
export const timelineIdSchema = z
  .string()
  .check(z.minLength(1), z.maxLength(TIMELINE_ID_MAX_LENGTH));

export const saveIdsSchema = z.object({
  saveId: timelineIdSchema,
  previousSaveId: z.optional(timelineIdSchema),
  baseVersionId: z.optional(timelineIdSchema),
});
export type SaveIds = z.infer<typeof saveIdsSchema>;

const { id, info, experience, education, skills, summary } = USER_LIMITS;
const longestEducationLevel = educationLevels.reduce((longest, level) =>
  level.length > longest.length ? level : longest,
);
const total = (lengths: number[]) =>
  lengths.reduce((sum, length) => sum + length, 0);

const resumeStringLength = total([
  ...Object.values(info),
  experience.entries *
    total([
      id,
      experience.jobTitle,
      experience.employer,
      experience.city,
      experience.state,
      2 * experience.date,
      experience.details * experience.detail,
    ]),
  education.entries *
    total([
      id,
      education.schoolName,
      longestEducationLevel.length,
      education.degree,
      education.location,
      education.graduationDate,
    ]),
  skills.total * skills.skill,
  summary.summary,
]);

// Every key, delimiter and boolean of the largest Resume, with its strings
// emptied; typed as a User so a new field cannot be left out of the count.
const largestResumeStructure: User = {
  info: {
    firstName: '',
    lastName: '',
    city: '',
    state: '',
    zipCode: '',
    phone: '',
    email: '',
  },
  experience: Array.from({ length: experience.entries }, () => ({
    jobId: '',
    jobTitle: '',
    employer: '',
    city: '',
    state: '',
    startDate: '',
    endDate: '',
    currentlyEmployed: false,
    details: Array.from({ length: experience.details }, () => ''),
  })),
  education: Array.from({ length: education.entries }, () => ({
    educationId: '',
    schoolName: '',
    educationLevel: longestEducationLevel,
    degree: '',
    location: '',
    graduationDate: '',
    currentlyEnrolled: false,
  })),
  skills: {
    expertRecommended: Array.from({ length: skills.total }, () => ''),
    other: [],
  },
  summary: { summary: '' },
};

// What a save request can hold, in the two terms a Body limit is derived from
// (Worker ADR-0004): UTF-16 code units across every capped string, and the
// bytes of JSON structure around them.
export const SAVE_REQUEST_SIZE = {
  stringLength: resumeStringLength + 3 * TIMELINE_ID_MAX_LENGTH,
  structureBytes: JSON.stringify(largestResumeStructure).length,
} as const;
