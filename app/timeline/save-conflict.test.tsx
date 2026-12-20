import { afterEach, beforeEach, expect, test } from 'bun:test';
import { render } from 'remix/component/test';
import {
  interactions,
  jsonReply,
  modal,
  stubApi,
} from '../../test/api-stub.ts';
import { summary, summaryUser } from '../../test/builder-fixtures.ts';
import { STORAGE_KEY, type User } from '../user.ts';
import { SaveDock } from './save-dock.tsx';
import { syncRunner } from './sync-runner.ts';
import { SYNC_KEY, syncStorage } from './sync-state.ts';

const SAVE_PATH = '/api/timeline/versions';
const NEWER = {
  id: 'version-2',
  createdAt: '2026-12-20T12:05:00.000Z',
  description: 'Updated Skills',
};
const NEWEST = {
  id: 'version-3',
  createdAt: '2026-12-20T12:09:00.000Z',
  description: 'Updated Info',
};
const OTHER_DEVICE: User = {
  info: summaryUser.info,
  skills: { expertRecommended: ['Mathematics'], other: [] },
};
const LOCAL: User = { ...summaryUser, summary: { summary } };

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

const stored = () =>
  JSON.parse(window.sessionStorage.getItem(STORAGE_KEY)!) as {
    user: User;
    drafts: Record<string, unknown>;
  };
const conflictReply = (latest: typeof NEWER) =>
  jsonReply({ error: 'private', latest }, 412);

// A signed-in tab saved at `version-1` whose edits are then refused, because
// another device saved `version-2` in the meantime.
async function conflicted(drafts: Record<string, unknown> = {}) {
  window.sessionStorage.setItem(
    STORAGE_KEY,
    JSON.stringify({
      version: 1,
      timestamp: '2026-12-20T12:00:00.000Z',
      user: LOCAL,
      drafts,
    }),
  );
  syncStorage.signIn();
  syncStorage.markSaved('version-1', summaryUser);
  let reloads = 0;
  const view = render(
    <SaveDock
      user={LOCAL}
      reload={async () => {
        reloads += 1;
      }}
    />,
  );
  cleanups.push(view.cleanup);
  modal(view.$('dialog') as HTMLDialogElement);
  const page = interactions(view);
  api.replies[SAVE_PATH] = [conflictReply(NEWER)];
  await view.act(async () => {
    syncRunner.trigger();
  });
  await page.settle();
  return {
    ...page,
    view,
    prompt: () => view.$('[data-save-conflict]'),
    status: () => view.$('[data-save-status]')?.textContent,
    reloads: () => reloads,
  };
}

test('a refused save asks the owner to choose, with the local edits kept and nothing retried', async () => {
  const dock = await conflicted();

  expect(dock.status()).toBe('Unsaved changes');
  expect(dock.prompt()?.textContent).toContain('Updated Skills');
  expect(dock.prompt()?.querySelector('time')?.getAttribute('datetime')).toBe(
    NEWER.createdAt,
  );
  expect(dock.button('Save my local copy as Latest')).toBeDefined();
  expect(dock.button('Switch to the newer version')).toBeDefined();
  expect(
    [...dock.prompt()!.querySelectorAll('a')].map((link) => [
      link.textContent,
      link.getAttribute('href'),
    ]),
  ).toEqual([['View timeline', '/timeline']]);
  expect(dock.button('Retry')).toBeUndefined();
  expect(stored().user).toEqual(LOCAL);
  expect(api.calls).toHaveLength(1);
  expect(dock.text()).not.toContain('Restore');
});

test('Save my local copy as Latest sends it on top of the version the owner reviewed', async () => {
  const dock = await conflicted();
  api.replies[SAVE_PATH] = [jsonReply({ latest: NEWEST }, 201)];
  await dock.click('Save my local copy as Latest');

  expect(api.calls.at(-1)?.body).toEqual({
    saveId: api.calls[0].body?.saveId,
    baseVersionId: NEWER.id,
    resume: LOCAL,
  });
  expect(dock.status()).toBe('Saved');
  expect(dock.prompt()).toBeNull();
  expect(syncStorage.baseVersionId()).toBe(NEWEST.id);
});

test('a local copy that is stale again overwrites nothing and asks again with the newer Latest', async () => {
  const dock = await conflicted();
  api.replies[SAVE_PATH] = [conflictReply(NEWEST)];
  await dock.click('Save my local copy as Latest');

  expect(dock.prompt()?.textContent).toContain('Updated Info');
  expect(dock.alerts()).toEqual([
    'Your saved resume changed again on another device. Choose again.',
  ]);
  expect(stored().user).toEqual(LOCAL);
  expect(api.calls).toHaveLength(2);

  api.replies[SAVE_PATH] = [jsonReply({ latest: NEWEST }, 201)];
  await dock.click('Save my local copy as Latest');
  expect(api.calls.at(-1)?.body?.baseVersionId).toBe(NEWEST.id);
  expect(dock.status()).toBe('Saved');
});

test('Switch to the newer version asks first, then replaces the User, Drafts and pending save', async () => {
  const dock = await conflicted({ experience: { jobTitle: 'Analyst' } });
  await dock.click('Switch to the newer version');
  expect(api.calls).toHaveLength(1);
  expect(dock.prompt()?.textContent).toContain('will be lost');

  await dock.click('Back');
  expect(stored().user).toEqual(LOCAL);
  expect(dock.button('Save my local copy as Latest')).toBeDefined();

  await dock.click('Switch to the newer version');
  api.replies[`${SAVE_PATH}/${NEWER.id}`] = [
    jsonReply({ version: NEWER, resume: OTHER_DEVICE }),
  ];
  await dock.click('Discard my changes and switch');

  expect(api.calls.at(-1)).toEqual({
    method: 'GET',
    path: `${SAVE_PATH}/${NEWER.id}`,
    body: undefined,
  });
  expect(stored()).toMatchObject({ user: OTHER_DEVICE, drafts: {} });
  expect(syncStorage.baseVersionId()).toBe(NEWER.id);
  expect(syncStorage.status(OTHER_DEVICE)).toBe('saved');
  expect(
    JSON.parse(window.sessionStorage.getItem(SYNC_KEY)!).save,
  ).toBeUndefined();
  expect(syncRunner.status()).toBe('saved');
  expect(dock.reloads()).toBe(1);
});

test('a newer version that cannot be loaded leaves the local copy and the choice in place', async () => {
  const dock = await conflicted();
  await dock.click('Switch to the newer version');
  api.replies[`${SAVE_PATH}/${NEWER.id}`] = [jsonReply({ error: 'x' }, 500)];
  await dock.click('Discard my changes and switch');

  expect(dock.alerts()).toEqual([
    "We couldn't load the newer version right now. Please try again.",
  ]);
  expect(stored().user).toEqual(LOCAL);
  expect(syncRunner.status()).toBe('conflict');
  expect(dock.reloads()).toBe(0);
});
