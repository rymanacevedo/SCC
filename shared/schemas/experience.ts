import { z } from '../zod.ts';
import { maxText, USER_LIMITS } from './limits.ts';

const limits = USER_LIMITS.experience;

export const DetailsSchema = z.array(z.string()).check(
  z.maxLength(limits.details, 'You can add up to six details.'),
  z.refine(
    (details) => details.every((detail) => detail.length <= limits.detail),
    `Each detail must be ${limits.detail} characters or fewer.`,
  ),
);

export const BaseExperienceSchema = z.object({
  jobId: z.string().check(z.minLength(1), z.maxLength(USER_LIMITS.id)),
  jobTitle: z
    .string()
    .check(
      z.minLength(1, 'Job Title is required.'),
      maxText('Job Title', limits.jobTitle),
    ),
  employer: z
    .string()
    .check(
      z.minLength(1, 'Employer is required.'),
      maxText('Employer', limits.employer),
    ),
  city: z
    .string()
    .check(z.minLength(1, 'City is required.'), maxText('City', limits.city)),
  state: z
    .string()
    .check(
      z.minLength(1, 'State is required.'),
      maxText('State', limits.state),
    ),
  startDate: z
    .pipe(
      z.string().check(z.minLength(1, 'Start date is required.')),
      z.transform((date) => new Date(date)),
    )
    .check(
      z.refine((date) => !Number.isNaN(date.getTime()), {
        message: 'Invalid start date format.',
      }),
      z.refine((date) => date <= new Date(), {
        message: 'Start date cannot be in the future.',
      }),
    ),
  endDate: z
    .optional(
      z.pipe(
        z.string(),
        z.transform((date) => (date ? new Date(date) : undefined)),
      ),
    )
    .check(
      z.refine((date) => !date || !Number.isNaN(date.getTime()), {
        message: 'Invalid end date format',
      }),
    ),
  currentlyEmployed: z.prefault(z.boolean(), false),
  details: z.optional(DetailsSchema),
});
