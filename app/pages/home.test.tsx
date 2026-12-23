import { afterEach, beforeEach, expect, test } from 'bun:test';
import { render } from 'remix/component/test';
import {
  interactions,
  jsonReply,
  manualClock,
  modal,
  OWNER_TAG,
  stubApi,
  stubTurnstile,
} from '../../test/api-stub.ts';
import { summaryUser } from '../../test/builder-fixtures.ts';
import { readTimeline } from '../api.ts';
import { cleanTabRefresh } from '../timeline/clean-tab-refresh.ts';
import { ownerSession } from '../timeline/owner-session.ts';
import { syncRunner } from '../timeline/sync-runner.ts';
import { SYNC_KEY, syncStorage } from '../timeline/sync-state.ts';
import { STORAGE_KEY } from '../user.ts';
import { HomePage } from './home.tsx';

const VERSION = {
  id: 'version-1',
  createdAt: '2026-12-20T12:00:00.000Z',
  description: 'First version',
};
const SAVED_RESUME = { summary: { summary: 'x'.repeat(60) } };

let api: ReturnType<typeof stubApi>;
const cleanups: (() => void)[] = [];

beforeEach(() => {
  window.sessionStorage.clear();
  api = stubApi();
});

afterEach(() => {
  for (const cleanup of cleanups.splice(0)) cleanup();
  syncRunner.stop();
  api.restore();
  window.sessionStorage.clear();
});

function storeLocal(envelope: { user?: object; drafts?: object }) {
  window.sessionStorage.setItem(
    STORAGE_KEY,
    JSON.stringify({
      version: 1,
      timestamp: '2026-12-20T11:00:00.000Z',
      user: {},
      drafts: {},
      ...envelope,
    }),
  );
}
const localUser = () =>
  JSON.parse(window.sessionStorage.getItem(STORAGE_KEY) ?? '{}').user;

function mount(clock?: ReturnType<typeof manualClock>) {
  let navigations: string[] = [];
  const view = render(
    <HomePage
      clock={clock}
      navigate={async (path) => {
        navigations = [...navigations, path];
      }}
    />,
  );
  cleanups.splice(cleanups.length, 0, view.cleanup);
  const dialog = modal(view.$('dialog') as HTMLDialogElement);
  const page = interactions(view);
  return {
    ...page,
    view,
    dialog,
    get navigations() {
      return navigations;
    },
    sendEmail: (email: string) =>
      page.submit('form[data-continue-email]', 'email', email),
    enterCode: (code: string) => page.submit('dialog form', 'code', code),
  };
}

async function verify(
  home: ReturnType<typeof mount>,
  latest: typeof VERSION | null,
  email = 'ada@example.com',
) {
  api.replies['/api/auth/request-code'] = [
    jsonReply({ challengeId: 'challenge-1' }),
  ];
  await home.sendEmail(email);
  api.replies['/api/auth/verify-code'] = [
    jsonReply({ latest, owner: OWNER_TAG }),
  ];
  await home.enterCode('123 456');
}

test('home is a split doorway: Start a new resume beside Continue my resume, with nothing sent', () => {
  const home = mount();
  const headings = [...home.view.container.querySelectorAll('h2')].map(
    (heading) => heading.textContent,
  );
  expect(headings.slice(0, 2)).toEqual([
    'Start a new resume',
    'Continue my resume',
  ]);
  const start = home.view.$('a[href="/info"]');
  expect(start?.textContent).toBe('Create My Resume');
  const email = home.view.$(
    'form[data-continue-email] input[name="email"]',
  ) as HTMLInputElement;
  expect(email.type).toBe('email');
  expect(email.getAttribute('autocomplete')).toBe('email');
  expect(email.value).toBe('');
  expect(home.dialog.open).toBe(false);
  expect(api.calls).toEqual([]);
  expect(document.querySelector('script[src]')).toBeNull();
});

test('Continue my resume sends only the Sign-in email and opens the same code popup', async () => {
  storeLocal({ user: summaryUser });
  const home = mount();
  api.replies['/api/auth/request-code'] = [
    jsonReply({ challengeId: 'challenge-1' }),
  ];
  await home.sendEmail(' Ada@Example.com ');
  expect(api.calls).toEqual([
    {
      method: 'POST',
      path: '/api/auth/request-code',
      body: { email: 'ada@example.com' },
    },
  ]);
  expect(home.dialog.open).toBe(true);
  const code = home.dialog.querySelector(
    'input[name="code"]',
  ) as HTMLInputElement;
  expect(code.getAttribute('inputmode')).toBe('numeric');
  expect(code.getAttribute('autocomplete')).toBe('one-time-code');
  expect(home.dialog.textContent).toContain('ada@example.com');
  expect(window.sessionStorage.getItem(SYNC_KEY)).toBeNull();
});

test('an address that is not an email, or a code that cannot be sent, stays on the card', async () => {
  const home = mount();
  await home.sendEmail('ada at example');
  expect(api.calls).toEqual([]);
  expect(home.alerts()).toEqual([
    'Check that your email address is entered correctly.',
  ]);

  api.replies['/api/auth/request-code'] = [
    jsonReply({ error: 'private provider detail' }, 502),
  ];
  await home.sendEmail('ada@example.com');
  expect(home.alerts()).toEqual([
    "We couldn't send the code right now. Please try again.",
  ]);
  expect(home.text()).not.toContain('private provider detail');
  expect(home.dialog.open).toBe(false);
});

test('a suppressed Sign-in email is asked for a different address on the card', async () => {
  const home = mount();
  api.replies['/api/auth/request-code'] = [
    jsonReply({ error: 'private worker detail', code: 'suppressed' }, 422),
  ];
  await home.sendEmail('ada@example.com');
  expect(home.alerts()).toEqual([
    "We can't send verification codes to this email address. Try a different email address.",
  ]);
  expect(home.text()).not.toContain('private worker detail');
  expect(home.dialog.open).toBe(false);
});

test('a code request in its cooldown counts down live on the card, then clears', async () => {
  const clock = manualClock();
  const home = mount(clock);
  api.replies['/api/auth/request-code'] = [
    () =>
      Response.json(
        { error: 'private worker detail', code: 'cooldown' },
        { status: 429, headers: { 'Retry-After': '42' } },
      ),
  ];
  await home.sendEmail('ada@example.com');
  expect(home.alerts()).toEqual([
    'Please wait 42 seconds before sending a new code.',
  ]);
  await home.view.act(() => clock.advance(30_000));
  expect(home.alerts()).toEqual([
    'Please wait 12 seconds before sending a new code.',
  ]);
  await home.view.act(() => clock.advance(12_000));
  expect(home.alerts()).toEqual([]);
  expect(home.dialog.open).toBe(false);
});

test('an unfamiliar Sign-in email goes through the same code popup before Start my resume is offered', async () => {
  const familiar = mount();
  api.replies['/api/auth/request-code'] = [
    jsonReply({ challengeId: 'challenge-1' }),
  ];
  await familiar.sendEmail('ada@example.com');
  const popup = familiar.dialog.textContent?.replace('ada@', 'grace@');

  const home = mount();
  api.replies['/api/auth/request-code'] = [
    jsonReply({ challengeId: 'challenge-2' }),
  ];
  await home.sendEmail('grace@example.com');
  expect(home.dialog.textContent).toBe(popup ?? '');
  expect(home.text()).not.toContain('Start my resume');

  api.replies['/api/auth/verify-code'] = [
    jsonReply({ latest: null, owner: OWNER_TAG }),
  ];
  await home.enterCode('123456');
  expect(home.dialog.open).toBe(false);
  expect(home.text()).toContain('No saved resume for this email yet.');
  const start = [...home.view.container.querySelectorAll('a')].find(
    (link) => link.textContent === 'Start my resume',
  );
  expect(start?.getAttribute('href')).toBe('/info');
  expect(home.view.$('form[data-continue-email]')).toBeNull();
  expect(api.paths()).toEqual([
    '/api/auth/request-code',
    '/api/auth/request-code',
    '/api/auth/verify-code',
  ]);
  expect(home.navigations).toEqual([]);
});

test('returning with no local work loads Latest and opens the Resume timeline', async () => {
  const home = mount();
  api.replies['/api/timeline/versions/version-1'] = [
    jsonReply({ version: VERSION, resume: SAVED_RESUME }),
  ];
  await verify(home, VERSION);
  expect(api.calls.at(-1)).toEqual({
    method: 'GET',
    path: '/api/timeline/versions/version-1',
    body: undefined,
  });
  expect(localUser()).toEqual(SAVED_RESUME);
  expect(JSON.parse(window.sessionStorage.getItem(SYNC_KEY)!)).toMatchObject({
    baseVersionId: 'version-1',
  });
  expect(home.navigations).toEqual(['/timeline']);
});

test('returning over unsaved local work asks first, and keeping it changes nothing', async () => {
  storeLocal({
    user: summaryUser,
    drafts: { experience: { jobTitle: 'Unfinished' } },
  });
  const stored = window.sessionStorage.getItem(STORAGE_KEY);
  const home = mount();
  await verify(home, VERSION);

  expect(api.paths()).toEqual([
    '/api/auth/request-code',
    '/api/auth/verify-code',
  ]);
  expect(home.dialog.open).toBe(true);
  for (const choice of [
    'Save this resume as my latest version',
    'Use my saved resume',
    'Keep working here',
  ])
    expect(home.button(choice)).toBeDefined();
  expect(window.sessionStorage.getItem(STORAGE_KEY)).toBe(stored);

  api.replies['/api/auth/sign-out'] = [jsonReply({ ok: true })];
  await home.click('Keep working here');
  expect(home.dialog.open).toBe(false);
  expect(api.paths().slice(2)).toEqual(['/api/auth/sign-out']);
  expect(window.sessionStorage.getItem(STORAGE_KEY)).toBe(stored);
  expect(window.sessionStorage.getItem(SYNC_KEY)).toBeNull();
  expect(home.navigations).toEqual([]);
});

test('returning over unsaved local work can save it as the new Latest without uploading a Draft', async () => {
  storeLocal({
    user: summaryUser,
    drafts: { experience: { jobTitle: 'Unfinished' } },
  });
  const home = mount();
  await verify(home, VERSION);
  api.replies['/api/timeline/versions'] = [
    jsonReply({ latest: { ...VERSION, id: 'version-2' } }, 201),
  ];
  await home.click('Save this resume as my latest version');
  expect(api.calls.at(-1)).toEqual({
    method: 'POST',
    path: '/api/timeline/versions',
    body: {
      saveId: expect.any(String),
      baseVersionId: 'version-1',
      resume: summaryUser,
    },
  });
  expect(JSON.stringify(api.calls)).not.toContain('Unfinished');
  expect(localUser()).toEqual(summaryUser);
  expect(JSON.parse(window.sessionStorage.getItem(SYNC_KEY)!)).toMatchObject({
    baseVersionId: 'version-2',
  });
  expect(home.navigations).toEqual(['/timeline']);
});

test('returning over unsaved local work can switch to Latest after confirming the loss', async () => {
  storeLocal({ user: summaryUser });
  const home = mount();
  await verify(home, VERSION);
  await home.click('Use my saved resume');
  expect(localUser()).toEqual(summaryUser);
  api.replies['/api/timeline/versions/version-1'] = [
    jsonReply({ version: VERSION, resume: SAVED_RESUME }),
  ];
  await home.click('Replace the resume in this tab');
  expect(localUser()).toEqual(SAVED_RESUME);
  expect(home.navigations).toEqual(['/timeline']);
});

test('an open Draft alone is local work: only switching or keeping is offered', async () => {
  storeLocal({ drafts: { experience: { jobTitle: 'Unfinished' } } });
  const home = mount();
  await verify(home, VERSION);
  expect(home.dialog.open).toBe(true);
  expect(home.button('Save this resume as my latest version')).toBeUndefined();
  expect(home.button('Use my saved resume')).toBeDefined();
  expect(home.button('Keep working here')).toBeDefined();
  expect(api.calls).toHaveLength(2);
});

test('a tab that is already signed in is offered its Resume timeline instead of the email form', () => {
  window.sessionStorage.setItem(SYNC_KEY, JSON.stringify({}));
  const home = mount();
  expect(home.view.$('form[data-continue-email]')).toBeNull();
  const link = [...home.view.container.querySelectorAll('a')].find(
    (candidate) => candidate.getAttribute('href') === '/timeline',
  );
  expect(link?.textContent).toBe('Open Resume timeline');
});

const challengeReply = () =>
  Response.json(
    { error: 'Verification required.' },
    { status: 401, headers: { 'X-SCC-Turnstile': 'public' } },
  );

test('Continue my resume renders its Turnstile widget inline in the card only once a code is asked for', async () => {
  const turnstile = stubTurnstile();
  cleanups.unshift(() => turnstile.restore());
  const home = mount();
  const slot = home.view.$('form[data-continue-email] [data-email-check]');
  expect(slot?.childElementCount).toBe(0);
  expect(
    document.querySelector('script[src*="challenges.cloudflare.com"]'),
  ).toBeNull();
  expect(turnstile.renders).toEqual([]);

  api.replies['/api/auth/request-code'] = [
    challengeReply,
    jsonReply({ challengeId: 'challenge-1' }),
  ];
  await home.sendEmail('ada@example.com');
  expect(turnstile.renders).toEqual([
    { parent: slot, sitekey: 'public', action: 'email-code' },
  ]);
  expect(api.paths()).toEqual([
    '/api/auth/request-code',
    '/api/auth/request-code',
  ]);
  expect(home.dialog.open).toBe(true);
});

test('a Turnstile check that fails on the card says so and sends nothing more', async () => {
  const turnstile = stubTurnstile('error');
  cleanups.unshift(() => turnstile.restore());
  const home = mount();
  api.replies['/api/auth/request-code'] = [challengeReply];
  await home.sendEmail('ada@example.com');
  expect(home.alerts()).toEqual([
    "Verification check couldn't load. Please try again.",
  ]);
  expect(api.paths()).toEqual(['/api/auth/request-code']);
  expect(home.dialog.open).toBe(false);
});

test('a tab returned home because its session ended says so, once, with nothing of the owner left', async () => {
  storeLocal({ user: summaryUser });
  syncStorage.markSaved('version-1', summaryUser);
  ownerSession.start();
  try {
    api.replies['/api/timeline?background=1'] = [
      jsonReply({ error: 'private' }, 401),
    ];
    await readTimeline({ background: true });
    expect(window.sessionStorage.length).toBe(0);

    const home = mount();
    const notice = home.view.$('[data-session-notice]');
    expect(notice?.textContent).toBe(
      'Your session ended. Sign in again to continue.',
    );
    expect(notice?.getAttribute('role')).toBe('status');
    expect(home.view.$('form[data-continue-email]')).not.toBeNull();
    expect(mount().view.$('[data-session-notice]')).toBeNull();
  } finally {
    ownerSession.stop();
    cleanTabRefresh.stop();
  }
});

test('home shows no session notice on an ordinary visit', () => {
  expect(mount().view.$('[data-session-notice]')).toBeNull();
});

test('returning with a local Resume over a cap from before the caps shows the cap error and offers no save over Latest', async () => {
  storeLocal({
    user: {
      ...summaryUser,
      education: ['a', 'b', 'c', 'd'].map((educationId) => ({ educationId })),
    },
  });
  const home = mount();
  await verify(home, VERSION);
  expect(home.dialog.open).toBe(true);
  expect(home.dialog.textContent).toContain('You can add up to three schools.');
  expect(home.button('Save this resume as my latest version')).toBeUndefined();
  expect(home.button('Use my saved resume')).toBeDefined();
  expect(home.button('Keep working here')).toBeDefined();
  expect(api.calls).toHaveLength(2);
});

test('an unfamiliar Sign-in email over unsaved local work asks before that work is tied to the email', async () => {
  storeLocal({ user: summaryUser });
  const stored = window.sessionStorage.getItem(STORAGE_KEY);
  const home = mount();
  await verify(home, null);

  expect(home.dialog.open).toBe(true);
  expect(home.dialog.textContent).toContain(
    'No saved resume for this email yet',
  );
  expect(window.sessionStorage.getItem(SYNC_KEY)).toBeNull();
  expect(api.paths()).toEqual([
    '/api/auth/request-code',
    '/api/auth/verify-code',
  ]);

  api.replies['/api/auth/sign-out'] = [jsonReply({ ok: true })];
  await home.click('Keep working here without saving');
  expect(home.dialog.open).toBe(false);
  expect(api.paths().slice(2)).toEqual(['/api/auth/sign-out']);
  expect(window.sessionStorage.getItem(STORAGE_KEY)).toBe(stored);
  expect(window.sessionStorage.getItem(SYNC_KEY)).toBeNull();
  expect(syncStorage.owner()).toBeUndefined();

  syncRunner.start();
  await new Promise((done) => setTimeout(done, 0));
  expect(api.paths().slice(3)).toEqual([]);
});

test('an unfamiliar Sign-in email can take the local work once the owner says so', async () => {
  storeLocal({ user: summaryUser });
  const home = mount();
  await verify(home, null);
  api.replies['/api/timeline/versions'] = [
    jsonReply({ latest: { ...VERSION } }, 201),
  ];
  await home.click('Save this resume under this email');
  await new Promise((done) => setTimeout(done, 0));
  expect(home.dialog.open).toBe(false);
  expect(api.calls.at(-1)).toEqual({
    method: 'POST',
    path: '/api/timeline/versions',
    body: { saveId: expect.any(String), resume: summaryUser },
  });
  expect(home.navigations).toEqual(['/summary']);
});

test('an unfamiliar Sign-in email over an over-cap local Resume shows the cap error and offers no save', async () => {
  storeLocal({
    user: {
      ...summaryUser,
      education: ['a', 'b', 'c', 'd'].map((educationId) => ({ educationId })),
    },
  });
  const home = mount();
  await verify(home, null);

  expect(home.dialog.open).toBe(true);
  expect(home.dialog.textContent).toContain(
    'No saved resume for this email yet',
  );
  expect(home.dialog.textContent).toContain('You can add up to three schools.');
  expect(home.button('Save this resume under this email')).toBeUndefined();
  expect(home.button('Keep working here without saving')).toBeDefined();
  expect(api.calls).toHaveLength(2);
});

test('an unfamiliar Sign-in email over a Draft-only local Resume offers no save', async () => {
  storeLocal({ drafts: { education: { schoolName: 'Draft School' } } });
  const home = mount();
  await verify(home, null);

  expect(home.dialog.open).toBe(true);
  expect(home.dialog.textContent).toContain(
    'No saved resume for this email yet',
  );
  expect(home.button('Save this resume under this email')).toBeUndefined();
  expect(home.button('Keep working here without saving')).toBeDefined();
  expect(api.calls).toHaveLength(2);
});
