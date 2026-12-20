import { afterEach, beforeEach, expect, test } from 'bun:test';
import { render } from 'remix/component/test';
import { jsonReply, modal, stubApi } from '../../test/api-stub.ts';
import {
  builderRequest,
  summary,
  summaryUser,
} from '../../test/builder-fixtures.ts';
import { createSessionStorageMock } from '../../test/storage.ts';
import { createAppRouter } from '../router.tsx';
import { createUserStorage, STORAGE_KEY, type User } from '../user.ts';
import {
  cleanTabRefresh,
  createCleanTabRefresh,
  NOTICE_MS,
} from './clean-tab-refresh.ts';
import { SaveDock } from './save-dock.tsx';
import { createSyncRunner, syncRunner, withSync } from './sync-runner.ts';
import { createSyncStorage, syncStorage } from './sync-state.ts';

const TIMELINE = '/api/timeline?background=1';
const SAVE_PATH = '/api/timeline/versions';
const NEWER_PATH = '/api/timeline/versions/version-2?background=1';
const version = (id: string) => ({
  id,
  createdAt: '2026-12-20T12:05:00.000Z',
  description: 'Updated Skills',
});
const OTHER_DEVICE: User = {
  info: summaryUser.info,
  skills: { expertRecommended: ['Mathematics'], other: [] },
};
const settle = () => new Promise((done) => setTimeout(done, 0));

let api: ReturnType<typeof stubApi>;
const cleanups: (() => void)[] = [];

beforeEach(() => {
  window.sessionStorage.clear();
  api = stubApi();
});

afterEach(() => {
  for (const cleanup of cleanups.splice(0)) cleanup();
  cleanTabRefresh.stop();
  syncRunner.stop();
  api.restore();
  document.body.replaceChildren();
  window.sessionStorage.clear();
});

// Another device saved `version-2` after this tab last saved `version-1`.
function newerLatest(hold?: Promise<unknown>) {
  api.replies[TIMELINE] = [
    jsonReply({ versions: [version('version-1'), version('version-2')] }),
  ];
  api.replies[NEWER_PATH] = [
    async () => {
      await hold;
      return Response.json({
        version: version('version-2'),
        resume: OTHER_DEVICE,
      });
    },
  ];
}

// A signed-in tab whose stored User is confirmed as `version-1`, showing a
// Builder page with one form. Its check at start found nothing newer.
async function setup() {
  const mock = createSessionStorageMock();
  const storage = createUserStorage(
    () => mock,
    () => {},
  );
  const sync = createSyncStorage(() => mock);
  const readUser = () => {
    const stored = storage.read();
    return stored.ok ? stored.value.user : undefined;
  };
  const target = new EventTarget();
  const navigation = new EventTarget();
  const runner = createSyncRunner({
    sync,
    user: readUser,
    target: () => target,
  });
  let timers: { run: () => void; delayMs: number }[] = [];
  let reloads = 0;
  const refresh = createCleanTabRefresh({
    sync,
    storage,
    runner,
    target: () => target,
    navigation: () => navigation,
    page: () => document,
    schedule(run, delayMs) {
      const timer = { run, delayMs };
      timers = [...timers, timer];
      return () => {
        timers = timers.filter((candidate) => candidate !== timer);
      };
    },
  });
  // What the dock does with the event: show the page again.
  refresh.subscribe((event) => {
    if (event === 'updated') reloads += 1;
  });
  cleanups.push(refresh.stop, runner.stop);
  for (const section of Object.keys(summaryUser) as (keyof User)[])
    storage.write(section, summaryUser[section]!);
  sync.signIn();
  sync.markSaved('version-1', summaryUser);

  const form = document.createElement('form');
  const input = document.createElement('input');
  input.name = 'summary';
  input.value = 'As rendered';
  form.append(input);
  document.body.append(form);

  api.replies[TIMELINE] = [jsonReply({ versions: [version('version-1')] })];
  refresh.start();
  await settle();
  const started = api.calls.length;

  return {
    // Requests made since the tab started.
    calls: () => api.calls.slice(started),
    paths: () => api.paths().slice(started),
    storage,
    sync,
    runner,
    refresh,
    router: createAppRouter(withSync(storage, runner)),
    user: readUser,
    reloads: () => reloads,
    async focus() {
      target.dispatchEvent(new Event('focus'));
      await settle();
    },
    async navigate() {
      navigation.dispatchEvent(new Event('navigatesuccess'));
      await settle();
    },
    // The owner types into the Builder page's form without submitting it.
    type(text: string) {
      input.dispatchEvent(new Event('keydown', { bubbles: true }));
      input.value = text;
      input.dispatchEvent(new Event('input', { bubbles: true }));
    },
    fireNoticeTimer() {
      const timer = timers.find(({ delayMs }) => delayMs === NOTICE_MS);
      if (!timer) throw new Error('No notice timer');
      timers = timers.filter((candidate) => candidate !== timer);
      timer.run();
    },
  };
}

test('focusing a clean tab quietly brings in a newer Latest without counting as activity', async () => {
  const tab = await setup();
  newerLatest();
  await tab.focus();

  expect(tab.calls()).toEqual([
    { method: 'GET', path: TIMELINE, body: undefined },
    { method: 'GET', path: NEWER_PATH, body: undefined },
  ]);
  expect(tab.user()).toEqual(OTHER_DEVICE);
  expect(tab.sync.baseVersionId()).toBe('version-2');
  expect(tab.runner.status()).toBe('saved');
  expect(tab.reloads()).toBe(1);
  expect(tab.refresh.notice()).toBe(true);

  tab.fireNoticeTimer();
  expect(tab.refresh.notice()).toBe(false);
});

test('navigating in a clean tab checks too, and an unchanged Latest changes nothing', async () => {
  const tab = await setup();
  api.replies[TIMELINE] = [jsonReply({ versions: [version('version-1')] })];
  await tab.navigate();

  expect(tab.paths()).toEqual([TIMELINE]);
  expect(tab.user()).toEqual(summaryUser);
  expect(tab.reloads()).toBe(0);
  expect(tab.refresh.notice()).toBe(false);
});

test('a tab checks once when it starts, and not at all after it stops', async () => {
  const tab = await setup();
  expect(api.calls).toEqual([
    { method: 'GET', path: TIMELINE, body: undefined },
  ]);

  tab.refresh.stop();
  await tab.focus();
  await tab.navigate();
  expect(tab.calls()).toEqual([]);
});

test('checks that overlap share one request', async () => {
  const tab = await setup();
  api.replies[TIMELINE] = [jsonReply({ versions: [version('version-1')] })];
  await Promise.all([tab.focus(), tab.navigate()]);
  expect(tab.paths()).toEqual([TIMELINE]);
});

test('a tab with unsaved User edits is not checked', async () => {
  const tab = await setup();
  api.replies[SAVE_PATH] = [jsonReply({ error: 'private' }, 500)];
  await tab.router.fetch(builderRequest('/summary', { summary }));
  await settle();
  await tab.focus();
  expect(tab.paths()).toEqual([SAVE_PATH]);
});

test('a tab with an open Draft is not checked', async () => {
  const tab = await setup();
  tab.storage.writeDraft('experience', { jobTitle: 'Analyst' });
  await tab.focus();
  expect(tab.calls()).toEqual([]);
});

test('a tab with unsent form edits is not checked until a navigation leaves them behind', async () => {
  const tab = await setup();
  tab.type('Half a sentence');
  await tab.focus();
  expect(tab.calls()).toEqual([]);

  api.replies[TIMELINE] = [jsonReply({ versions: [version('version-1')] })];
  await tab.navigate();
  expect(tab.paths()).toEqual([TIMELINE]);
});

test('a form the owner touched but left as it was still counts as clean', async () => {
  const tab = await setup();
  tab.type('As rendered');
  newerLatest();
  await tab.focus();
  expect(tab.user()).toEqual(OTHER_DEVICE);
});

test('a form showing Field errors is not checked', async () => {
  const tab = await setup();
  document.querySelector('input')!.setAttribute('aria-invalid', 'true');
  await tab.focus();
  expect(tab.calls()).toEqual([]);
});

test('a tab that is not signed in is never checked', async () => {
  const tab = await setup();
  const anonymous = createSessionStorageMock();
  const refresh = createCleanTabRefresh({
    sync: createSyncStorage(() => anonymous),
    storage: createUserStorage(
      () => anonymous,
      () => {},
    ),
    runner: tab.runner,
    page: () => document,
    target: () => new EventTarget(),
    navigation: () => undefined,
  });
  await refresh.check();
  expect(tab.calls()).toEqual([]);
});

for (const [name, interrupt] of [
  [
    'typing',
    (tab: Awaited<ReturnType<typeof setup>>) => tab.type('Mid-sentence'),
  ],
  [
    'a newly opened Draft',
    (tab: Awaited<ReturnType<typeof setup>>) => {
      tab.storage.writeDraft('experience', { jobTitle: 'Analyst' });
    },
  ],
] as const) {
  test(`${name} while the check is in flight keeps the newer Latest from being applied`, async () => {
    const tab = await setup();
    let release = () => {};
    newerLatest(new Promise<void>((resolve) => (release = resolve)));
    await tab.focus();
    expect(tab.paths()).toEqual([TIMELINE, NEWER_PATH]);

    interrupt(tab);
    release();
    await settle();
    expect(tab.user()).toEqual(summaryUser);
    expect(tab.sync.baseVersionId()).toBe('version-1');
    expect(tab.reloads()).toBe(0);
    expect(tab.refresh.notice()).toBe(false);
  });
}

test('a Builder submission while the check is in flight is saved, not replaced', async () => {
  const tab = await setup();
  let release = () => {};
  newerLatest(new Promise<void>((resolve) => (release = resolve)));
  await tab.focus();

  api.replies[SAVE_PATH] = [jsonReply({ error: 'private' }, 500)];
  await tab.router.fetch(builderRequest('/summary', { summary }));
  release();
  await settle();
  expect(tab.user()).toEqual({ ...summaryUser, summary: { summary } });
  expect(tab.reloads()).toBe(0);
});

for (const status of [401, 500]) {
  test(`a check answered ${status} changes nothing`, async () => {
    const tab = await setup();
    api.replies[TIMELINE] = [jsonReply({ error: 'private' }, status)];
    await tab.focus();
    expect(tab.user()).toEqual(summaryUser);
    expect(tab.refresh.notice()).toBe(false);
  });
}

test('the dock says Updated from another device after a clean-tab refresh', async () => {
  window.sessionStorage.setItem(
    STORAGE_KEY,
    JSON.stringify({
      version: 1,
      timestamp: '2026-12-20T12:00:00.000Z',
      user: summaryUser,
      drafts: {},
    }),
  );
  syncStorage.signIn();
  syncStorage.markSaved('version-1', summaryUser);
  let reloads = 0;
  const view = render(
    <SaveDock
      user={summaryUser}
      reload={async () => {
        reloads += 1;
      }}
    />,
  );
  cleanups.push(view.cleanup);
  modal(view.$('dialog') as HTMLDialogElement);
  expect(view.$('[data-refresh-notice]')).toBeNull();

  newerLatest();
  await view.act(async () => {
    await cleanTabRefresh.check();
    await settle();
  });
  expect(view.$('[data-refresh-notice]')?.textContent).toBe(
    'Updated from another device',
  );
  expect(syncRunner.status()).toBe('saved');
  expect(JSON.parse(window.sessionStorage.getItem(STORAGE_KEY)!).user).toEqual(
    OTHER_DEVICE,
  );
  expect(reloads).toBe(1);
});
