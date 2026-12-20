import type { Section, User } from './schemas/user.ts';

export type ResumeDiff =
  | { empty: true }
  | { empty: false; description: string };

export const SECTION_LABELS: Record<Section, string> = {
  info: 'Info',
  experience: 'Experience',
  education: 'Education',
  skills: 'Skills',
  summary: 'Summary',
};
const CHANGES = ['Added', 'Updated', 'Removed'] as const;
type Change = (typeof CHANGES)[number];

export const FIRST_VERSION_DESCRIPTION = 'First version';

// Key order and absent optional answers are storage detail, not Resume content.
function canonical(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(canonical);
  if (value === null || typeof value !== 'object') return value;
  return Object.fromEntries(
    Object.entries(value)
      .filter(([, entry]) => entry !== undefined)
      .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
      .map(([key, entry]) => [key, canonical(entry)]),
  );
}

function hasContent(value: unknown): boolean {
  if (typeof value === 'string') return value !== '';
  if (Array.isArray(value)) return value.length > 0;
  if (value === null || typeof value !== 'object') return false;
  return Object.values(value).some(hasContent);
}

export function submittedSections(user: User): Section[] {
  return (Object.keys(SECTION_LABELS) as Section[]).filter((section) =>
    hasContent(user[section]),
  );
}

export function resumeContent(user: User): string {
  return JSON.stringify(
    submittedSections(user).map((section) => [
      section,
      canonical(user[section]),
    ]),
  );
}

function sectionChange(previous: unknown, next: unknown): Change | undefined {
  const had = hasContent(previous);
  const has = hasContent(next);
  if (!had) return has ? 'Added' : undefined;
  if (!has) return 'Removed';
  if (JSON.stringify(canonical(previous)) === JSON.stringify(canonical(next)))
    return undefined;
  if (Array.isArray(previous) && Array.isArray(next)) {
    if (next.length > previous.length) return 'Added';
    if (next.length < previous.length) return 'Removed';
  }
  return 'Updated';
}

function list(labels: string[]) {
  if (labels.length < 2) return labels.join('');
  return `${labels.slice(0, -1).join(', ')} and ${labels.at(-1)}`;
}

// Compares two Resume snapshots. `previous` is undefined for an owner's first
// Resume version. The description names Sections only, never their content.
export function diffResume(previous: User | undefined, next: User): ResumeDiff {
  if (!previous)
    return { empty: false, description: FIRST_VERSION_DESCRIPTION };
  const changed: Record<Change, string[]> = {
    Added: [],
    Updated: [],
    Removed: [],
  };
  for (const section of Object.keys(SECTION_LABELS) as Section[]) {
    const change = sectionChange(previous[section], next[section]);
    if (change) changed[change].push(SECTION_LABELS[section]);
  }
  const clauses = CHANGES.filter((change) => changed[change].length > 0).map(
    (change, index) =>
      `${index === 0 ? change : change.toLowerCase()} ${list(changed[change])}`,
  );
  if (clauses.length === 0) return { empty: true };
  return { empty: false, description: clauses.join('; ') };
}
