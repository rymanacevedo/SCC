import { afterEach, beforeEach, expect, test } from 'bun:test';
import { render } from 'remix/component/test';
import { interactions, jsonReply, stubApi } from '../../test/api-stub.ts';
import { summary, summaryUser } from '../../test/builder-fixtures.ts';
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
  api.replies['/api/timeline'] = [jsonReply({ versions: [FIRST, LATEST] })];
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

test('Continue editing latest loads Latest into the tab and opens the Preview', async () => {
  serve();
  const page = await mount();
  await page.select('version-1');
  await page.click('Continue editing latest');

  expect(local().user).toEqual(LATEST_RESUME);
  expect(syncStorage.baseVersionId()).toBe('version-2');
  expect(syncStorage.status(LATEST_RESUME)).toBe('saved');
  expect(page.navigations).toEqual(['/resume']);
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
  expect(page.navigations).toEqual(['/resume']);
});

test('a tab already editing the saved Latest continues without being replaced', async () => {
  serve();
  storeLocal(LATEST_RESUME, { experience: { jobTitle: 'Unfinished' } });
  syncStorage.markSaved('version-2', LATEST_RESUME);
  const stored = window.sessionStorage.getItem(STORAGE_KEY);
  const page = await mount();

  await page.click('Continue editing latest');
  expect(window.sessionStorage.getItem(STORAGE_KEY)).toBe(stored);
  expect(page.navigations).toEqual(['/resume']);
});

test('a tab whose saved copy is behind Latest is brought up to date without asking', async () => {
  serve();
  storeLocal(FIRST_RESUME);
  syncStorage.markSaved('version-1', FIRST_RESUME);
  const page = await mount();

  await page.click('Continue editing latest');
  expect(local().user).toEqual(LATEST_RESUME);
  expect(syncStorage.baseVersionId()).toBe('version-2');
  expect(page.navigations).toEqual(['/resume']);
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
