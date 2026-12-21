import { afterEach, beforeEach, expect, test } from 'bun:test';
import { render } from 'remix/component/test';
import { interactions } from '../../test/api-stub.ts';
import { summary, summaryUser } from '../../test/builder-fixtures.ts';
import { createUserStorage } from '../user.ts';
import { IdleWarning } from './idle-warning.tsx';
import { createOwnerSession } from './owner-session.ts';
import { createSyncRunner } from './sync-runner.ts';
import { createSyncStorage } from './sync-state.ts';

const MINUTE_MS = 60_000;
const cleanups: (() => void)[] = [];

beforeEach(() => window.sessionStorage.clear());
afterEach(() => {
  for (const cleanup of cleanups.splice(0)) cleanup();
  window.sessionStorage.clear();
});

function signedIn() {
  const clock = { now: Date.UTC(2026, 11, 20, 12) };
  let timer: (() => void) | undefined;
  const storage = createUserStorage(
    () => window.sessionStorage,
    () => {},
  );
  const sync = createSyncStorage(
    () => window.sessionStorage,
    () => clock.now,
  );
  const target = new EventTarget();
  const runner = createSyncRunner({
    sync,
    user: () => {
      const stored = storage.read();
      return stored.ok ? stored.value.user : undefined;
    },
    save: () => new Promise(() => {}),
    schedule: () => () => {},
    target: () => target,
  });
  let keptAlive = 0;
  const session = createOwnerSession({
    sync,
    runner,
    refresh: { start() {}, stop() {} },
    user: storage,
    api: {
      signOut: async () => {},
      deleteTimeline: async () => ({ ok: false }),
      keepAlive: async () => {
        keptAlive += 1;
      },
    },
    sessionEnded: () => () => {},
    schedule(run) {
      timer = run;
      return () => {
        timer = undefined;
      };
    },
    now: () => clock.now,
    target: () => target,
    channel: () => undefined,
    navigate: async () => {},
  });
  storage.write('info', summaryUser.info!);
  const stored = storage.read();
  sync.holdOwner('a'.repeat(64));
  sync.markSaved('version-1', stored.ok ? stored.value.user : {});
  session.start();
  cleanups.splice(
    cleanups.length,
    0,
    () => session.stop(),
    () => runner.stop(),
  );
  const view = render(<IdleWarning session={session} />);
  cleanups.splice(cleanups.length, 0, view.cleanup);
  const page = interactions(view);
  return {
    ...page,
    storage,
    keptAlive: () => keptAlive,
    warning: () => view.container.querySelector('[data-idle-warning]'),
    async idleFor(ms: number) {
      clock.now += ms;
      await view.act(async () => {
        timer?.();
        await new Promise((done) => setTimeout(done, 0));
      });
    },
  };
}

test('nothing is shown until a signed-in tab has been idle for 78 minutes', async () => {
  const page = signedIn();
  await page.settle();
  expect(page.warning()).toBeNull();
  await page.idleFor(78 * MINUTE_MS);
  expect(page.warning()?.getAttribute('role')).toBe('alert');
  expect(page.warning()?.textContent).toContain('signed out in 2 minutes');
  expect(page.warning()?.textContent).not.toContain('not saved');
});

test('the idle warning mentions unsaved changes, and Stay signed in dismisses it', async () => {
  const page = signedIn();
  await page.settle();
  page.storage.write('summary', { summary });
  await page.idleFor(78 * MINUTE_MS);
  expect(page.warning()?.textContent).toContain(
    'Work that is not saved yet, including unfinished entries, will be lost.',
  );
  await page.click('Stay signed in');
  expect(page.warning()).toBeNull();
  expect(page.keptAlive()).toBe(1);
});

test('at 80 idle minutes the warning goes with the session', async () => {
  const page = signedIn();
  await page.settle();
  await page.idleFor(78 * MINUTE_MS);
  await page.idleFor(2 * MINUTE_MS);
  expect(page.warning()).toBeNull();
  expect(window.sessionStorage.length).toBe(0);
});
