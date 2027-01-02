import { always, eventually, next } from '@antithesishq/bombadil';
import {
  type ActionTemplate,
  extract,
  registerCustomAction,
  weighted,
} from '@antithesishq/bombadil/browser';
import { defaultActions } from '@antithesishq/bombadil/browser/defaults';
import modelFailure from '../model-failure.json' with { type: 'json' };
import summaries from '../summaries-fixture.json' with { type: 'json' };
import user from '../user-fixture.json' with { type: 'json' };

export {
  noConsoleErrors,
  noHttpErrorCodes,
  noUncaughtExceptions,
  noUnhandledPromiseRejections,
} from '@antithesishq/bombadil/browser/defaults';

type Json = string | number | boolean | null | Json[] | { [key: string]: Json };
type StoredRecord = { [key: string]: Json };

const SECTIONS = ['info', 'experience', 'education', 'skills', 'summary'];
const PREREQUISITES: Record<string, string[]> = {
  '/info': [],
  '/experience': ['info'],
  '/experience-entry': ['info', 'experienceDraft'],
  '/experience-summary': ['info', 'experience'],
  '/education-level': ['info', 'experience'],
  '/education': ['info', 'experience', 'educationDraft'],
  '/education-entry': ['info', 'experience', 'educationDraft'],
  '/education-summary': ['info', 'experience', 'education'],
  '/skills': ['info', 'experience', 'education'],
  '/summary': ['info', 'experience', 'education', 'skills'],
  '/finish-up': ['info', 'experience', 'education', 'skills', 'summary'],
};
const SECTION_OF_PAGE: Record<string, string> = {
  '/info': 'info',
  '/experience': 'experience',
  '/experience-entry': 'experience',
  '/education-level': 'education',
  '/education': 'education',
  '/education-entry': 'education',
  '/skills': 'skills',
  '/summary': 'summary',
};
const WRITE_YOUR_OWN = 'You can still write your own answer.';
const FAILURES = {
  region: `Suggestions aren't available in your region. ${WRITE_YOUR_OWN}`,
  offline: `Suggestions couldn't load. Check your internet connection and try again. ${WRITE_YOUR_OWN}`,
  rateLimited: `Suggestion limit reached. Please try again later. ${WRITE_YOUR_OWN}`,
  generator: `Suggestions couldn't be generated right now. Please try again. ${WRITE_YOUR_OWN}`,
};
const OTHER_SUGGESTION_STATUSES = ['Loading Suggestions…', 'Regenerating…'];

const page = extract((state) => {
  const location = state.window.location;
  const value = new URLSearchParams(location.search).get('returnUrl');
  let returnUrl: string | null = null;
  let badChar = false;
  for (let index = 0; value && index < value.length; index += 1) {
    const code = value.charCodeAt(index);
    if (code === 92 || code <= 32) badChar = true;
  }
  if (value && value.startsWith('/') && !value.startsWith('//') && !badChar) {
    try {
      if (new URL(value, location.origin).origin === location.origin)
        returnUrl = value;
    } catch {}
  }
  return { origin: location.origin, path: location.pathname, returnUrl };
});

const stored = extract((state) =>
  state.window.sessionStorage.getItem('scc:user'),
);

const builderForm = extract((state) => {
  const form = state.document.querySelector('form[data-builder-form]');
  if (!form) return null;
  const link = form.querySelector('nav a');
  const submit = form.querySelector<HTMLButtonElement>(
    'nav button[type="submit"]',
  );
  const invalid = [...form.querySelectorAll('[aria-invalid="true"]')];
  return {
    busy: form.getAttribute('aria-busy') === 'true',
    linkText: link?.textContent?.trim() ?? null,
    linkHref: link?.getAttribute('href') ?? null,
    submitText: submit?.textContent?.trim() ?? null,
    submitDisabled: submit ? submit.disabled : null,
    invalid: invalid.map((node) => node.getAttribute('name') ?? node.id),
    errorShown:
      invalid.length > 0 || form.querySelector('[role="alert"]') !== null,
    focusOnFirstInvalid:
      invalid.length > 0 && state.document.activeElement === invalid[0],
  };
});

const fieldErrorsTied = extract((state) =>
  [...state.document.querySelectorAll('[aria-invalid="true"]')].every((node) =>
    (node.getAttribute('aria-describedby') ?? '')
      .split(/\s+/)
      .filter(Boolean)
      .some(
        (id) =>
          state.document.getElementById(id)?.getAttribute('role') === 'alert',
      ),
  ),
);

const suggestions = extract((state) => {
  const aside = state.document.querySelector('aside[aria-label="Suggestions"]');
  if (!aside) {
    delete (state.window as Window & { __sccSettledPicks?: unknown })
      .__sccSettledPicks;
    return null;
  }
  const view = state.window as Window & {
    __sccSettledPicks?: { path: string; picks: string[] };
  };
  const path = state.window.location.pathname;
  const statuses = [...aside.querySelectorAll('[role="status"]')].map(
    (node) => ({
      text: node.textContent?.replace(/\s+/g, ' ').trim() ?? '',
      retry: [...(node.parentElement?.querySelectorAll('button') ?? [])].some(
        (button) => button.textContent?.trim() === 'Retry',
      ),
    }),
  );
  const picks = [...aside.querySelectorAll('[data-suggestion-pick]')].map(
    (node) => node.textContent?.trim() ?? '',
  );
  const failed = statuses.some(({ text }) =>
    Object.values(FAILURES).some((message) => text.startsWith(message)),
  );
  const loading = statuses.some(({ text }) =>
    OTHER_SUGGESTION_STATUSES.includes(text),
  );
  const settled = view.__sccSettledPicks;
  const previous = settled?.path === path ? settled.picks : [];
  if (!failed && !loading) view.__sccSettledPicks = { path, picks };
  return { statuses, picks, failed, previous };
});

const suggestionPicks = extract((state) => {
  const view = state.window as Window & {
    __sccPicks?: number;
    __sccDoc?: string;
  };
  if (view.__sccPicks === undefined) {
    view.__sccPicks = 0;
    view.__sccDoc = Math.random().toString(36).slice(2);
    state.document.addEventListener(
      'click',
      (event) => {
        if (
          event.target instanceof Element &&
          event.target.closest('[data-suggestion-pick]')
        )
          view.__sccPicks! += 1;
      },
      true,
    );
  }
  return `${view.__sccDoc}:${view.__sccPicks}`;
});

const focusAfterSubmit = extract((state) => {
  const view = state.window as Window & { __sccFocusAfterSubmit?: string };
  if (view.__sccFocusAfterSubmit === undefined) {
    view.__sccFocusAfterSubmit = 'none';
    const document = state.document;
    let submit = 0;
    const userActed = () => {
      if (view.__sccFocusAfterSubmit === 'pending')
        view.__sccFocusAfterSubmit = 'moved';
    };
    document.addEventListener('pointerdown', userActed, true);
    document.addEventListener('keydown', userActed, true);
    document.addEventListener(
      'submit',
      (event) => {
        if (
          !(event.target instanceof Element) ||
          !event.target.matches('form[data-builder-form]')
        )
          return;
        submit += 1;
        const mine = submit;
        const started = Date.now();
        view.__sccFocusAfterSubmit = 'pending';
        const watch = () => {
          if (mine !== submit || view.__sccFocusAfterSubmit !== 'pending')
            return;
          const first = document.querySelector(
            'form[data-builder-form] [aria-invalid="true"]',
          );
          if (first && document.activeElement === first)
            view.__sccFocusAfterSubmit = 'ok';
          else if (Date.now() - started > 2000)
            view.__sccFocusAfterSubmit = first ? 'bad' : 'ok';
          else requestAnimationFrame(watch);
        };
        requestAnimationFrame(watch);
      },
      true,
    );
  }
  return view.__sccFocusAfterSubmit;
});

const errorPage = extract(
  (state) =>
    state.document.querySelector('h1')?.textContent?.trim() ===
    'Something went wrong',
);

function envelope(): StoredRecord | null {
  const raw = stored.current;
  if (raw === null) return null;
  try {
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === 'object' ? parsed : null;
  } catch {
    return null;
  }
}
const storedUser = (): StoredRecord => (envelope()?.user as StoredRecord) ?? {};
const storedDrafts = (): StoredRecord =>
  (envelope()?.drafts as StoredRecord) ?? {};
const sectionJson = (section: string) =>
  JSON.stringify(storedUser()[section] ?? null);
const hasAnswer = () =>
  SECTIONS.some((section) => storedUser()[section] !== undefined);

function missingPrerequisites(path: string): string[] {
  const needed = PREREQUISITES[path] ?? [];
  return needed.filter((need) => {
    if (need === 'experienceDraft')
      return storedDrafts().experience === undefined;
    if (need === 'educationDraft')
      return storedDrafts().education === undefined;
    return storedUser()[need] === undefined;
  });
}

const returnUrl = () => page.current.returnUrl;

export const A1_storedUserReadsBack = always(() => {
  if (stored.current === null) return true;
  const value = envelope();
  if (!value) return false;
  const drafts = value.drafts;
  return (
    value.version === 1 &&
    typeof value.timestamp === 'string' &&
    /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d+)?Z$/.test(value.timestamp) &&
    !Number.isNaN(Date.parse(value.timestamp)) &&
    typeof value.user === 'object' &&
    value.user !== null &&
    !Array.isArray(value.user) &&
    typeof drafts === 'object' &&
    drafts !== null &&
    !Array.isArray(drafts) &&
    Object.keys(drafts).every(
      (key) => key === 'experience' || key === 'education',
    )
  );
});

export const A2_openingClearsDrafts = always(() => {
  const path = page.current.path;
  const cleared: Record<string, () => boolean> = {
    '/info': () => Object.keys(storedDrafts()).length === 0,
    '/experience-summary': () => storedDrafts().experience === undefined,
    '/education-summary': () => storedDrafts().education === undefined,
  };
  const check = cleared[path];
  if (!check) return true;
  return eventually(() => page.current.path !== path || check()).within(
    5,
    'seconds',
  );
});

export const A3_entryCapsHold = always(() => {
  const user = storedUser();
  const count = (value: Json | undefined) =>
    Array.isArray(value) ? value.length : 0;
  const skills = (user.skills as StoredRecord | undefined) ?? {};
  return (
    count(user.education) <= 3 &&
    count(user.experience) <= 15 &&
    count(skills.expertRecommended) + count(skills.other) <= 6
  );
});

export const B1_builderPageNeedsEarlierSections = always(() => {
  const path = page.current.path;
  if (missingPrerequisites(path).length === 0) return true;
  return eventually(
    () => page.current.path !== path || missingPrerequisites(path).length === 0,
  ).within(5, 'seconds');
});

export const B2_resumeWithNoAnswersGoesHome = always(() => {
  if (page.current.path !== '/resume' || hasAnswer()) return true;
  return eventually(() => page.current.path === '/' || hasAnswer()).within(
    5,
    'seconds',
  );
});

export const B3_revisitLabels = always(() => {
  const form = builderForm.current;
  const target = returnUrl();
  if (!form || !target || form.busy) return true;
  return (
    form.linkText === 'Back without submitting' &&
    form.linkHref === target &&
    (form.submitText === null || form.submitText === 'Resubmit')
  );
});

let firstOrigin: string | undefined;
export const B4_neverLeavesSCC = always(() => {
  firstOrigin ??= page.current.origin;
  const href = builderForm.current?.linkHref ?? null;
  return (
    page.current.origin === firstOrigin &&
    (href === null ||
      (href.startsWith('/') && !href.startsWith('//') && !href.includes('\\')))
  );
});

export const C1_failedSubmitKeepsAnswers = always(() => {
  const path = page.current.path;
  const section = SECTION_OF_PAGE[path];
  if (!section) return true;
  const before = sectionJson(section);
  return next(() => {
    const form = builderForm.current;
    if (page.current.path !== path || !form?.errorShown) return true;
    return sectionJson(section) === before;
  });
});

export const C2_fieldErrorsAreTiedToAnswers = always(
  () => fieldErrorsTied.current,
);

export const C3_focusOnFirstFieldError = always(
  () => focusAfterSubmit.current !== 'bad',
);

export const C4_savingIsShownAndEnds = always(() => {
  const form = builderForm.current;
  if (!form?.busy) return true;
  const shown =
    form.submitText === null ||
    (form.submitText === 'Saving…' && form.submitDisabled === true);
  return (
    shown && eventually(() => !builderForm.current?.busy).within(15, 'seconds')
  );
});

export const C5_noGenericErrorPage = always(() => !errorPage.current);

const keptByPick = () => {
  const drafts = { ...storedDrafts() };
  if (page.current.path === '/experience-entry') delete drafts.experience;
  return JSON.stringify({ user: storedUser(), drafts });
};

export const D1_pickingKeepsTheUser = always(() => {
  const picks = suggestionPicks.current;
  const before = keptByPick();
  const [document] = picks.split(':');
  return next(() => {
    const [nowDocument, count] = suggestionPicks.current.split(':');
    const picked = nowDocument === document && count !== picks.split(':')[1];
    return !picked || keptByPick() === before;
  });
});

const awaitingSummaryWithoutExperience = () =>
  page.current.path === '/summary' &&
  !(
    Array.isArray(storedUser().experience) &&
    (storedUser().experience as Json[]).length > 0
  );

export const D2_retryOnlyWhenItCanSucceed = always(() => {
  if (awaitingSummaryWithoutExperience()) return true;
  return (suggestions.current?.statuses ?? []).every(({ text, retry }) => {
    if (
      text.startsWith(FAILURES.region) ||
      text.startsWith(FAILURES.rateLimited)
    )
      return !retry;
    if (
      text.startsWith(FAILURES.offline) ||
      text.startsWith(FAILURES.generator)
    )
      return retry;
    return true;
  });
});

const workerErrorShown = extract(
  (state) =>
    state.document.body?.textContent?.includes(modelFailure.message) ?? false,
);

export const D3_failuresUseOurOwnWords = always(
  () => !workerErrorShown.current,
);

export const D4_failedRegenerateKeepsPrevious = always(() => {
  const panel = suggestions.current;
  if (!panel?.failed || panel.previous.length === 0) return true;
  return JSON.stringify(panel.picks) === JSON.stringify(panel.previous);
});

const info = {
  firstName: 'Ada',
  lastName: 'Lovelace',
  city: 'Boston',
  state: 'MA',
  zipCode: '02110',
  email: 'ada@example.com',
};
const seededUsers: Record<string, StoredRecord | null> = {
  none: null,
  info: { info },
  full: {
    ...user,
    info,
    education: [],
    skills: { expertRecommended: ['TypeScript'], other: [] },
    summary: { summary: summaries[0].text },
  },
};
const openSeeded = registerCustomAction(
  'openSeeded',
  async (_document, window, seed: string, path: string, users: Json) => {
    const chosen = (users as Record<string, Json>)[seed];
    if (chosen === null) window.sessionStorage.removeItem('scc:user');
    else
      window.sessionStorage.setItem(
        'scc:user',
        JSON.stringify({
          version: 1,
          timestamp: new Date().toISOString(),
          drafts: {},
          user: chosen,
        }),
      );
    window.location.assign(path);
  },
);
const SEEDED_OPENS: [string, string][] = [
  ['full', '/experience'],
  ['full', '/experience-summary'],
  ['full', '/education-level'],
  ['full', '/education-summary'],
  ['full', '/skills'],
  ['full', '/summary'],
  ['full', '/finish-up'],
  ['full', '/resume'],
  ['full', '/skills?returnUrl=/resume'],
  ['full', '/summary?returnUrl=/finish-up'],
  ['full', '/info?returnUrl=/resume'],
  ['full', '/skills?returnUrl=//evil.example/'],
  ['full', '/summary?returnUrl=https://evil.example/'],
  ['full', '/info?returnUrl=/%5Cevil.example'],
  ['info', '/summary'],
  ['info', '/education-entry'],
  ['none', '/resume'],
  ['none', '/skills'],
];

export const actions = weighted([
  [60, defaultActions],
  ...SEEDED_OPENS.map(([seed, path]): [number, ActionTemplate] => [
    1,
    openSeeded(seed, path, seededUsers),
  ]),
]);
