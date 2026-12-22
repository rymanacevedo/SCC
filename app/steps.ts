import { findEducationEntry } from './education.ts';
import type { Drafts, Section, User } from './user.ts';

type Prerequisite = Section | 'experienceDraft' | 'educationDraft';
export interface Step {
  id: string;
  path: string;
  section: Section | null;
  label: string;
  prerequisites: readonly Prerequisite[];
}
export const steps = [
  {
    id: 'info',
    path: '/info',
    section: 'info',
    label: 'Info',
    prerequisites: [],
  },
  {
    id: 'experience',
    path: '/experience',
    section: 'experience',
    label: 'Experience',
    prerequisites: ['info'],
  },
  {
    id: 'experience-entry',
    path: '/experience-entry',
    section: 'experience',
    label: 'Experience details',
    prerequisites: ['info', 'experienceDraft'],
  },
  {
    id: 'experience-summary',
    path: '/experience-summary',
    section: 'experience',
    label: 'Experience entries',
    prerequisites: ['info', 'experience'],
  },
  {
    id: 'education-level',
    path: '/education-level',
    section: 'education',
    label: 'Education level',
    prerequisites: ['info', 'experience'],
  },
  {
    id: 'education',
    path: '/education',
    section: 'education',
    label: 'Education',
    prerequisites: ['info', 'experience', 'educationDraft'],
  },
  {
    id: 'education-entry',
    path: '/education-entry',
    section: 'education',
    label: 'Education details',
    prerequisites: ['info', 'experience', 'educationDraft'],
  },
  {
    id: 'education-summary',
    path: '/education-summary',
    section: 'education',
    label: 'Education entries',
    prerequisites: ['info', 'experience', 'education'],
  },
  {
    id: 'skills',
    path: '/skills',
    section: 'skills',
    label: 'Skills',
    prerequisites: ['info', 'experience', 'education'],
  },
  {
    id: 'summary',
    path: '/summary',
    section: 'summary',
    label: 'Summary',
    prerequisites: ['info', 'experience', 'education', 'skills'],
  },
  {
    id: 'finish-up',
    path: '/finish-up',
    section: null,
    label: 'Finish up',
    prerequisites: ['info', 'experience', 'education', 'skills', 'summary'],
  },
  {
    id: 'resume',
    path: '/resume',
    section: null,
    label: 'Preview',
    prerequisites: ['info', 'experience', 'education', 'skills', 'summary'],
  },
] as const satisfies readonly Step[];
export type StepId = (typeof steps)[number]['id'];
function hasInvalidReturnChar(value: string): boolean {
  for (let i = 0; i < value.length; i += 1) {
    const code = value.charCodeAt(i);
    if (code === 92 || code <= 32) return true;
  }
  return false;
}

export function validatedReturnUrl(url: URL): string | undefined {
  const value = url.searchParams.get('returnUrl');
  if (
    !value ||
    !value.startsWith('/') ||
    value.startsWith('//') ||
    hasInvalidReturnChar(value)
  )
    return undefined;
  try {
    return new URL(value, url).origin === url.origin ? value : undefined;
  } catch {
    return undefined;
  }
}
export function stepPath(id: StepId): string {
  return steps.find((step) => step.id === id)!.path;
}
export function pathWithQuery(
  path: string,
  params: Record<string, string> | URLSearchParams = {},
): string {
  const query = new URLSearchParams(params).toString();
  return query ? `${path}?${query}` : path;
}
export function hrefWithReturn(
  path: string,
  returnUrl: string | undefined,
  params: Record<string, string> | URLSearchParams = {},
): string {
  const query = new URLSearchParams(params);
  if (returnUrl) query.set('returnUrl', returnUrl);
  return pathWithQuery(path, query);
}
export function currentHrefWithValidatedReturn(url: URL): string {
  const params = new URLSearchParams(url.searchParams);
  params.delete('returnUrl');
  return hrefWithReturn(url.pathname, validatedReturnUrl(url), params);
}
const hubSteps = {
  experience: 'experience-summary',
  education: 'education-summary',
} as const satisfies Partial<Record<Section, StepId>>;
function hubOf(section: Section | null): StepId | undefined {
  const hubs: Partial<Record<Section, StepId>> = hubSteps;
  return section ? hubs[section] : undefined;
}
interface Neighbours {
  step?: Step;
  previous?: Step;
  next?: Step;
}
function stepNeighbours(id: StepId): Neighbours {
  const index = steps.findIndex((step) => step.id === id);
  if (index < 0) return {};
  return {
    step: steps[index],
    previous: steps[index - 1],
    next: steps[index + 1],
  };
}
function populatedHubPath(section: Section, user: User): string | undefined {
  const hub = hubOf(section);
  const entries = user[section];
  return hub && Array.isArray(entries) && entries.length > 0
    ? stepPath(hub)
    : undefined;
}
function stepBeforeSection(section: Section): Step | undefined {
  const first = steps.find((step) => step.section === section);
  return first && stepNeighbours(first.id).previous;
}
function entersSection(
  from: Step,
  to: Step,
): to is Step & { section: Section } {
  return to.section !== null && to.section !== from.section;
}
export function continuePath(id: StepId, user: User): string {
  const { step, next } = stepNeighbours(id);
  if (!step || !next) return '/';
  if (entersSection(step, next))
    return populatedHubPath(next.section, user) ?? next.path;
  return next.path;
}
function previousPath({ step, previous }: Neighbours, user: User): string {
  if (!step || !previous) return '/';
  if (step.section && hubOf(step.section) === step.id)
    return stepBeforeSection(step.section)?.path ?? '/';
  if (entersSection(previous, step))
    return populatedHubPath(step.section, user) ?? previous.path;
  return previous.path;
}
export function builderNav(id: StepId, url: URL, user: User) {
  const neighbours = stepNeighbours(id);
  let previous = previousPath(neighbours, user);
  if (
    (id === 'education' || id === 'education-entry') &&
    url.searchParams.has('educationId')
  ) {
    previous = pathWithQuery(
      id === 'education' ? '/education-level' : '/education',
      { educationId: url.searchParams.get('educationId')! },
    );
  }
  if (id === 'experience-entry' && url.searchParams.has('jobId')) {
    previous = pathWithQuery('/experience', {
      jobId: url.searchParams.get('jobId') ?? '',
    });
  }
  return {
    previous,
    next: neighbours.next?.path ?? '/',
    returnUrl: validatedReturnUrl(url),
  };
}
export function guardStep(
  id: StepId,
  user: User,
  drafts: Drafts = {},
): string | undefined {
  if (id === 'resume') return Object.keys(user).length ? undefined : '/';
  const step: Step = steps.find((step) => step.id === id)!;
  for (const prerequisite of step.prerequisites) {
    if (prerequisite === 'experienceDraft') {
      if (!drafts.experience) return '/experience';
    } else if (prerequisite === 'educationDraft') {
      if (!drafts.education) return '/education-level';
    } else if (user[prerequisite] === undefined) {
      return steps.find((candidate) => candidate.section === prerequisite)!
        .path;
    }
  }
}

export function editingPath(user: User): string {
  return guardStep('finish-up', user) ?? stepPath('finish-up');
}

export function guardInitialUrl(
  url: URL,
  user: User,
  drafts: Drafts,
  available: readonly StepId[],
): string | undefined {
  const step = steps.find(
    (step) => step.path === url.pathname && available.includes(step.id),
  );
  if (
    step &&
    ['education-level', 'education', 'education-entry'].includes(step.id)
  ) {
    const target = guardStep('education-level', user, drafts);
    if (target) return target;
    const id = url.searchParams.get('educationId');
    const entry = findEducationEntry(user, drafts, id);
    if (id && !entry) return stepPath(hubSteps.education);
    if (
      step.id !== 'education-level' &&
      (!entry?.educationLevel || !entry?.educationId)
    )
      return '/education-level';
    if (step.id === 'education-entry' && !entry?.schoolName) {
      return id
        ? pathWithQuery('/education', { educationId: id })
        : '/education';
    }
    return undefined;
  }
  if (step?.id === 'experience-entry') {
    const missingInfo = guardStep('experience', user, drafts);
    if (missingInfo) return missingInfo;
    const id = url.searchParams.get('jobId');
    const hasDraft = Boolean(id && drafts.experience?.jobId === id);
    const hasEntry = user.experience?.some((job) => job.jobId === id);
    if (hasDraft || hasEntry) return undefined;
    return stepPath(hubSteps.experience);
  }
  return step ? guardStep(step.id, user, drafts) : undefined;
}
