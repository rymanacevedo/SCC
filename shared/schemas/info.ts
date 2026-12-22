import { isStoredPhone, normalizePhone } from '../phone.ts';
import { z } from '../zod.ts';
import { maxText, USER_LIMITS } from './limits.ts';

const limits = USER_LIMITS.info;

export const PersonalInfoSchema = z.object({
  firstName: z
    .string()
    .check(
      z.minLength(1, 'First name is required'),
      maxText('First name', limits.firstName),
    ),
  lastName: z
    .string()
    .check(
      z.minLength(1, 'Last name is required'),
      maxText('Last name', limits.lastName),
    ),
  city: z
    .string()
    .check(z.minLength(1, 'City is required'), maxText('City', limits.city)),
  state: z
    .string()
    .check(z.minLength(2, 'State is required'), maxText('State', limits.state)),
  zipCode: z.string().check(z.regex(/^\d{5}(-\d{4})?$/, 'Invalid ZIP code')),
  phone: z
    .pipe(
      z.optional(z.string()),
      z.transform((val) => (val === undefined ? val : normalizePhone(val))),
    )
    .check(
      z.refine((val) => !val || isStoredPhone(val), {
        message: 'Phone number must be 10 digits',
      }),
    ),
  email: z.email('Invalid email address').check(maxText('Email', limits.email)),
});
