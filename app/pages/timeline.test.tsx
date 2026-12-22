import { afterEach, beforeEach, expect, test } from 'bun:test';
import { render } from 'remix/component/test';
import {
  interactions,
  jsonReply,
  OWNER_TAG,
  stubApi,
} from '../../test/api-stub.ts';
import { summary, summaryUser } from '../../test/builder-fixtures.ts';
import { cleanTabRefresh } from '../timeline/clean-tab-refresh.ts';
import { ownerSession, SESSION_CHANNEL } from '../timeline/owner-session.ts';
import { syncRunner } from '../timeline/sync-runner.ts';
import { SYNC_KEY, syncStorage } from '../timeline/sync-state.ts';
import { STORAGE_KEY, type User } from '../user.ts';
import { TimelinePage } from './timeline.tsx';

const FIRST = {
  id: 'version-1',
  createdAt: '2026-12-18T09:30:00.000Z',
  description: 'First version',
};
const LATEST = {
  id: 'version-2',
  createdAt: '2026-12-20T12:00:00.000Z',
  description: 'Added Summary',
};
const FIRST_RESUME: User = summaryUser;
const LATEST_RESUME: User = { ...summaryUser, summary: { summary } };
const LOCAL: User = {
  info: { ...summaryUser.info!, firstName: 'Local', lastName: 'Copy' },
};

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

function storeLocal(user: User, drafts: object = {}) {
  window.sessionStorage.setItem(
    STORAGE_KEY,
    JSON.stringify({
      version: 1,
      timestamp: '2026-12-20T11:00:00.000Z',
      user,
      drafts,
    }),
  );
}
const local = () =>
  JSON.parse(window.sessionStorage.getItem(STORAGE_KEY) ?? '{}');

function serve() {
  api.replies['/api/timeline'] = Array.from({ length: 6 }, () =>
    jsonReply({ versions: [FIRST, LATEST] }),
  );
  api.replies['/api/timeline/versions/version-2'] = [
    jsonReply({ version: LATEST, resume: LATEST_RESUME }),
  ];
  api.replies['/api/timeline/versions/version-1'] = [
    jsonReply({ version: FIRST, resume: FIRST_RESUME }),
  ];
}

async function mount() {
  let navigations: string[] = [];
  const view = render(
    <TimelinePage
      navigate={async (path) => {
        navigations = [...navigations, path];
      }}
    />,
  );
  cleanups.splice(cleanups.length, 0, view.cleanup);
  const page = interactions(view);
  await page.settle();
  const versions = () =>
    [...view.container.querySelectorAll('[data-version]')] as HTMLElement[];
  return {
    ...page,
    view,
    get navigations() {
      return navigations;
    },
    versions,
    preview: () => view.$('article[aria-label="Resume Preview"]'),
    async select(id: string) {
      const target = versions().find(
        (version) => version.dataset.version === id,
      );
      if (!target) throw new Error(`No Resume version ${id}`);
      await view.act(async () => {
        target.click();
        await new Promise((done) => setTimeout(done, 0));
      });
    },
  };
}

test('the Resume timeline lists dated versions newest first and previews Latest read-only', async () => {
  serve();
  const page = await mount();

  expect(api.calls).toEqual([
    { method: 'GET', path: '/api/timeline', body: undefined },
    {
      method: 'GET',
      path: '/api/timeline/versions/version-2',
      body: undefined,
    },
  ]);
  const [newest, oldest] = page.versions();
  expect(page.versions()).toHaveLength(2);
  expect(newest.dataset.version).toBe('version-2');
  expect(newest.querySelector('time')?.getAttribute('datetime')).toBe(
    LATEST.createdAt,
  );
  expect(newest.textContent).toContain('Added Summary');
  expect(newest.querySelector('[data-latest]')?.textContent).toBe('Latest');
  expect(newest.getAttribute('aria-pressed')).toBe('true');
  expect(oldest.dataset.version).toBe('version-1');
  expect(oldest.textContent).toContain('First version');
  expect(oldest.querySelector('[data-latest]')).toBeNull();
  expect(oldest.getAttribute('aria-pressed')).toBe('false');

  const preview = page.preview();
  expect(preview?.querySelector('h1')?.textContent).toBe('Ada Lovelace');
  expect(preview?.textContent).toContain(summary);
  expect(preview?.querySelector('a')).toBeNull();
  expect(
    preview?.querySelector('input, textarea, [contenteditable]'),
  ).toBeNull();
  expect(page.button('Continue editing latest')).toBeDefined();
});

test('viewing an earlier Resume version is read-only and leaves the local work as it is', async () => {
  serve();
  storeLocal(LOCAL, { experience: { jobTitle: 'Unfinished' } });
  const stored = window.sessionStorage.getItem(STORAGE_KEY);
  const page = await mount();

  await page.select('version-1');
  const [newest, oldest] = page.versions();
  expect(oldest.getAttribute('aria-pressed')).toBe('true');
  expect(newest.getAttribute('aria-pressed')).toBe('false');
  expect(page.preview()?.textContent).not.toContain(summary);
  expect(page.preview()?.textContent).toContain('Built reliable software');
  expect(page.preview()?.querySelector('a')).toBeNull();
  expect(page.view.$('[data-viewing]')?.textContent).toBe('Earlier version');

  await page.select('version-2');
  expect(page.preview()?.textContent).toContain(summary);
  expect(page.view.$('[data-viewing]')?.textContent).toBe('Latest');
  expect(api.paths()).toEqual([
    '/api/timeline',
    '/api/timeline/versions/version-2',
    '/api/timeline/versions/version-1',
  ]);
  expect(api.calls.every(({ method }) => method === 'GET')).toBe(true);
  expect(window.sessionStorage.getItem(STORAGE_KEY)).toBe(stored);
  expect(window.sessionStorage.getItem(SYNC_KEY)).toBeNull();
  expect(page.navigations).toEqual([]);
});

test('an Info-only save continues at Experience without resubmitting Info', async () => {
  api.replies['/api/timeline'] = [FIRST, FIRST].map(() =>
    jsonReply({ versions: [FIRST] }),
  );
  api.replies['/api/timeline/versions/version-1'] = [
    jsonReply({ version: FIRST, resume: LOCAL }),
  ];
  const page = await mount();
  await page.click('Continue editing latest');
  expect(local().user).toEqual(LOCAL);
  expect(page.navigations).toEqual(['/experience']);
  expect(api.calls.every(({ method }) => method === 'GET')).toBe(true);
});

test('Continue editing latest loads Latest into the tab and opens the review page', async () => {
  serve();
  const page = await mount();
  await page.select('version-1');
  await page.click('Continue editing latest');

  expect(local().user).toEqual(LATEST_RESUME);
  expect(syncStorage.baseVersionId()).toBe('version-2');
  expect(syncStorage.status(LATEST_RESUME)).toBe('saved');
  expect(page.navigations).toEqual(['/finish-up']);
  expect(api.calls.every(({ method }) => method === 'GET')).toBe(true);
});

test('Continue editing latest asks before replacing unsaved local work', async () => {
  serve();
  storeLocal(LOCAL);
  const stored = window.sessionStorage.getItem(STORAGE_KEY);
  const page = await mount();

  await page.click('Continue editing latest');
  expect(page.text()).toContain('not saved');
  expect(window.sessionStorage.getItem(STORAGE_KEY)).toBe(stored);
  expect(page.navigations).toEqual([]);

  await page.click('Keep my changes');
  expect(page.button('Replace and continue')).toBeUndefined();
  expect(window.sessionStorage.getItem(STORAGE_KEY)).toBe(stored);
  expect(page.navigations).toEqual([]);

  await page.click('Continue editing latest');
  await page.click('Replace and continue');
  expect(local().user).toEqual(LATEST_RESUME);
  expect(syncStorage.baseVersionId()).toBe('version-2');
  expect(page.navigations).toEqual(['/finish-up']);
});

test('Continue editing latest during a save waits for it, then asks before replacing the refused edits', async () => {
  serve();
  storeLocal(LOCAL);
  syncStorage.markSaved('version-1', FIRST_RESUME);
  let land: (response: Response) => void = () => {};
  api.replies['/api/timeline/versions'] = [
    () => new Promise<Response>((resolve) => (land = resolve)),
  ];
  syncRunner.trigger();
  const page = await mount();
  expect(syncRunner.status()).toBe('saving');

  await page.click('Continue editing latest');
  expect(page.button('Replace and continue')).toBeUndefined();
  expect(local().user).toEqual(LOCAL);
  await page.view.act(async () => {
    land(Response.json({ error: 'stale', latest: LATEST }, { status: 412 }));
    await new Promise((done) => setTimeout(done, 0));
  });
  await page.settle();
  expect(syncRunner.status()).toBe('conflict');
  expect(local().user).toEqual(LOCAL);

  await page.click('Replace and continue');
  await page.settle();
  expect(local().user).toEqual(LATEST_RESUME);
  expect(syncStorage.baseVersionId()).toBe('version-2');
  expect(syncRunner.status()).toBe('saved');
  expect(syncRunner.conflict()).toBeUndefined();
  expect(
    api.calls.filter(({ method }) => method === 'POST').map(({ body }) => body),
  ).toEqual([expect.objectContaining({ baseVersionId: 'version-1' })]);
  expect(page.navigations).toEqual(['/finish-up']);
});

test('a save that lands after the list loaded is the Latest Continue editing latest keeps, with no replacing', async () => {
  serve();
  storeLocal(LOCAL);
  syncStorage.markSaved('version-1', FIRST_RESUME);
  let land: (response: Response) => void = () => {};
  api.replies['/api/timeline/versions'] = [
    () => new Promise<Response>((resolve) => (land = resolve)),
  ];
  syncRunner.trigger();
  const page = await mount();
  const NEWEST = { ...LATEST, id: 'version-3', description: 'Updated Info' };
  api.replies['/api/timeline'] = [
    jsonReply({ versions: [FIRST, LATEST, NEWEST] }),
    jsonReply({ versions: [FIRST, LATEST, NEWEST] }),
  ];
  await page.view.act(async () => {
    land(Response.json({ latest: NEWEST }, { status: 201 }));
    await new Promise((done) => setTimeout(done, 0));
  });
  expect(syncRunner.status()).toBe('saved');
  await page.settle();
  expect(page.versions()[0]?.dataset.version).toBe('version-3');
  const stored = window.sessionStorage.getItem(STORAGE_KEY);

  await page.click('Continue editing latest');
  await page.settle();
  expect(window.sessionStorage.getItem(STORAGE_KEY)).toBe(stored);
  expect(local().user).toEqual(LOCAL);
  expect(syncStorage.baseVersionId()).toBe('version-3');
  expect(page.navigations).toEqual(['/experience']);
});

test('Continue editing latest refreshes Latest first and rechecks the tab before replacing it', async () => {
  serve();
  storeLocal(FIRST_RESUME);
  syncStorage.markSaved('version-1', FIRST_RESUME);
  const page = await mount();
  const NEWEST = { ...LATEST, id: 'version-3', description: 'Updated Info' };
  const NEWEST_RESUME: User = { ...LATEST_RESUME, info: LOCAL.info };
  api.replies['/api/timeline'] = [
    jsonReply({ versions: [FIRST, LATEST, NEWEST] }),
    jsonReply({ versions: [FIRST, LATEST, NEWEST] }),
  ];
  let read: (response: Response) => void = () => {};
  api.replies['/api/timeline/versions/version-3'] = [
    () => new Promise<Response>((resolve) => (read = resolve)),
  ];

  await page.click('Continue editing latest');
  storeLocal(LOCAL);
  await page.view.act(async () => {
    read(Response.json({ version: NEWEST, resume: NEWEST_RESUME }));
    await new Promise((done) => setTimeout(done, 0));
  });
  await page.settle();
  expect(local().user).toEqual(LOCAL);
  expect(page.button('Replace and continue')).toBeDefined();
  expect(page.navigations).toEqual([]);

  api.replies['/api/timeline'] = [
    jsonReply({ versions: [FIRST, LATEST, NEWEST] }),
  ];
  await page.click('Replace and continue');
  await page.settle();
  expect(local().user).toEqual(NEWEST_RESUME);
  expect(syncStorage.baseVersionId()).toBe('version-3');
  expect(page.navigations).toEqual(['/finish-up']);
});

test('a tab already editing the saved Latest continues without being replaced', async () => {
  serve();
  storeLocal(LATEST_RESUME, { experience: { jobTitle: 'Unfinished' } });
  syncStorage.markSaved('version-2', LATEST_RESUME);
  const stored = window.sessionStorage.getItem(STORAGE_KEY);
  const page = await mount();

  await page.click('Continue editing latest');
  expect(window.sessionStorage.getItem(STORAGE_KEY)).toBe(stored);
  expect(page.navigations).toEqual(['/finish-up']);
});

test('a tab whose saved copy is behind Latest is brought up to date without asking', async () => {
  serve();
  storeLocal(FIRST_RESUME);
  syncStorage.markSaved('version-1', FIRST_RESUME);
  const page = await mount();

  await page.click('Continue editing latest');
  expect(local().user).toEqual(LATEST_RESUME);
  expect(syncStorage.baseVersionId()).toBe('version-2');
  expect(page.navigations).toEqual(['/finish-up']);
});

test('a tab whose saved copy is behind Latest asks before its unfinished Drafts are discarded', async () => {
  serve();
  storeLocal(FIRST_RESUME, { experience: { jobTitle: 'Unfinished' } });
  syncStorage.markSaved('version-1', FIRST_RESUME);
  const stored = window.sessionStorage.getItem(STORAGE_KEY);
  const page = await mount();

  await page.click('Continue editing latest');
  expect(page.button('Replace and continue')).toBeDefined();
  expect(window.sessionStorage.getItem(STORAGE_KEY)).toBe(stored);
  expect(page.navigations).toEqual([]);

  await page.click('Replace and continue');
  expect(local().user).toEqual(LATEST_RESUME);
  expect(page.navigations).toEqual(['/finish-up']);
});

test('without a session the Resume timeline shows nothing and points home to sign in', async () => {
  api.replies['/api/timeline'] = [jsonReply({ error: 'private' }, 401)];
  const page = await mount();
  expect(page.versions()).toEqual([]);
  expect(page.preview()).toBeNull();
  expect(page.button('Continue editing latest')).toBeUndefined();
  expect(page.text()).toContain('Sign in to see your Resume timeline.');
  expect(page.text()).not.toContain('private');
  const home = page.view.$('a[href="/"]');
  expect(home?.textContent).toBe('Continue my resume');
});

test('an owner with no Resume version yet is offered Start my resume', async () => {
  api.replies['/api/timeline'] = [jsonReply({ versions: [] })];
  const page = await mount();
  expect(page.text()).toContain('No saved resume yet.');
  const start = page.view.$('a[href="/info"]');
  expect(start?.textContent).toBe('Start my resume');
  expect(page.button('Continue editing latest')).toBeUndefined();
  expect(api.calls).toHaveLength(1);
});

test('a Resume timeline that cannot be loaded says so and can be tried again', async () => {
  api.replies['/api/timeline'] = [jsonReply({ error: 'private' }, 500)];
  const page = await mount();
  expect(page.alerts()).toEqual([
    "We couldn't load your Resume timeline. Please try again.",
  ]);
  expect(page.versions()).toEqual([]);

  serve();
  await page.click('Try again');
  expect(page.alerts()).toEqual([]);
  expect(page.versions()).toHaveLength(2);
  expect(page.preview()?.querySelector('h1')?.textContent).toBe('Ada Lovelace');
});

test('a Resume version that cannot be loaded keeps the list and changes nothing locally', async () => {
  serve();
  api.replies['/api/timeline/versions/version-2'] = [
    jsonReply({ error: 'private' }, 500),
    jsonReply({ error: 'private' }, 500),
  ];
  storeLocal(LOCAL);
  syncStorage.markSaved('version-1', LOCAL);
  const stored = window.sessionStorage.getItem(STORAGE_KEY);
  const page = await mount();
  expect(page.versions()).toHaveLength(2);
  expect(page.preview()).toBeNull();
  expect(page.alerts()).toEqual([
    "We couldn't load this Resume version. Please try again.",
  ]);

  await page.click('Continue editing latest');
  expect(window.sessionStorage.getItem(STORAGE_KEY)).toBe(stored);
  expect(page.navigations).toEqual([]);
});

test('a tab with a refused save inspects the newer version, keeps its edits, and decides there', async () => {
  storeLocal(LOCAL);
  syncStorage.signIn();
  syncStorage.markSaved('version-1', FIRST_RESUME);
  api.replies['/api/timeline/versions'] = [
    jsonReply({ error: 'private', latest: LATEST }, 412),
  ];
  syncRunner.trigger();
  await new Promise((done) => setTimeout(done, 0));
  serve();
  const page = await mount();

  expect(page.view.$('[data-viewing]')?.textContent).toBe('Latest');
  expect(page.preview()?.textContent).toContain(summary);
  expect(local().user).toEqual(LOCAL);
  expect(syncRunner.status()).toBe('conflict');
  const prompt = page.view.$('[data-save-conflict]');
  expect(prompt?.textContent).toContain('Added Summary');
  expect(prompt?.querySelector('a')).toBeNull();
  expect(page.text()).not.toContain('Restore');

  const NEWEST = { ...LATEST, id: 'version-3', description: 'Updated Info' };
  api.replies['/api/timeline/versions'] = [jsonReply({ latest: NEWEST }, 201)];
  api.replies['/api/timeline'] = [
    jsonReply({ versions: [FIRST, LATEST, NEWEST] }),
  ];
  api.replies['/api/timeline/versions/version-3'] = [
    jsonReply({ version: NEWEST, resume: LOCAL }),
  ];
  await page.click('Save my local copy as Latest');
  await page.settle();

  expect(
    api.calls.findLast(({ method }) => method === 'POST')?.body?.baseVersionId,
  ).toBe('version-2');
  expect(page.view.$('[data-save-conflict]')).toBeNull();
  expect(page.versions().map((version) => version.dataset.version)).toEqual([
    'version-3',
    'version-2',
    'version-1',
  ]);
  expect(local().user).toEqual(LOCAL);
});

const stored = () =>
  [STORAGE_KEY, 'scc:user:backup', SYNC_KEY].filter(
    (key) => window.sessionStorage.getItem(key) !== null,
  );
const removeButton = (page: Awaited<ReturnType<typeof mount>>, id: string) =>
  page.view.$(`[data-delete-version="${id}"]`) as HTMLButtonElement;
async function askToDelete(
  page: Awaited<ReturnType<typeof mount>>,
  id: string,
) {
  await page.view.act(async () => {
    removeButton(page, id).click();
    await new Promise((done) => setTimeout(done, 0));
  });
}
function signedInAt(versionId: string, user: User) {
  storeLocal(user);
  syncStorage.markSaved(versionId, user);
}

afterEach(() => {
  ownerSession.stop();
  cleanTabRefresh.stop();
});

test('an older Resume version is deleted after confirming, and Latest and the local work stay', async () => {
  serve();
  signedInAt('version-2', LATEST_RESUME);
  const before = window.sessionStorage.getItem(STORAGE_KEY);
  const page = await mount();

  await askToDelete(page, 'version-1');
  const prompt = page.view.$('[data-confirm-delete="version-1"]');
  expect(prompt?.textContent).toContain('Delete this version?');
  expect(prompt?.textContent).toContain('cannot be undone');
  expect(api.calls).toHaveLength(2);

  await page.click('Cancel');
  expect(page.view.$('[data-confirm-delete]')).toBeNull();
  expect(api.calls).toHaveLength(2);

  await askToDelete(page, 'version-1');
  api.replies['/api/timeline/versions/version-1?baseVersionId=version-2'] = [
    jsonReply({ latest: LATEST }),
  ];
  await page.click('Delete version');
  expect(api.calls.at(-1)).toEqual({
    method: 'DELETE',
    path: '/api/timeline/versions/version-1?baseVersionId=version-2',
    body: undefined,
  });
  expect(page.versions().map((version) => version.dataset.version)).toEqual([
    'version-2',
  ]);
  expect(page.view.$('[data-confirm-delete]')).toBeNull();
  expect(window.sessionStorage.getItem(STORAGE_KEY)).toBe(before);
  expect(syncStorage.baseVersionId()).toBe('version-2');
});

test('deleting Latest names it as the base, promotes the version before it and moves the tab onto it', async () => {
  serve();
  signedInAt('version-2', LATEST_RESUME);
  const page = await mount();

  await askToDelete(page, 'version-2');
  expect(
    page.view.$('[data-confirm-delete="version-2"]')?.textContent,
  ).toContain('The version before it becomes Latest');
  api.replies['/api/timeline/versions/version-2?baseVersionId=version-2'] = [
    jsonReply({ latest: FIRST }),
  ];
  await page.click('Delete version');
  await page.settle();

  expect(api.calls.slice(2)).toEqual([
    {
      method: 'DELETE',
      path: '/api/timeline/versions/version-2?baseVersionId=version-2',
      body: undefined,
    },
    {
      method: 'GET',
      path: '/api/timeline/versions/version-1',
      body: undefined,
    },
  ]);
  const [only] = page.versions();
  expect(page.versions()).toHaveLength(1);
  expect(only.dataset.version).toBe('version-1');
  expect(only.querySelector('[data-latest]')).not.toBeNull();
  expect(only.getAttribute('aria-pressed')).toBe('true');
  expect(local().user).toEqual(FIRST_RESUME);
  expect(syncStorage.baseVersionId()).toBe('version-1');
  expect(syncRunner.status()).toBe('saved');
});

test('a Resume timeline that changed elsewhere is shown again instead of deleting', async () => {
  serve();
  const page = await mount();
  await askToDelete(page, 'version-2');
  api.replies['/api/timeline/versions/version-2?baseVersionId=version-2'] = [
    jsonReply({ error: 'private', latest: null }, 412),
  ];
  const NEWER = { ...LATEST, id: 'version-3' };
  api.replies['/api/timeline'] = [
    jsonReply({ versions: [FIRST, LATEST, NEWER] }),
  ];
  api.replies['/api/timeline/versions/version-3'] = [
    jsonReply({ version: NEWER, resume: LATEST_RESUME }),
  ];
  await page.click('Delete version');
  await page.settle();
  expect(page.versions()).toHaveLength(3);
  expect(page.alerts()).toEqual([
    'Your Resume timeline changed on another device. Check it and try again.',
  ]);
  expect(page.view.$('[data-confirm-delete]')).toBeNull();
});

test('a version that cannot be deleted right now says so and stays listed', async () => {
  serve();
  const page = await mount();
  await askToDelete(page, 'version-1');
  api.replies['/api/timeline/versions/version-1?baseVersionId=version-2'] = [
    jsonReply({ error: 'private' }, 500),
  ];
  await page.click('Delete version');
  expect(page.alerts()).toEqual([
    "We couldn't delete this version. Please try again.",
  ]);
  expect(page.versions()).toHaveLength(2);
});

test('the only Resume version cannot be deleted on its own: the owner is offered Delete all saved data', async () => {
  api.replies['/api/timeline'] = [jsonReply({ versions: [FIRST] })];
  api.replies['/api/timeline/versions/version-1'] = [
    jsonReply({ version: FIRST, resume: FIRST_RESUME }),
  ];
  signedInAt('version-1', FIRST_RESUME);
  const page = await mount();

  await askToDelete(page, 'version-1');
  const prompt = page.view.$('[data-confirm-delete="all"]');
  expect(prompt?.textContent).toContain('This is your only saved version');
  expect(prompt?.textContent).toContain('permanently deletes');
  expect(api.calls).toHaveLength(2);

  await page.click('Keep my saved data');
  expect(page.view.$('[data-confirm-delete]')).toBeNull();
  expect(api.calls).toHaveLength(2);
  expect(stored()).toEqual([STORAGE_KEY, SYNC_KEY]);
});

test('Delete all saved data asks first, then deletes everything, clears the browser and returns home', async () => {
  serve();
  signedInAt('version-2', LATEST_RESUME);
  window.sessionStorage.setItem('scc:user:backup', '{"old":true}');
  const page = await mount();

  await page.click('Delete all saved data…');
  const prompt = page.view.$('[data-confirm-delete="all"]');
  expect(prompt?.textContent).toContain('It cannot be undone.');
  expect(prompt?.textContent).toContain('signs you out on every device');
  expect(api.calls).toHaveLength(2);
  await page.click('Cancel');
  expect(stored()).toHaveLength(3);

  await page.click('Delete all saved data…');
  api.replies['/api/timeline'] = [jsonReply({ error: 'private' }, 500)];
  await page.click('Delete all saved data');
  expect(page.alerts()).toEqual([
    "We couldn't delete your saved data. Please try again.",
  ]);
  expect(stored()).toHaveLength(3);
  expect(page.navigations).toEqual([]);

  api.replies['/api/timeline'] = [jsonReply({ ok: true })];
  await page.click('Delete all saved data');
  expect(api.calls.at(-1)).toEqual({
    method: 'DELETE',
    path: '/api/timeline',
    body: undefined,
  });
  expect(stored()).toEqual([]);
  expect(page.navigations).toEqual(['/']);
  expect(ownerSession.takeNotice()).toBeUndefined();
});

test('Sign out from the Resume timeline revokes the session, clears the browser and returns home', async () => {
  serve();
  signedInAt('version-2', LATEST_RESUME);
  const page = await mount();
  api.replies['/api/auth/sign-out'] = [jsonReply({ ok: true })];
  await page.click('Sign out');
  expect(api.calls.at(-1)).toEqual({
    method: 'POST',
    path: '/api/auth/sign-out',
    body: {},
  });
  expect(stored()).toEqual([]);
  expect(page.navigations).toEqual(['/']);
});

test('Sign out with a Worker that does not answer drops the shown Resume versions at once and returns home', async () => {
  serve();
  signedInAt('version-2', LATEST_RESUME);
  syncStorage.holdOwner(OWNER_TAG);
  const page = await mount();
  expect(page.preview()).not.toBeNull();
  api.replies['/api/auth/sign-out'] = [() => new Promise<Response>(() => {})];

  await page.click('Sign out');

  expect(stored()).toEqual([]);
  expect(page.navigations).toEqual(['/']);
  expect(page.preview()).toBeNull();
  expect(page.versions()).toEqual([]);
  expect(page.view.container.textContent).not.toContain('Added Summary');
});

test('a 401 while a signed-in tab loads its Resume timeline wipes the tab and says the session ended', async () => {
  signedInAt('version-2', LATEST_RESUME);
  window.sessionStorage.setItem('scc:user:backup', '{"old":true}');
  ownerSession.start();
  api.replies['/api/timeline'] = [jsonReply({ error: 'private' }, 401)];
  await mount();
  expect(stored()).toEqual([]);
  expect(ownerSession.takeNotice()).toBe(
    'Your session ended. Sign in again to continue.',
  );
});

test('a promoted Latest that arrives after the tab signed out is not written back into it', async () => {
  serve();
  signedInAt('version-2', LATEST_RESUME);
  syncStorage.holdOwner(OWNER_TAG);
  const page = await mount();
  await askToDelete(page, 'version-2');
  api.replies['/api/timeline/versions/version-2?baseVersionId=version-2'] = [
    jsonReply({ latest: FIRST }),
  ];
  let release = () => {};
  const held = new Promise<void>((resolve) => (release = resolve));
  api.replies['/api/timeline/versions/version-1'] = [
    async () => {
      await held;
      return Response.json({ version: FIRST, resume: FIRST_RESUME });
    },
  ];
  await page.click('Delete version');
  api.replies['/api/auth/sign-out'] = [jsonReply({ ok: true })];
  await ownerSession.signOut(async () => {});
  release();
  await page.settle();
  expect(stored()).toEqual([]);
  expect(syncStorage.signedIn()).toBe(false);
});

test('Delete all saved data names work not saved in this tab or another tab of the browser before asking', async () => {
  serve();
  storeLocal(LATEST_RESUME, { experience: { jobTitle: 'Unfinished' } });
  syncStorage.holdOwner(OWNER_TAG);
  syncStorage.markSaved('version-2', LATEST_RESUME);
  ownerSession.start();
  const link = new BroadcastChannel(SESSION_CHANNEL);
  link.onmessage = ({ data }) => {
    if (data.type === 'ask')
      link.postMessage({
        type: 'answer',
        owner: OWNER_TAG,
        tab: 'other-tab',
        query: data.query,
        to: data.tab,
        unsaved: true,
      });
  };
  cleanups.splice(cleanups.length, 0, () => link.close());
  link.postMessage({ type: 'hello', owner: OWNER_TAG, tab: 'other-tab' });
  const delivered = () => new Promise((done) => setTimeout(done, 20));
  await delivered();
  const page = await mount();

  await page.click('Delete all saved data…');
  await page.view.act(delivered);
  const prompt = page.view.$('[data-confirm-delete="all"]')?.textContent;
  expect(prompt).toContain('This tab has work that is not saved yet');
  expect(prompt).toContain(
    'Another tab in this browser has work that is not saved yet.',
  );
  expect(prompt).toContain('It cannot be undone.');
  expect(stored()).toEqual([STORAGE_KEY, SYNC_KEY]);
});
