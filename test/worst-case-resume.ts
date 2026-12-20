import type { User } from '../shared/schemas/user.ts';

// The largest User the caps allow, written out from the spec's numbers rather
// than from the limits module so tests can disagree with the code.
export function worstCaseResume(character = 'x'): User {
  const text = (length: number) => character.repeat(length);
  return {
    info: {
      firstName: text(100),
      lastName: text(100),
      city: text(100),
      state: text(50),
      zipCode: text(20),
      phone: text(30),
      email: text(254),
    },
    experience: Array.from({ length: 15 }, () => ({
      jobId: text(64),
      jobTitle: text(150),
      employer: text(150),
      city: text(100),
      state: text(50),
      startDate: text(40),
      endDate: text(40),
      currentlyEmployed: false,
      details: Array.from({ length: 6 }, () => text(400)),
    })),
    education: Array.from({ length: 3 }, () => ({
      educationId: text(64),
      schoolName: text(150),
      educationLevel: 'Some College' as const,
      degree: text(150),
      location: text(150),
      graduationDate: text(20),
      currentlyEnrolled: false,
    })),
    skills: {
      expertRecommended: Array.from({ length: 3 }, () => text(100)),
      other: Array.from({ length: 3 }, () => text(100)),
    },
    summary: { summary: text(2000) },
  };
}

// JSON may escape every UTF-16 code unit of a string value as six ASCII bytes.
export function escapedJson(value: unknown): string {
  if (typeof value === 'string')
    return `"${Array.from(
      { length: value.length },
      (_, index) =>
        `\\u${value.charCodeAt(index).toString(16).padStart(4, '0')}`,
    ).join('')}"`;
  if (Array.isArray(value)) return `[${value.map(escapedJson).join(',')}]`;
  if (value && typeof value === 'object')
    return `{${Object.entries(value)
      .map(([key, entry]) => `${JSON.stringify(key)}:${escapedJson(entry)}`)
      .join(',')}}`;
  return JSON.stringify(value);
}
