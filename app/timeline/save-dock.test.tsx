import { afterEach, beforeEach, expect, test } from 'bun:test';
import type { Handle } from 'remix/component';
import { render } from 'remix/component/test';
import {
  jsonReply as json,
  manualClock,
  OWNER_TAG,
  type Reply,
  stubApi,
  stubTurnstile,
} from '../../test/api-stub.ts';
import { summaryUser } from '../../test/builder-fixtures.ts';
import { STORAGE_KEY, type User } from '../user.ts';
import { ownerSession, SESSION_CHANNEL } from './owner-session.ts';
import { SaveDock, SAVE_DOCK_HEIGHT_VAR } from './save-dock.tsx';
import { syncRunner } from './sync-runner.ts';
import { SYNC_KEY, syncStorage } from './sync-state.ts';

const VERSION = {
  id: 'version-1',
  createdAt: '2026-12-20T12:00:00.000Z',
  description: 'First version',
};
const WRONG_CODE = "That code didn't work. Check the code and try again.";
const INVALID_CODE = 'This code is no longer valid. Send a new code.';

let api: ReturnType<typeof stubApi>;
let clock = manualClock();
const cleanups: (() => void)[] = [];
const calls = () => api.calls.map(({ path, body }) => ({ path, body }));

beforeEach(() => {
  api = stubApi();
  clock = manualClock();
  window.sessionStorage.clear();
});

afterEach(() => {
  for (const cleanup of cleanups.splice(0)) cleanup();
  syncRunner.stop();
  api.restore();
  window.sessionStorage.clear();
});

function store(user: User, drafts: Record<string, unknown> = {}) {
  window.sessionStorage.setItem(
    STORAGE_KEY,
    JSON.stringify({
      version: 1,
      timestamp: '2026-12-20T12:00:00.000Z',
      user,
      drafts,
    }),
  );
}

function mount(initial: User = summaryUser) {
  let current = initial;
  let navigations: string[] = [];
  if (window.sessionStorage.getItem(STORAGE_KEY) === null) store(initial);
  let update = async () => {};
  function Harness(handle: Handle) {
    update = async () => {
      await handle.update();
    };
    return () => (
      <SaveDock
        user={current}
        clock={clock}
        navigate={async (path) => {
          navigations = [...navigations, path];
        }}
      />
    );
  }
  const view = render(<Harness />);
  cleanups.push(view.cleanup);
  const dialog = view.$('dialog') as HTMLDialogElement;
  dialog.showModal = () => dialog.setAttribute('open', '');
  dialog.close = () => dialog.removeAttribute('open');
  const settle = () => new Promise((done) => setTimeout(done, 0));
  const button = (label: string) =>
    [...view.container.querySelectorAll('button')].find(
      (candidate) => candidate.textContent?.trim() === label,
    ) as HTMLButtonElement | undefined;
  async function click(label: string) {
    const target = button(label);
    if (!target) throw new Error(`No "${label}" button`);
    await view.act(async () => {
      target.click();
      await settle();
    });
  }
  async function submit(form: string, field: string, value?: string) {
    const element = view.$(form) as HTMLFormElement;
    if (value !== undefined)
      (element.querySelector(`[name="${field}"]`) as HTMLInputElement).value =
        value;
    await view.act(async () => {
      element.dispatchEvent(
        new Event('submit', { bubbles: true, cancelable: true }),
      );
      await settle();
    });
  }
  return {
    view,
    dialog,
    get navigations() {
      return navigations;
    },
    button,
    click,
    tick: (ms: number) =>
      view.act(async () => {
        clock.advance(ms);
        await settle();
      }),
    status: () => view.$('[data-save-status]')?.textContent,
    text: () => view.container.textContent ?? '',
    alerts: () =>
      [...view.container.querySelectorAll('[role="alert"]')].map(
        (alert) => alert.textContent,
      ),
    sendEmail: (email?: string) =>
      submit('form[data-save-email]', 'email', email),
    enterCode: (code: string) => submit('dialog form', 'code', code),
    async edit(next: User) {
      current = next;
      store(next);
      await view.act(update);
    },
  };
}

async function openPopup(dock: ReturnType<typeof mount>, email?: string) {
  api.replies['/api/auth/request-code'] = [
    json({ challengeId: 'challenge-1' }),
  ];
  await dock.click('Save my progress');
  await dock.sendEmail(email);
}

test('an anonymous builder sees Not saved and Save my progress, and nothing is sent', () => {
  const dock = mount();
  expect(dock.status()).toBe('Not saved');
  expect(dock.button('Save my progress')).toBeDefined();
  expect(dock.view.$('input[name="email"]')).toBeNull();
  expect(dock.dialog.open).toBe(false);
  expect(calls()).toEqual([]);
  expect(document.querySelector('script[src]')).toBeNull();
});

test('the email drawer prefills the contact email, lists the Sections, and discloses before submit', async () => {
  const dock = mount();
  await dock.click('Save my progress');
  const form = dock.view.$('form[data-save-email]') as HTMLFormElement;
  const input = form.querySelector('input[name="email"]') as HTMLInputElement;
  expect(input.value).toBe('ada@example.com');
  expect(input.type).toBe('email');
  expect(input.getAttribute('autocomplete')).toBe('email');
  expect(form.querySelector('[data-save-sections]')?.textContent).toBe(
    'Includes: Info, Experience, Education, Skills',
  );

  const disclosure = form.querySelector('[data-save-disclosure]') as Element;
  expect(disclosure.textContent).toContain(
    'Nothing uploads until you enter your code.',
  );
  expect(disclosure.textContent).toContain('6 months');
  expect(disclosure.textContent).toContain('delete');
  const privacy = disclosure.querySelector('a') as HTMLAnchorElement;
  expect(privacy.textContent).toBe('Privacy');
  expect(privacy.getAttribute('href')).toBe('/privacy');
  const submit = form.querySelector('button[type="submit"]') as Element;
  expect(
    disclosure.compareDocumentPosition(submit) &
      Node.DOCUMENT_POSITION_FOLLOWING,
  ).toBeTruthy();
  expect(submit.previousElementSibling).toBe(disclosure);
  expect(calls()).toEqual([]);
});

test('before Info is submitted the email starts empty', async () => {
  const dock = mount({ summary: { summary: 'A short summary of my work.' } });
  await dock.click('Save my progress');
  expect((dock.view.$('input[name="email"]') as HTMLInputElement).value).toBe(
    '',
  );
  expect(dock.view.$('[data-save-sections]')?.textContent).toBe(
    'Includes: Summary',
  );
});

test('with no submitted Section there is nothing to save yet', async () => {
  const dock = mount({});
  await dock.click('Save my progress');
  expect(dock.text()).toContain('Finish a Section to save your progress.');
  expect(dock.view.$('form[data-save-email]')).toBeNull();
  expect(calls()).toEqual([]);
});

test('submitting a Sign-in email sends only the email and opens the code popup', async () => {
  const dock = mount();
  await openPopup(dock, 'ada.signin@example.com');
  expect(calls()).toEqual([
    {
      path: '/api/auth/request-code',
      body: { email: 'ada.signin@example.com' },
    },
  ]);
  expect(dock.dialog.open).toBe(true);
  const code = dock.dialog.querySelector(
    'input[name="code"]',
  ) as HTMLInputElement;
  expect(code.getAttribute('inputmode')).toBe('numeric');
  expect(code.getAttribute('autocomplete')).toBe('one-time-code');
  expect(dock.dialog.textContent).toContain('ada.signin@example.com');
  expect(window.sessionStorage.getItem(SYNC_KEY)).toBeNull();
  expect(dock.status()).toBe('Not saved');
});

test('an email that is not an address is refused in the drawer without a request', async () => {
  const dock = mount();
  await dock.click('Save my progress');
  await dock.sendEmail('ada at example');
  expect(calls()).toEqual([]);
  expect(dock.alerts()).toEqual([
    'Check that your email address is entered correctly.',
  ]);
  expect(dock.dialog.open).toBe(false);
});

test.each([
  [400, 'Check that your email address is entered correctly.'],
  [502, "We couldn't send the code right now. Please try again."],
  [503, "We couldn't send the code right now. Please try again."],
])(
  'a %i from request-code shows safe copy and keeps the drawer',
  async (status, message) => {
    const dock = mount();
    api.replies['/api/auth/request-code'] = [
      json({ error: 'private provider detail' }, status),
    ];
    await dock.click('Save my progress');
    await dock.sendEmail();
    expect(dock.alerts()).toEqual([message]);
    expect(dock.text()).not.toContain('private provider detail');
    expect(dock.dialog.open).toBe(false);
    expect(dock.status()).toBe('Not saved');
  },
);

test('a verified code uploads the submitted Sections as the first version and shows Saved', async () => {
  store(summaryUser, { experience: { jobTitle: 'Unfinished' } });
  const stored = window.sessionStorage.getItem(STORAGE_KEY);
  const dock = mount();
  await openPopup(dock);
  api.replies['/api/auth/verify-code'] = [
    json({ latest: null, owner: OWNER_TAG }),
  ];
  api.replies['/api/timeline/versions'] = [json({ latest: VERSION }, 201)];
  await dock.enterCode(' 123-456 ');

  expect(calls().slice(1)).toEqual([
    {
      path: '/api/auth/verify-code',
      body: {
        email: 'ada@example.com',
        challengeId: 'challenge-1',
        code: '123456',
      },
    },
    {
      path: '/api/timeline/versions',
      body: { saveId: expect.any(String), resume: summaryUser },
    },
  ]);
  expect(JSON.stringify(calls())).not.toContain('Unfinished');
  expect(api.headers.at(-1)?.get('X-SCC-Owner')).toBe(OWNER_TAG);
  expect(dock.dialog.open).toBe(false);
  expect(dock.status()).toBe('Saved');
  expect(dock.button('Save my progress')).toBeUndefined();
  expect(window.sessionStorage.getItem(STORAGE_KEY)).toBe(stored);
});

test('a Section edited while the first version uploads follows in one more save', async () => {
  const dock = mount();
  await openPopup(dock);
  api.replies['/api/auth/verify-code'] = [
    json({ latest: null, owner: OWNER_TAG }),
  ];
  let finish = (_: Response) => {};
  api.replies['/api/timeline/versions'] = [
    () => new Promise<Response>((resolve) => (finish = resolve)),
    json({ latest: { ...VERSION, id: 'version-2' } }, 201),
  ];
  await dock.enterCode('123456');
  expect(dock.dialog.open).toBe(false);
  expect(dock.status()).toBe('Saving…');
  expect(dock.button('Retry')).toBeUndefined();

  const edited: User = {
    ...summaryUser,
    summary: { summary: 'Written while the first version was on its way.' },
  };
  await dock.edit(edited);
  syncRunner.trigger();
  expect(calls().at(-1)?.body?.resume).toEqual(summaryUser);

  await dock.view.act(async () => {
    finish(Response.json({ latest: VERSION }, { status: 201 }));
    await new Promise((done) => setTimeout(done, 0));
  });
  expect(calls().at(-1)?.body).toEqual({
    saveId: expect.any(String),
    baseVersionId: 'version-1',
    resume: edited,
  });
  expect(dock.status()).toBe('Saved');
});

test('a code that is not six digits is refused in the popup without a request', async () => {
  const dock = mount();
  await openPopup(dock);
  await dock.enterCode('12345');
  expect(calls()).toHaveLength(1);
  expect(dock.alerts()).toEqual(['Enter the 6-digit code.']);
  expect(dock.dialog.open).toBe(true);
});

test('a wrong code can be tried again', async () => {
  const dock = mount();
  await openPopup(dock);
  api.replies['/api/auth/verify-code'] = [
    json({ error: 'Verification code did not match' }, 400),
    json({ latest: null, owner: OWNER_TAG }),
  ];
  api.replies['/api/timeline/versions'] = [json({ latest: VERSION }, 201)];
  await dock.enterCode('111111');
  expect(dock.alerts()).toEqual([WRONG_CODE]);
  expect(dock.dialog.open).toBe(true);
  expect(dock.status()).toBe('Not saved');
  await dock.enterCode('123456');
  expect(dock.status()).toBe('Saved');
});

test('a code that is no longer valid can only be replaced, and the new code verifies', async () => {
  const dock = mount();
  await openPopup(dock);
  api.replies['/api/auth/verify-code'] = [
    json({ error: 'gone' }, 410),
    json({ latest: null, owner: OWNER_TAG }),
  ];
  await dock.enterCode('111111');
  expect(dock.alerts()).toEqual([INVALID_CODE]);
  expect(
    dock.dialog
      .querySelector('button[type="submit"]')
      ?.hasAttribute('disabled'),
  ).toBe(true);

  api.replies['/api/auth/request-code'] = [
    json({ challengeId: 'challenge-2' }),
  ];
  api.replies['/api/timeline/versions'] = [json({ latest: VERSION }, 201)];
  await dock.tick(60_000);
  await dock.click('Send a new code');
  expect(calls().at(-1)).toEqual({
    path: '/api/auth/request-code',
    body: { email: 'ada@example.com' },
  });
  expect(dock.alerts()).toEqual([]);
  await dock.enterCode('654321');
  expect(calls().at(-2)?.body).toEqual({
    email: 'ada@example.com',
    challengeId: 'challenge-2',
    code: '654321',
  });
  expect(dock.status()).toBe('Saved');
});

test('a verification the Worker cannot complete keeps the popup and the local work', async () => {
  const dock = mount();
  await openPopup(dock);
  api.replies['/api/auth/verify-code'] = [json({ error: 'private' }, 500)];
  await dock.enterCode('123456');
  expect(dock.alerts()).toEqual([
    "We couldn't check the code right now. Please try again.",
  ]);
  expect(dock.dialog.open).toBe(true);
  expect(dock.status()).toBe('Not saved');
});

test('cancelling the popup discards the challenge on the Worker and stays local', async () => {
  const dock = mount();
  await openPopup(dock);
  api.replies['/api/auth/cancel-code'] = [json({ ok: true })];
  await dock.click('Cancel');
  expect(calls().at(-1)).toEqual({
    path: '/api/auth/cancel-code',
    body: { email: 'ada@example.com', challengeId: 'challenge-1' },
  });
  expect(dock.dialog.open).toBe(false);
  expect(dock.status()).toBe('Not saved');
  expect(window.sessionStorage.getItem(SYNC_KEY)).toBeNull();
});

test('dismissing the popup with Escape cancels the challenge too', async () => {
  const dock = mount();
  await openPopup(dock);
  api.replies['/api/auth/cancel-code'] = [json({ ok: true })];
  await dock.view.act(async () => {
    dock.dialog.dispatchEvent(new Event('cancel', { cancelable: true }));
    await new Promise((done) => setTimeout(done, 0));
  });
  expect(calls().at(-1)?.path).toBe('/api/auth/cancel-code');
  expect(dock.dialog.open).toBe(false);
});

test('a first version that fails to upload shows Unsaved changes with a Retry that saves it', async () => {
  const dock = mount();
  await openPopup(dock);
  api.replies['/api/auth/verify-code'] = [
    json({ latest: null, owner: OWNER_TAG }),
  ];
  api.replies['/api/timeline/versions'] = [json({ error: 'private' }, 500)];
  await dock.enterCode('123456');
  expect(dock.dialog.open).toBe(false);
  expect(dock.status()).toBe('Unsaved changes');
  expect(window.sessionStorage.getItem(STORAGE_KEY)).toContain('Lovelace');

  api.replies['/api/timeline/versions'] = [json({ latest: VERSION }, 200)];
  await dock.click('Retry');
  expect(calls().at(-1)?.body?.saveId).toBe(calls().at(-2)?.body?.saveId);
  expect(dock.status()).toBe('Saved');
  expect(dock.button('Retry')).toBeUndefined();
});

test('a full Resume timeline asks the owner to delete older versions and keeps the local edits', async () => {
  const dock = mount();
  await openPopup(dock);
  api.replies['/api/auth/verify-code'] = [
    json({ latest: null, owner: OWNER_TAG }),
  ];
  api.replies['/api/timeline/versions'] = [json({ error: 'private' }, 409)];
  await dock.enterCode('123456');
  expect(dock.status()).toBe('Unsaved changes');
  expect(dock.view.$('[data-save-full]')?.textContent).toBe(
    'Your Resume timeline is full. Delete older versions from your Resume timeline to keep saving. Your changes are still on this device.',
  );
  expect(window.sessionStorage.getItem(STORAGE_KEY)).toContain('Lovelace');

  api.replies['/api/timeline/versions'] = [json({ latest: VERSION }, 201)];
  await dock.click('Retry');
  expect(dock.status()).toBe('Saved');
  expect(dock.view.$('[data-save-full]')).toBeNull();
});

const SAVED_RESUME = { summary: { summary: 'x'.repeat(60) } };

async function verifyIntoHistory(dock: ReturnType<typeof mount>) {
  await openPopup(dock);
  api.replies['/api/auth/verify-code'] = [
    json({ latest: VERSION, owner: OWNER_TAG }),
  ];
  await dock.enterCode('123456');
}

test('an email that already owns a Resume timeline asks before either copy changes', async () => {
  store(summaryUser);
  const kept = window.sessionStorage.getItem(STORAGE_KEY);
  const dock = mount();
  await verifyIntoHistory(dock);

  expect(calls().map(({ path }) => path)).toEqual([
    '/api/auth/request-code',
    '/api/auth/verify-code',
  ]);
  expect(dock.dialog.open).toBe(true);
  expect(dock.dialog.querySelector('input[name="code"]')).toBeNull();
  expect(dock.dialog.textContent).toContain('First version');
  expect(dock.dialog.querySelector('time')?.getAttribute('datetime')).toBe(
    VERSION.createdAt,
  );
  for (const choice of [
    'Save this resume as my latest version',
    'Use my saved resume',
    'Keep working here',
  ])
    expect(dock.button(choice)).toBeDefined();
  expect(dock.status()).toBe('Not saved');
  expect(window.sessionStorage.getItem(SYNC_KEY)).toBeNull();
  expect(window.sessionStorage.getItem(STORAGE_KEY)).toBe(kept);
});

test('keeping the local Resume closes the prompt with nothing uploaded or replaced', async () => {
  const dock = mount();
  await verifyIntoHistory(dock);
  api.replies['/api/auth/sign-out'] = [json({ ok: true })];
  await dock.click('Keep working here');
  expect(api.headers.at(-1)?.get('X-SCC-Owner')).toBe(OWNER_TAG);
  expect(window.sessionStorage.getItem('scc:owner')).toBeNull();
  expect(calls().map(({ path }) => path)).toEqual([
    '/api/auth/request-code',
    '/api/auth/verify-code',
    '/api/auth/sign-out',
  ]);
  expect(dock.dialog.open).toBe(false);
  expect(dock.status()).toBe('Not saved');
  expect(window.sessionStorage.getItem(SYNC_KEY)).toBeNull();
  expect(dock.navigations).toEqual([]);
});

test('saving the local Resume into existing history makes it the new Latest on top of the saved one', async () => {
  const dock = mount();
  await verifyIntoHistory(dock);
  const next = { ...VERSION, id: 'version-2', description: 'Added Skills' };
  api.replies['/api/timeline/versions'] = [
    json({ error: 'private' }, 500),
    json({ latest: next }, 201),
  ];
  await dock.click('Save this resume as my latest version');
  expect(dock.dialog.open).toBe(true);
  expect(dock.alerts()).toEqual([
    "We couldn't save your resume right now. Please try again.",
  ]);
  expect(dock.status()).toBe('Not saved');

  await dock.click('Save this resume as my latest version');
  const saves = calls().filter(({ path }) => path === '/api/timeline/versions');
  expect(saves[0].body).toEqual({
    saveId: expect.any(String),
    baseVersionId: 'version-1',
    resume: summaryUser,
  });
  expect(saves[1].body).toEqual(saves[0].body);
  expect(dock.dialog.open).toBe(false);
  expect(dock.status()).toBe('Saved');
  expect(dock.navigations).toEqual([]);
});

test('saving the local Resume into a full Resume timeline says the timeline is full', async () => {
  const dock = mount();
  await verifyIntoHistory(dock);
  api.replies['/api/timeline/versions'] = [json({ error: 'private' }, 409)];
  await dock.click('Save this resume as my latest version');
  expect(dock.dialog.open).toBe(true);
  expect(dock.alerts()).toEqual([
    'Your Resume timeline is full. Delete older versions from your Resume timeline to keep saving. Your changes are still on this device.',
  ]);
  expect(dock.status()).toBe('Not saved');
});

test('a saved Resume that changed while choosing is shown again before anything is saved', async () => {
  const dock = mount();
  await verifyIntoHistory(dock);
  const newer = { ...VERSION, id: 'version-9', description: 'Updated Summary' };
  api.replies['/api/timeline/versions'] = [
    json({ error: 'stale', latest: newer }, 412),
    json({ latest: { ...newer, id: 'version-10' } }, 201),
  ];
  api.replies['/api/timeline'] = [json({ versions: [VERSION, newer] })];
  await dock.click('Save this resume as my latest version');
  expect(dock.dialog.open).toBe(true);
  expect(dock.dialog.textContent).toContain('Updated Summary');
  expect(dock.alerts()).toEqual([
    'Your saved resume just changed on another device. Choose again.',
  ]);

  await dock.click('Save this resume as my latest version');
  expect(calls().at(-1)?.body).toMatchObject({ baseVersionId: 'version-9' });
  expect(dock.status()).toBe('Saved');
});

test('switching to the saved Latest replaces the local Resume only after confirming the loss', async () => {
  store(summaryUser, { experience: { jobTitle: 'Unfinished' } });
  const stored = window.sessionStorage.getItem(STORAGE_KEY);
  const dock = mount();
  await verifyIntoHistory(dock);
  await dock.click('Use my saved resume');
  expect(calls()).toHaveLength(2);
  expect(window.sessionStorage.getItem(STORAGE_KEY)).toBe(stored);
  expect(dock.dialog.textContent).toContain('will be lost');

  await dock.click('Back');
  expect(dock.button('Keep working here')).toBeDefined();
  expect(calls()).toHaveLength(2);

  await dock.click('Use my saved resume');
  api.replies['/api/timeline/versions/version-1'] = [
    json({ error: 'private' }, 500),
    json({ version: VERSION, resume: SAVED_RESUME }),
  ];
  await dock.click('Replace the resume in this tab');
  expect(dock.alerts()).toEqual([
    "We couldn't load your saved resume right now. Please try again.",
  ]);
  expect(window.sessionStorage.getItem(STORAGE_KEY)).toBe(stored);
  expect(dock.navigations).toEqual([]);

  await dock.click('Replace the resume in this tab');
  expect(calls().at(-1)).toEqual({
    path: '/api/timeline/versions/version-1',
    body: undefined,
  });
  const envelope = JSON.parse(window.sessionStorage.getItem(STORAGE_KEY)!);
  expect(envelope.user).toEqual(SAVED_RESUME);
  expect(envelope.drafts).toEqual({});
  expect(JSON.parse(window.sessionStorage.getItem(SYNC_KEY)!)).toMatchObject({
    baseVersionId: 'version-1',
  });
  expect(dock.dialog.open).toBe(false);
  expect(dock.navigations).toEqual(['/timeline']);
  expect(
    calls().filter(({ path }) => path === '/api/timeline/versions'),
  ).toEqual([]);
});

test('dismissing the conflict prompt with Escape keeps the local Resume and ends the session', async () => {
  const dock = mount();
  await verifyIntoHistory(dock);
  api.replies['/api/auth/sign-out'] = [json({ ok: true })];
  await dock.view.act(async () => {
    dock.dialog.dispatchEvent(new Event('cancel', { cancelable: true }));
    await new Promise((done) => setTimeout(done, 0));
  });
  expect(calls().at(-1)?.path).toBe('/api/auth/sign-out');
  expect(calls()).toHaveLength(3);
  expect(dock.dialog.open).toBe(false);
  expect(dock.status()).toBe('Not saved');
});

test('leaving the page while the conflict prompt is open drops the verification and ends the session', async () => {
  const dock = mount();
  await verifyIntoHistory(dock);
  api.replies['/api/auth/sign-out'] = [json({ ok: true })];
  dock.view.cleanup();
  await new Promise((done) => setTimeout(done, 0));
  expect(calls().at(-1)?.path).toBe('/api/auth/sign-out');
  expect(api.headers.at(-1)?.get('X-SCC-Owner')).toBe(OWNER_TAG);
  expect(window.sessionStorage.getItem('scc:owner')).toBeNull();
  expect(window.sessionStorage.getItem(STORAGE_KEY)).not.toBeNull();
});

test('a session that ends while the conflict prompt is open closes the prompt and clears the tab', async () => {
  ownerSession.start();
  cleanups.push(() => ownerSession.stop());
  const dock = mount();
  await verifyIntoHistory(dock);
  api.replies['/api/timeline/versions'] = [json({ error: 'private' }, 401)];
  await dock.click('Save this resume as my latest version');
  expect(dock.dialog.open).toBe(false);
  expect(dock.text()).not.toContain('First version');
  expect(window.sessionStorage.getItem('scc:owner')).toBeNull();
  expect(window.sessionStorage.getItem(STORAGE_KEY)).toBeNull();
});

test('a signed-in owner reaches the Resume timeline from the dock', async () => {
  const dock = mount();
  expect(dock.view.$('a[href="/timeline"]')).toBeNull();
  await openPopup(dock);
  api.replies['/api/auth/verify-code'] = [
    json({ latest: null, owner: OWNER_TAG }),
  ];
  api.replies['/api/timeline/versions'] = [json({ latest: VERSION }, 201)];
  await dock.enterCode('123456');
  expect(dock.view.$('a[href="/timeline"]')?.textContent).toBe(
    'Resume timeline',
  );
});

test('a signed-in tab reads its status from session storage on the next page', async () => {
  const first = mount();
  await openPopup(first);
  api.replies['/api/auth/verify-code'] = [
    json({ latest: null, owner: OWNER_TAG }),
  ];
  api.replies['/api/timeline/versions'] = [json({ latest: VERSION }, 201)];
  await first.enterCode('123456');

  const next = mount();
  expect(next.status()).toBe('Saved');
  const later = mount({ ...summaryUser, education: [] });
  expect(later.status()).toBe('Unsaved changes');
});

const storedKeys = () =>
  [STORAGE_KEY, 'scc:user:backup', SYNC_KEY].filter(
    (key) => window.sessionStorage.getItem(key) !== null,
  );
const EDITED: User = {
  ...summaryUser,
  summary: { summary: 'Edited after the last save.' },
};
function signedInDock(saved: User, current: User = saved) {
  store(current);
  syncStorage.markSaved('version-1', saved);
  return mount(current);
}

test('Sign out on a saved tab revokes the session, clears the browser tab and returns home', async () => {
  const dock = signedInDock(summaryUser);
  expect(dock.status()).toBe('Saved');
  api.replies['/api/auth/sign-out'] = [json({ ok: true })];
  await dock.click('Sign out');
  expect(calls()).toEqual([{ path: '/api/auth/sign-out', body: {} }]);
  expect(storedKeys()).toEqual([]);
  expect(dock.navigations).toEqual(['/']);
  expect(dock.status()).toBe('Not saved');
  expect(dock.button('Sign out')).toBeUndefined();
});

test('an anonymous builder has no Sign out', () => {
  expect(mount().button('Sign out')).toBeUndefined();
});

test('Sign out with unsaved changes offers Retry save, discarding them, or Cancel', async () => {
  const dock = signedInDock(summaryUser, EDITED);
  expect(dock.status()).toBe('Unsaved changes');
  await dock.click('Sign out');
  const prompt = () => dock.view.$('[data-sign-out-prompt]');
  expect(prompt()?.textContent).toContain('not saved yet');
  for (const choice of [
    'Retry save',
    'Sign out and discard unsaved changes',
    'Cancel',
  ])
    expect(dock.button(choice)).toBeDefined();
  expect(calls()).toEqual([]);

  await dock.click('Cancel');
  expect(prompt()).toBeNull();
  expect(storedKeys()).toEqual([STORAGE_KEY, SYNC_KEY]);
  expect(calls()).toEqual([]);

  await dock.click('Sign out');
  api.replies['/api/timeline/versions'] = [
    json({ latest: { ...VERSION, id: 'version-2' } }, 201),
  ];
  await dock.click('Retry save');
  expect(calls().map(({ path }) => path)).toEqual(['/api/timeline/versions']);
  expect(dock.status()).toBe('Saved');
  expect(prompt()?.textContent).toContain('Your changes are saved.');
  expect(dock.button('Sign out and discard unsaved changes')).toBeUndefined();
  expect(storedKeys()).toEqual([STORAGE_KEY, SYNC_KEY]);
});

test('Sign out and discard unsaved changes signs out without saving them', async () => {
  const dock = signedInDock(summaryUser, EDITED);
  await dock.click('Sign out');
  api.replies['/api/auth/sign-out'] = [json({ ok: true })];
  await dock.click('Sign out and discard unsaved changes');
  expect(calls()).toEqual([{ path: '/api/auth/sign-out', body: {} }]);
  expect(storedKeys()).toEqual([]);
  expect(dock.navigations).toEqual(['/']);
});

const CHECK_FAILED = "Verification check couldn't load. Please try again.";
const BUSY = 'Verification is temporarily busy. Please try again later.';
const ADDRESS_LIMITED = 'Too many codes sent to this email. Try again later.';
const challengeReply: Reply = () =>
  Response.json(
    { error: 'Verification required.' },
    { status: 401, headers: { 'X-SCC-Turnstile': 'public' } },
  );
const SUPPRESSED =
  "We can't send verification codes to this email address. Try a different email address.";
const refusal =
  (status: number, code: string, retryAfter?: string): Reply =>
  () =>
    Response.json(
      { error: 'private worker detail', code },
      { status, headers: retryAfter ? { 'Retry-After': retryAfter } : {} },
    );
const turnstileScripts = () =>
  document.querySelectorAll('script[src*="challenges.cloudflare.com"]').length;

function withTurnstile(outcome?: 'proof' | 'error') {
  const turnstile = stubTurnstile(outcome);
  cleanups.unshift(() => turnstile.restore());
  return turnstile;
}

test('the Turnstile widget renders inline in the drawer only once a code is asked for', async () => {
  const turnstile = withTurnstile();
  const dock = mount();
  await dock.click('Save my progress');
  expect(turnstile.renders).toEqual([]);
  expect(turnstileScripts()).toBe(0);
  const slot = dock.view.$('form[data-save-email] [data-email-check]');
  expect(slot?.childElementCount).toBe(0);

  api.replies['/api/auth/request-code'] = [
    challengeReply,
    json({ challengeId: 'challenge-1' }),
  ];
  await dock.sendEmail();
  expect(turnstile.renders).toEqual([
    { parent: slot, sitekey: 'public', action: 'email-code' },
  ]);
  expect(api.headers.map((headers) => headers.get('X-SCC-Turnstile'))).toEqual([
    null,
    'proof-1',
  ]);
  expect(calls().map(({ body }) => body)).toEqual([
    { email: 'ada@example.com' },
    { email: 'ada@example.com' },
  ]);
  expect(turnstile.live()).toBe(0);
  expect(dock.dialog.open).toBe(true);
});

test('a Turnstile check that fails keeps the drawer, the local Resume and safe copy', async () => {
  const turnstile = withTurnstile('error');
  const dock = mount();
  const stored = window.sessionStorage.getItem(STORAGE_KEY);
  api.replies['/api/auth/request-code'] = [challengeReply];
  await dock.click('Save my progress');
  await dock.sendEmail();
  expect(dock.alerts()).toEqual([CHECK_FAILED]);
  expect(calls()).toHaveLength(1);
  expect(turnstile.live()).toBe(0);
  expect(dock.dialog.open).toBe(false);
  expect(dock.status()).toBe('Not saved');
  expect(window.sessionStorage.getItem(STORAGE_KEY)).toBe(stored);
  expect(dock.view.$('form[data-save-email]')).not.toBeNull();

  api.replies['/api/auth/request-code'] = [challengeReply];
  await dock.sendEmail();
  expect(turnstile.renders).toHaveLength(2);
});

test.each([
  ['the Worker cannot reach Turnstile', refusal(503, 'check-unavailable')],
  ['the Worker refuses the token', challengeReply],
])('when %s the drawer says the check could not load', async (_name, reply) => {
  withTurnstile();
  const dock = mount();
  api.replies['/api/auth/request-code'] = [challengeReply, reply];
  await dock.click('Save my progress');
  await dock.sendEmail();
  expect(dock.alerts()).toEqual([CHECK_FAILED]);
  expect(dock.text()).not.toContain('private worker detail');
  expect(calls()).toHaveLength(2);
  expect(dock.dialog.open).toBe(false);
});

test('Send a new code counts down the 60-second cooldown before it can be used', async () => {
  const dock = mount();
  await openPopup(dock);
  expect(dock.button('Send a new code')).toBeUndefined();
  expect(dock.button('Resend in 60s')?.disabled).toBe(true);
  await dock.tick(18_000);
  expect(dock.button('Resend in 42s')?.disabled).toBe(true);
  await dock.click('Resend in 42s');
  expect(calls()).toHaveLength(1);
  await dock.tick(41_000);
  expect(dock.button('Resend in 1s')?.disabled).toBe(true);
  await dock.tick(1000);
  expect(dock.button('Send a new code')?.disabled).toBe(false);
  expect(clock.running()).toBe(0);

  api.replies['/api/auth/request-code'] = [
    json({ challengeId: 'challenge-2' }),
  ];
  await dock.click('Send a new code');
  expect(dock.button('Resend in 60s')?.disabled).toBe(true);
});

test('a resend the Worker is still cooling down shows its Retry-After as the countdown', async () => {
  const dock = mount();
  await openPopup(dock);
  await dock.tick(60_000);
  api.replies['/api/auth/request-code'] = [refusal(429, 'cooldown', '42')];
  await dock.click('Send a new code');
  expect(dock.alerts()).toEqual([]);
  expect(dock.button('Resend in 42s')?.disabled).toBe(true);
  await dock.tick(2000);
  expect(dock.button('Resend in 40s')?.disabled).toBe(true);
  expect(dock.dialog.open).toBe(true);
});

test('the countdown stops with the popup', async () => {
  const dock = mount();
  await openPopup(dock);
  expect(clock.running()).toBe(1);
  api.replies['/api/auth/cancel-code'] = [json({ ok: true })];
  await dock.click('Cancel');
  expect(clock.running()).toBe(0);
});

test('a resend renders its Turnstile widget inside the popup', async () => {
  const turnstile = withTurnstile();
  const dock = mount();
  await openPopup(dock);
  await dock.tick(60_000);
  api.replies['/api/auth/request-code'] = [
    challengeReply,
    json({ challengeId: 'challenge-2' }),
  ];
  await dock.click('Send a new code');
  expect(turnstile.renders).toEqual([
    {
      parent: dock.dialog.querySelector('[data-email-check]'),
      sitekey: 'public',
      action: 'email-code',
    },
  ]);
  expect(api.headers.at(-1)?.get('X-SCC-Turnstile')).toBe('proof-1');
  expect(dock.alerts()).toEqual([]);
});

test('a resend whose Turnstile check fails says so and keeps the popup and its code', async () => {
  withTurnstile('error');
  const dock = mount();
  await openPopup(dock);
  await dock.tick(60_000);
  api.replies['/api/auth/request-code'] = [challengeReply];
  await dock.click('Send a new code');
  expect(dock.alerts()).toEqual([CHECK_FAILED]);
  expect(dock.dialog.open).toBe(true);

  api.replies['/api/auth/verify-code'] = [
    json({ latest: null, owner: OWNER_TAG }),
  ];
  api.replies['/api/timeline/versions'] = [json({ latest: VERSION }, 201)];
  await dock.enterCode('123456');
  expect(calls().at(-2)?.body).toMatchObject({ challengeId: 'challenge-1' });
});

test.each([
  [refusal(429, 'address-limit', '3300'), ADDRESS_LIMITED],
  [refusal(429, 'busy', '45'), BUSY],
  [
    refusal(429, 'cooldown', '42'),
    'Please wait 42 seconds before sending a new code.',
  ],
  [
    refusal(429, 'cooldown', 'Sun, 20 Dec 2026 12:00:42 GMT'),
    'Please wait 42 seconds before sending a new code.',
  ],
])(
  'a rate-limited code request shows safe copy in the drawer',
  async (reply, message) => {
    const dock = mount();
    api.replies['/api/auth/request-code'] = [reply];
    await dock.click('Save my progress');
    await dock.sendEmail();
    expect(dock.alerts()).toEqual([message]);
    expect(dock.text()).not.toContain('private worker detail');
    expect(dock.dialog.open).toBe(false);
    expect(dock.status()).toBe('Not saved');
  },
);

test('a code request in its cooldown counts down live in the drawer, then clears', async () => {
  const dock = mount();
  api.replies['/api/auth/request-code'] = [refusal(429, 'cooldown', '42')];
  await dock.click('Save my progress');
  await dock.sendEmail();
  await dock.tick(2_000);
  expect(dock.alerts()).toEqual([
    'Please wait 40 seconds before sending a new code.',
  ]);
  await dock.tick(40_000);
  expect(dock.alerts()).toEqual([]);
  expect(clock.running()).toBe(0);
});

test.each([
  [refusal(429, 'address-limit', '3300'), ADDRESS_LIMITED],
  [refusal(429, 'busy', '45'), BUSY],
])(
  'a rate-limited resend shows safe copy in the popup',
  async (reply, message) => {
    const dock = mount();
    await openPopup(dock);
    await dock.tick(60_000);
    api.replies['/api/auth/request-code'] = [reply];
    await dock.click('Send a new code');
    expect(dock.alerts()).toEqual([message]);
    expect(dock.button('Send a new code')?.disabled).toBe(false);
  },
);

test('a suppressed Sign-in email is asked for a different address in the drawer, and nothing is uploaded', async () => {
  const dock = mount();
  api.replies['/api/auth/request-code'] = [refusal(422, 'suppressed')];
  await dock.click('Save my progress');
  await dock.sendEmail();
  expect(dock.alerts()).toEqual([SUPPRESSED]);
  expect(dock.text()).not.toContain('private worker detail');
  expect(dock.dialog.open).toBe(false);
  expect(dock.status()).toBe('Not saved');
  expect(calls().map((call) => call.path)).toEqual(['/api/auth/request-code']);
});

test('a Sign-in email suppressed while its code popup is open says so on resend, with no countdown', async () => {
  const dock = mount();
  await openPopup(dock);
  await dock.tick(60_000);
  api.replies['/api/auth/request-code'] = [refusal(422, 'suppressed')];
  await dock.click('Send a new code');
  expect(dock.alerts()).toEqual([SUPPRESSED]);
  expect(dock.button('Send a new code')?.disabled).toBe(false);
});

test('too many code submissions from one network read as busy, and the code can be tried later', async () => {
  const dock = mount();
  await openPopup(dock);
  api.replies['/api/auth/verify-code'] = [
    refusal(429, 'busy', '600'),
    json({ latest: null, owner: OWNER_TAG }),
  ];
  api.replies['/api/timeline/versions'] = [json({ latest: VERSION }, 201)];
  await dock.enterCode('123456');
  expect(dock.alerts()).toEqual([BUSY]);
  expect(dock.dialog.open).toBe(true);
  await dock.enterCode('123456');
  expect(dock.status()).toBe('Saved');
});

const OVER_CAP: User = {
  ...summaryUser,
  education: ['a', 'b', 'c', 'd'].map((educationId) => ({ educationId })),
};
const SCHOOL_CAP = 'You can add up to three schools.';

test('a signed-in Resume over a cap from before the caps shows the cap error and is not sent', async () => {
  const dock = signedInDock(summaryUser, OVER_CAP);
  syncRunner.retry();
  await dock.edit(OVER_CAP);
  expect(dock.status()).toBe('Unsaved changes');
  expect(dock.view.$('[data-save-limit]')?.textContent).toContain(SCHOOL_CAP);
  expect(dock.button('Retry')).toBeUndefined();
  expect(calls()).toEqual([]);
});

test('an anonymous Resume over a cap is asked to be corrected before any code is sent', async () => {
  const dock = mount(OVER_CAP);
  await dock.click('Save my progress');
  expect(dock.view.$('form[data-save-email]')).toBeNull();
  expect(dock.view.$('[data-save-limit]')?.textContent).toContain(SCHOOL_CAP);
  expect(calls()).toEqual([]);
});

test('Sign out with a saved Resume and an unfinished Draft warns before the Draft is discarded', async () => {
  store(summaryUser, { experience: { jobTitle: 'Unfinished' } });
  syncStorage.markSaved('version-1', summaryUser);
  const dock = mount();
  expect(dock.status()).toBe('Saved');
  await dock.click('Sign out');
  expect(dock.view.$('[data-sign-out-prompt]')?.textContent).toContain(
    'not saved yet',
  );
  expect(dock.button('Retry save')).toBeUndefined();
  expect(calls()).toEqual([]);
  expect(storedKeys()).toEqual([STORAGE_KEY, SYNC_KEY]);
  api.replies['/api/auth/sign-out'] = [json({ ok: true })];
  await dock.click('Sign out and discard unsaved changes');
  expect(storedKeys()).toEqual([]);
});

function otherTab(unsaved: boolean) {
  const link = new BroadcastChannel(SESSION_CHANNEL);
  let heard: string[] = [];
  link.onmessage = ({ data }) => {
    heard = [...heard, data.type];
    if (data.type === 'ask')
      link.postMessage({
        type: 'answer',
        owner: OWNER_TAG,
        tab: 'other-tab',
        query: data.query,
        to: data.tab,
        unsaved,
      });
  };
  link.postMessage({ type: 'hello', owner: OWNER_TAG, tab: 'other-tab' });
  cleanups.push(() => link.close());
  return { heard: () => heard };
}
const delivered = () => new Promise((done) => setTimeout(done, 20));

test('Sign out from a saved tab warns about work not saved in another tab before any tab is cleared', async () => {
  store(summaryUser);
  syncStorage.holdOwner(OWNER_TAG);
  syncStorage.markSaved('version-1', summaryUser);
  ownerSession.start();
  cleanups.push(() => ownerSession.stop());
  const other = otherTab(true);
  await delivered();
  const dock = mount();
  expect(dock.status()).toBe('Saved');

  await dock.click('Sign out');
  await dock.view.act(delivered);
  const prompt = dock.view.$('[data-sign-out-prompt]');
  expect(prompt?.textContent).toContain(
    'Another tab in this browser has work that is not saved yet.',
  );
  expect(dock.button('Retry save')).toBeUndefined();
  expect(calls()).toEqual([]);
  expect(storedKeys()).toEqual([STORAGE_KEY, SYNC_KEY]);
  expect(other.heard()).not.toContain('signed-out');

  api.replies['/api/auth/sign-out'] = [json({ ok: true })];
  await dock.click('Sign out and discard unsaved changes');
  await delivered();
  expect(storedKeys()).toEqual([]);
  expect(other.heard()).toContain('signed-out');
});

test('SaveDock publishes its rendered height for root scroll-padding and clears it on unmount', async () => {
  const originalResizeObserver = globalThis.ResizeObserver;
  const originalRectDescriptor = Object.getOwnPropertyDescriptor(
    HTMLElement.prototype,
    'getBoundingClientRect',
  );
  let observerCallback: ResizeObserverCallback | undefined;
  let disconnected = 0;
  let height = 64;

  globalThis.ResizeObserver = class {
    constructor(callback: ResizeObserverCallback) {
      observerCallback = callback;
    }
    observe() {}
    unobserve() {}
    disconnect() {
      disconnected++;
    }
  } as unknown as typeof ResizeObserver;
  HTMLElement.prototype.getBoundingClientRect = function () {
    return {
      width: 752,
      height: this.hasAttribute('data-save-dock') ? height : 0,
      top: 0,
      right: 752,
      bottom: this.hasAttribute('data-save-dock') ? height : 0,
      left: 0,
      x: 0,
      y: 0,
      toJSON: () => ({}),
    } as DOMRect;
  };
  const rootStyle = document.documentElement.style;
  cleanups.push(() => {
    globalThis.ResizeObserver = originalResizeObserver;
    if (originalRectDescriptor)
      Object.defineProperty(
        HTMLElement.prototype,
        'getBoundingClientRect',
        originalRectDescriptor,
      );
    else Reflect.deleteProperty(HTMLElement.prototype, 'getBoundingClientRect');
    rootStyle.removeProperty(SAVE_DOCK_HEIGHT_VAR);
  });

  const first = mount();
  expect(first.view.$('[data-save-dock]')).not.toBeNull();
  expect(rootStyle.getPropertyValue(SAVE_DOCK_HEIGHT_VAR)).toBe('64px');

  height = 248.2;
  observerCallback?.([], {} as ResizeObserver);
  expect(rootStyle.getPropertyValue(SAVE_DOCK_HEIGHT_VAR)).toBe('249px');

  height = 0;
  observerCallback?.([], {} as ResizeObserver);
  expect(rootStyle.getPropertyValue(SAVE_DOCK_HEIGHT_VAR)).toBe('');

  height = 120;
  observerCallback?.([], {} as ResizeObserver);
  expect(rootStyle.getPropertyValue(SAVE_DOCK_HEIGHT_VAR)).toBe('120px');

  // A second mounted dock takes ownership so unmounting the first keeps its height.
  height = 88;
  const second = mount();
  expect(rootStyle.getPropertyValue(SAVE_DOCK_HEIGHT_VAR)).toBe('88px');
  first.view.cleanup();
  expect(disconnected).toBe(1);
  expect(rootStyle.getPropertyValue(SAVE_DOCK_HEIGHT_VAR)).toBe('88px');

  second.view.cleanup();
  expect(disconnected).toBe(2);
  expect(rootStyle.getPropertyValue(SAVE_DOCK_HEIGHT_VAR)).toBe('');
});
