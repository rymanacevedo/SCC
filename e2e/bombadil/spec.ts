// The Exploration's checks. Each export named after a number checks that Rule
// in RULES.md. The checks restate the intended behaviour instead of importing
// the app's own logic, so a Rule cannot pass by sharing a bug with the code.
//
// 0.9.0: the browser module's types offer the temporal operators, but its
// runtime does not export `now`, `next` or `eventually`; take them from the
// root.
import { always, eventually, next } from '@antithesishq/bombadil';
import {
  type ActionTemplate,
  extract,
  registerCustomAction,
  weighted,
} from '@antithesishq/bombadil/browser';
import { defaultActions } from '@antithesishq/bombadil/browser/defaults';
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
// The Section each answering page writes to; Hub pages are left out because
// deleting an entry there changes the User without a submit.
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
const PREVIOUS_KEPT = ' Your previous suggestions are still available.';
const OTHER_SUGGESTION_STATUSES = ['Loading Suggestions…', 'Regenerating…'];
const LIMIT_NOTICE = "You've added the maximum of";

// --- What each state shows -------------------------------------------------

// The Bombadil 0.9.0 spec runtime has no URL or URLSearchParams, so the
// return address is read here, in the page.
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
  if (!aside) return null;
  return {
    statuses: [...aside.querySelectorAll('[role="status"]')].map((node) => ({
      text: node.textContent?.replace(/\s+/g, ' ').trim() ?? '',
      retry: [...(node.parentElement?.querySelectorAll('button') ?? [])].some(
        (button) => button.textContent?.trim() === 'Retry',
      ),
    })),
    picks: aside.querySelectorAll('[data-suggestion-pick]').length,
  };
});

// Counts clicks on Suggestions in this document. The listener is added the
// first time a state of the document is read, which is before any action in it.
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

// Whether the last action could submit a form: a click on a submit button or
// Enter. Going back to a failed submit's history entry shows its errors again
// without a submit, and C3 is about submits.
const submitted = extract((state) => {
  const action = state.lastAction as
    | {
        Click?: { fingerprint: { inputType: string | null } };
        PressKey?: { code: number };
      }
    | string
    | null;
  if (!action || typeof action === 'string') return false;
  return (
    action.Click?.fingerprint.inputType === 'submit' ||
    action.PressKey?.code === 13
  );
});

const errorPage = extract(
  (state) =>
    state.document.querySelector('h1')?.textContent?.trim() ===
    'Something went wrong',
);

// --- Reading the stored User ------------------------------------------------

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

// --- A. The User in the tab -------------------------------------------------

export const A1_storedUserReadsBack = always(() => {
  if (stored.current === null) return true;
  const value = envelope();
  if (!value) return false;
  const drafts = value.drafts;
  return (
    value.version === 1 &&
    typeof value.timestamp === 'string' &&
    !Number.isNaN(Date.parse(value.timestamp)) &&
    typeof value.user === 'object' &&
    value.user !== null &&
    typeof drafts === 'object' &&
    drafts !== null &&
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

// --- B. Steps ---------------------------------------------------------------

export const B1_builderPageNeedsEarlierSections = always(() => {
  const path = page.current.path;
  if (missingPrerequisites(path).length === 0) return true;
  return eventually(
    () => page.current.path !== path || missingPrerequisites(path).length === 0,
  ).within(5, 'seconds');
});

export const B2_resumeWithNoAnswersGoesHome = always(() => {
  if (page.current.path !== '/resume' || hasAnswer()) return true;
  return eventually(
    () => page.current.path !== '/resume' || hasAnswer(),
  ).within(5, 'seconds');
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

// --- C. Field errors and Form errors ---------------------------------------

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

export const C3_focusOnFirstFieldError = always(() => {
  const before = JSON.stringify(builderForm.current?.invalid ?? []);
  return next(() => {
    const form = builderForm.current;
    if (!submitted.current || !form || form.invalid.length === 0) return true;
    if (JSON.stringify(form.invalid) === before) return true;
    return eventually(
      () => builderForm.current?.focusOnFirstInvalid === true,
    ).within(2, 'seconds');
  });
});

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

// --- D. Suggestions ---------------------------------------------------------

export const D1_pickingKeepsTheUser = always(() => {
  const picks = suggestionPicks.current;
  const before = JSON.stringify(storedUser());
  const [document] = picks.split(':');
  return next(() => {
    const [nowDocument, count] = suggestionPicks.current.split(':');
    const picked = nowDocument === document && count !== picks.split(':')[1];
    return !picked || JSON.stringify(storedUser()) === before;
  });
});

// Awaits #470: a Summary with no Experience shows a generator failure whose
// Retry cannot succeed, so that one case is not checked yet.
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

export const D3_failuresUseOurOwnWords = always(() =>
  (suggestions.current?.statuses ?? []).every(
    ({ text }) =>
      Object.values(FAILURES).some(
        (message) => text === message || text === message + PREVIOUS_KEPT,
      ) ||
      OTHER_SUGGESTION_STATUSES.includes(text) ||
      text.startsWith(LIMIT_NOTICE),
  ),
);

export const D4_failedRegenerateKeepsPrevious = always(() => {
  const panel = suggestions.current;
  if (!panel?.statuses.some(({ text }) => text.endsWith(PREVIOUS_KEPT.trim())))
    return true;
  return panel.picks > 0;
});

// --- Actions ----------------------------------------------------------------

// Random text never passes Info, so on its own the Exploration stays on the
// first pages. These actions store a User as the Flow tests' `seed` does and
// open a page, with or without a Revisit, so Steps, Revisits and return
// addresses get exercised.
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
