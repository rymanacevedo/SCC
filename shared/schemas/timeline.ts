import { submittedSections } from '../resumeDiff.ts';
import { z } from '../zod.ts';
import { USER_LIMITS } from './limits.ts';
import {
  LARGEST_SECTION_STRUCTURE,
  SECTION_STRING_LENGTH,
  totalLength,
} from './section-size.ts';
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

export const saveVersionRequestSchema = z
  .extend(saveIdsSchema, {
    resume: UserSchema,
  })
  .check(
    z.refine(
      ({ baseVersionId, previousSaveId, supersededSaveIds, resume }) =>
        Boolean(
          baseVersionId || previousSaveId || supersededSaveIds?.length,
        ) || submittedSections(resume).length > 0,
      {
        message: 'A first Resume version needs at least one Section',
        path: ['resume'],
      },
    ),
  );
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

const resumeStringLength = totalLength([
  ...Object.values(SECTION_STRING_LENGTH),
  (USER_LIMITS.experience.entries + USER_LIMITS.education.entries) *
    USER_LIMITS.id,
]);

const largestResumeStructure: User = {
  ...LARGEST_SECTION_STRUCTURE,
  info: {
    firstName: '',
    lastName: '',
    city: '',
    state: '',
    zipCode: '',
    phone: '',
    email: '',
  },
  experience: LARGEST_SECTION_STRUCTURE.experience.map((entry) => ({
    jobId: '',
    ...entry,
  })),
  education: LARGEST_SECTION_STRUCTURE.education.map((entry) => ({
    educationId: '',
    ...entry,
  })),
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
