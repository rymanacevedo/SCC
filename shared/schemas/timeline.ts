import { z } from '../zod.ts';
import { educationLevels } from './education.ts';
import { USER_LIMITS } from './limits.ts';
import { type User, UserSchema } from './user.ts';

export const SIGN_IN_EMAIL_MAX_LENGTH = 254;

export const signInEmailSchema = z.pipe(
  z.pipe(
    z.string(),
    z.transform((email) => email.trim().toLowerCase()),
  ),
  z.email('Invalid email address').check(z.maxLength(SIGN_IN_EMAIL_MAX_LENGTH)),
);

export const SESSION_IDLE_MS = 80 * 60_000;
export const SESSION_IDLE_WARNING_MS = 78 * 60_000;

export const TIMELINE_ID_MAX_LENGTH = 64;
export const timelineIdSchema = z
  .string()
  .check(z.minLength(1), z.maxLength(TIMELINE_ID_MAX_LENGTH));

export const SUPERSEDED_SAVE_ID_LIMIT = 8;
export const saveIdsSchema = z.object({
  saveId: timelineIdSchema,
  previousSaveId: z.optional(timelineIdSchema),
  supersededSaveIds: z.optional(
    z.array(timelineIdSchema).check(z.maxLength(SUPERSEDED_SAVE_ID_LIMIT)),
  ),
  baseVersionId: z.optional(timelineIdSchema),
});
export type SaveIds = z.infer<typeof saveIdsSchema>;

export const saveVersionRequestSchema = z.extend(saveIdsSchema, {
  resume: UserSchema,
});
export type SaveVersionRequest = z.infer<typeof saveVersionRequestSchema>;

export const VERIFICATION_CODE_LENGTH = 6;
const VERIFICATION_CODE_INPUT_MAX_LENGTH = 32;

export function normalizeVerificationCode(input: string) {
  return input.replace(/[\s-]/g, '');
}

export const verificationCodeSchema = z.pipe(
  z.pipe(
    z.string().check(z.maxLength(VERIFICATION_CODE_INPUT_MAX_LENGTH)),
    z.transform(normalizeVerificationCode),
  ),
  z.string().check(z.regex(/^\d{6}$/, 'Enter the 6-digit code')),
);

export const requestCodeRequestSchema = z.object({ email: signInEmailSchema });
export const verifyCodeRequestSchema = z.object({
  email: signInEmailSchema,
  challengeId: timelineIdSchema,
  code: verificationCodeSchema,
});
export const cancelCodeRequestSchema = z.object({
  email: signInEmailSchema,
  challengeId: timelineIdSchema,
});

export const RESEND_COOLDOWN_SECONDS = 60;

export const OWNER_HEADER = 'X-SCC-Owner';
export const ownerTagSchema = z.string().check(z.regex(/^[a-f0-9]{64}$/));

export const AUTH_REFUSALS = {
  ownerChanged: 'owner-changed',
  cooldown: 'cooldown',
  addressLimit: 'address-limit',
  busy: 'busy',
  checkUnavailable: 'check-unavailable',
  suppressed: 'suppressed',
} as const;

export const AUTH_REQUEST_STRING_LENGTH =
  SIGN_IN_EMAIL_MAX_LENGTH +
  TIMELINE_ID_MAX_LENGTH +
  VERIFICATION_CODE_INPUT_MAX_LENGTH;

export const resumeVersionSchema = z.object({
  id: timelineIdSchema,
  createdAt: z.iso.datetime(),
  description: z.string(),
});
export type ResumeVersion = z.infer<typeof resumeVersionSchema>;

export const requestCodeResponseSchema = z.object({
  challengeId: timelineIdSchema,
});
export const verifyCodeResponseSchema = z.object({
  latest: z.nullable(resumeVersionSchema),
  owner: ownerTagSchema,
});
export const signOutRequestSchema = z.object({});
const acknowledgedSchema = z.object({ ok: z.literal(true) });
export const cancelCodeResponseSchema = acknowledgedSchema;
export const signOutResponseSchema = acknowledgedSchema;
export const deleteTimelineResponseSchema = acknowledgedSchema;
export const deleteVersionResponseSchema = z.object({
  latest: resumeVersionSchema,
});
export const saveVersionResponseSchema = z.object({
  latest: resumeVersionSchema,
});
export const saveConflictResponseSchema = z.object({
  latest: z.nullable(resumeVersionSchema),
});

export const timelineResponseSchema = z.object({
  versions: z.array(resumeVersionSchema),
});
export type TimelineResponse = z.infer<typeof timelineResponseSchema>;
export const resumeSnapshotResponseSchema = z.object({
  version: resumeVersionSchema,
  resume: UserSchema,
});
export type ResumeSnapshot = z.infer<typeof resumeSnapshotResponseSchema>;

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

export const SAVE_REQUEST_SIZE = {
  stringLength:
    resumeStringLength +
    (3 + SUPERSEDED_SAVE_ID_LIMIT) * TIMELINE_ID_MAX_LENGTH,
  structureBytes:
    JSON.stringify(largestResumeStructure).length +
    JSON.stringify(Array.from({ length: SUPERSEDED_SAVE_ID_LIMIT }, () => ''))
      .length,
} as const;
