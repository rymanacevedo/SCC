// Bombadil exploration spec for SCC (Radar trial, Projects #322).
// Bombadil clicks, types, scrolls and navigates at random from the home page
// and checks every exported formula after each action.
//
// 0.9.0: the browser module's types offer the temporal operators, but its
// runtime does not export `now` or `eventually`; take them from the root.
import { always, eventually, now } from '@antithesishq/bombadil';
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

// Random text never passes the Info step's validation, so on its own the
// explorer stays on the first three pages. This action does what the Flow
// tests' `seed` does: store a complete resume and open a later Step.
const BUILDER_PATHS = [
  '/experience',
  '/experience-summary',
  '/education-level',
  '/education-summary',
  '/skills',
  '/summary',
  '/finish-up',
  '/resume',
];
const seededEnvelope = {
  version: 1,
  drafts: {},
  user: {
    ...user,
    info: {
      firstName: 'Ada',
      lastName: 'Lovelace',
      city: 'Boston',
      state: 'MA',
      zipCode: '02110',
      email: 'ada@example.com',
    },
    education: [],
    skills: { expertRecommended: ['TypeScript'], other: [] },
    summary: { summary: summaries[0].text },
  },
};
const seedResume = registerCustomAction(
  'seedResume',
  async (_document, window, path: string) => {
    window.sessionStorage.setItem(
      'scc:user',
      JSON.stringify({
        ...seededEnvelope,
        timestamp: new Date().toISOString(),
      }),
    );
    window.location.assign(path);
  },
);

/** Mostly random UI actions, now and then a jump to a seeded later Step. */
export const actions = weighted([
  [40, defaultActions],
  ...BUILDER_PATHS.map((path): [number, ActionTemplate] => [
    1,
    seedResume(path),
  ]),
]);

/** Whether the versioned storage envelope is absent or well formed. */
const envelope = extract((state) => {
  const raw = state.window.sessionStorage.getItem('scc:user');
  if (raw === null) return 'absent';
  try {
    const parsed = JSON.parse(raw);
    return parsed?.version === 1 && typeof parsed.user === 'object'
      ? 'valid'
      : `invalid shape: ${raw.slice(0, 200)}`;
  } catch {
    return `unparseable: ${raw.slice(0, 200)}`;
  }
});

/** A stored envelope always parses and carries version 1 and a user. */
export const storedEnvelopeIsValid = always(
  () => envelope.current === 'absent' || envelope.current === 'valid',
);

const busy = extract(
  (state) => state.document.querySelector('[aria-busy="true"]') !== null,
);

/** A busy form or region is never stuck: it settles within 15 seconds. */
export const busyStateSettles = always(
  now(() => busy.current).implies(
    eventually(() => !busy.current).within(15, 'seconds'),
  ),
);

const errorCard = extract(
  (state) =>
    state.document.querySelector('h1')?.textContent?.trim() ===
    'Something went wrong',
);

/** Nothing the user can do from the UI lands on the generic error page. */
export const neverShowsErrorPage = always(() => !errorCard.current);
