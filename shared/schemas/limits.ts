import { z } from '../zod.ts';

// The single source of truth for how large a User may be. Builder validation,
// the stored User and the Worker's save-request Body limit all derive from it,
// so every Resume the Builder accepts is saveable.
export const USER_LIMITS = {
  id: 64,
  info: {
    firstName: 100,
    lastName: 100,
    city: 100,
    state: 50,
    zipCode: 20,
    phone: 30,
    email: 254,
  },
  experience: {
    entries: 15,
    jobTitle: 150,
    employer: 150,
    city: 100,
    state: 50,
    date: 40,
    details: 6,
    detail: 400,
  },
  education: {
    entries: 3,
    schoolName: 150,
    degree: 150,
    location: 150,
    graduationDate: 20,
  },
  skills: { total: 6, skill: 100 },
  summary: { summary: 2_000 },
} as const;

export function maxText(label: string, limit: number) {
  return z.maxLength(limit, `${label} must be ${limit} characters or fewer.`);
}
