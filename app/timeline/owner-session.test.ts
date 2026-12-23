import { expect, test } from 'bun:test';
import { summary, summaryUser } from '../../test/builder-fixtures.ts';
import { createSessionStorageMock } from '../../test/storage.ts';
import { BACKUP_KEY, createUserStorage, STORAGE_KEY } from '../user.ts';
import { createFormEdits } from './local-work.ts';
import {
  createOwnerSession,
  OWNER_CHANGED,
  SESSION_ENDED,
  type SessionChannel,
  UNSAVED_QUERY_MS,
  WORKER_REQUEST_TIMEOUT_MS,
} from './owner-session.ts';
import { createSyncRunner } from './sync-runner.ts';
import { createSyncStorage, SYNC_KEY } from './sync-state.ts';

const MINUTE_MS = 60_000;
const START = Date.UTC(2026, 11, 20, 12);
const settle = () => new Promise((done) => setTimeout(done, 0));
const OWNER = 'a'.repeat(64);
const OTHER_OWNER = 'b'.repeat(64);

function browser() {
  const clock = { now: START };
  let timers: { run: () => void; at: number; delayMs: number }[] = [];
  let links: SessionChannel[] = [];
  const frozen = new Set<SessionChannel>();

  function tab() {
    const mock = createSessionStorageMock();
    const storage = createUserStorage(
      () => mock,
      () => {},
    );
    const sync = createSyncStorage(
      () => mock,
      () => clock.now,
    );
    const target = new EventTarget();
    let ownLink: SessionChannel | undefined;
    const requests = { signOut: 0, deleteTimeline: 0, keepAlive: 0 };
    let signedOutAs: (string | undefined)[] = [];
    const replies = { deleteTimeline: true };
    let stalled = false;
    let abandoned: string[] = [];
    const stall = (name: string, signal?: AbortSignal) =>
      new Promise<never>((_, reject) => {
        signal?.addEventListener('abort', () => {
          abandoned = [...abandoned, name];
          reject(signal.reason);
        });
      });
    let saves: ((result: unknown) => void)[] = [];
    let navigations: string[] = [];
    let ended: ((code?: string, sentAt?: number) => void)[] = [];
    const runner = createSyncRunner({
      sync,
      user: () => {
        const stored = storage.read();
        return stored.ok ? stored.value.user : undefined;
      },
      save: () =>
        new Promise((resolve) => {
          saves = [...saves, resolve as (result: unknown) => void];
        }),
      schedule: () => () => {},
      now: () => clock.now,
      target: () => target,
    });
    const navigation = new EventTarget();
    const edits = createFormEdits({
      page: () => document,
      navigation: () => navigation,
    });
    edits.start();
    const session = createOwnerSession({
      sync,
      runner,
      user: storage,
      edits,
      api: {
        signOut: async (owner, signal) => {
          requests.signOut += 1;
          signedOutAs = [...signedOutAs, owner];
          if (stalled) await stall('signOut', signal);
        },
        deleteTimeline: async (signal) => {
          requests.deleteTimeline += 1;
          if (stalled) await stall('deleteTimeline', signal);
          return { ok: replies.deleteTimeline };
        },
        keepAlive: async () => {
          requests.keepAlive += 1;
        },
      },
      sessionEnded(listener) {
        ended = [...ended, listener];
        return () => {
          ended = ended.filter((candidate) => candidate !== listener);
        };
      },
      schedule(run, delayMs) {
        const timer = { run, at: clock.now + delayMs, delayMs };
        timers = [...timers, timer];
        return () => {
          timers = timers.filter((candidate) => candidate !== timer);
        };
      },
      now: () => clock.now,
      target: () => target,
      channel() {
        const link: SessionChannel = {
          onmessage: null,
          postMessage(message) {
            for (const other of links)
              if (other !== link && !frozen.has(other))
                other.onmessage?.({ data: structuredClone(message) });
          },
          close() {
            links = links.filter((candidate) => candidate !== link);
          },
        };
        links = [...links, link];
        ownLink = link;
        return link;
      },
      navigate: async (path) => {
        navigations = [...navigations, path];
      },
    });
    return {
      mock,
      storage,
      sync,
      runner,
      session,
      edits,
      navigation,
      target,
      requests,
      replies,
      get navigations() {
        return navigations;
      },
      get saves() {
        return saves;
      },
      get signedOutAs() {
        return signedOutAs;
      },
      get abandoned() {
        return abandoned;
      },
      stallWorker() {
        stalled = true;
      },
      work() {
        for (const section of ['info', 'experience'] as const)
          storage.write(section, summaryUser[section]!);
        storage.writeDraft('education', { schoolName: 'Draft School' });
        mock.setItem(BACKUP_KEY, '{"user":"unreadable"}');
      },
      signIn(owner = OWNER) {
        session.verified(owner);
        const stored = storage.read();
        sync.markSaved('version-1', stored.ok ? stored.value.user : {});
        runner.trigger();
      },
      unauthorized(code?: string, sentAt?: number) {
        for (const listener of ended) listener(code, sentAt);
      },
      deleteReply(answer: Promise<boolean>) {
        replies.deleteTimeline = answer as unknown as boolean;
      },
      freeze() {
        if (ownLink) frozen.add(ownLink);
      },
      press: () => target.dispatchEvent(new Event('keydown')),
      wake: () => target.dispatchEvent(new Event('visibilitychange')),
      keys: () =>
        [STORAGE_KEY, BACKUP_KEY, SYNC_KEY].filter(
          (key) => mock.getItem(key) !== null,
        ),
    };
  }

  return {
    clock,
    tab,
    queryTimers: () =>
      timers.filter(({ delayMs }) => delayMs === UNSAVED_QUERY_MS).length,
    async advance(ms: number) {
      const until = clock.now + ms;
      for (;;) {
        const next = timers
          .filter(({ at }) => at <= until)
          .sort((a, b) => a.at - b.at)[0];
        if (!next) break;
        timers = timers.filter((candidate) => candidate !== next);
        clock.now = next.at;
        next.run();
      }
      clock.now = until;
      await settle();
    },
    sleep(ms: number) {
      clock.now += ms;
    },
  };
}

function signedInTab(shared = browser()) {
  const tab = shared.tab();
  tab.work();
  expect(tab.session.start()).toEqual({ expired: false });
  tab.signIn();
  return { shared, tab };
}

const ALL = [STORAGE_KEY, BACKUP_KEY, SYNC_KEY];

test('Sign out clears the tab and returns home before the Worker answers, then gives up on a Worker that never answers', async () => {
  const { shared, tab } = signedInTab();
  tab.stallWorker();
  let returned = false;
  void tab.session.signOut().then(() => {
    returned = true;
  });
  await settle();

  expect(returned).toBe(true);
  expect(tab.keys()).toEqual([]);
  expect(tab.sync.owner()).toBeUndefined();
  expect(tab.navigations).toEqual(['/']);
  expect(tab.signedOutAs).toEqual([OWNER]);
  expect(tab.abandoned).toEqual([]);

  await shared.advance(WORKER_REQUEST_TIMEOUT_MS);
  expect(tab.abandoned).toEqual(['signOut']);
});

test('Delete all saved data gives up on a Worker that never answers and keeps the tab as it was', async () => {
  const { shared, tab } = signedInTab();
  tab.stallWorker();
  let deleted: boolean | undefined;
  void tab.session.deleteAll().then((answer) => {
    deleted = answer;
  });
  await shared.advance(WORKER_REQUEST_TIMEOUT_MS - 1);
  expect(deleted).toBeUndefined();
  await shared.advance(1);
  expect(tab.abandoned).toEqual(['deleteTimeline']);
  expect(deleted).toBe(false);
  expect(tab.keys()).toEqual(ALL);
  expect(tab.navigations).toEqual([]);
});

test('Sign out revokes the session, clears every signed-in tab of the browser and returns home', async () => {
  const { shared, tab } = signedInTab();
  const { tab: other } = signedInTab(shared);
  const anonymous = shared.tab();
  anonymous.work();
  anonymous.session.start();
  expect(tab.keys()).toEqual(ALL);

  await tab.session.signOut();
  await settle();

  expect(tab.requests.signOut).toBe(1);
  expect(tab.keys()).toEqual([]);
  expect(tab.navigations).toEqual(['/']);
  expect(tab.session.takeNotice()).toBeUndefined();
  expect(tab.runner.status()).toBe('not-saved');

  expect(other.keys()).toEqual([]);
  expect(other.navigations).toEqual(['/']);
  expect(other.requests.signOut).toBe(0);

  expect(anonymous.keys()).toEqual([STORAGE_KEY, BACKUP_KEY]);
  expect(anonymous.navigations).toEqual([]);
});

test('Sign out clears the tab even when the Worker cannot be reached', async () => {
  const shared = browser();
  const tab = shared.tab();
  tab.work();
  const session = createOwnerSession({
    sync: tab.sync,
    runner: tab.runner,
    user: tab.storage,
    api: {
      signOut: () => Promise.reject(new TypeError('offline')),
      deleteTimeline: async () => ({ ok: false }),
      keepAlive: async () => {},
    },
    channel: () => undefined,
    navigate: async () => {},
    target: () => tab.target,
    sessionEnded: () => () => {},
  });
  tab.signIn();
  await session.signOut();
  expect(tab.keys()).toEqual([]);
});

test('a 401 cancels saving, ignores the late reply, wipes the tab and returns home with the reason', async () => {
  const { shared, tab } = signedInTab();
  const { tab: other } = signedInTab(shared);
  tab.storage.write('summary', { summary });
  tab.runner.trigger();
  expect(tab.runner.status()).toBe('saving');
  expect(tab.session.unsaved()).toBe(true);

  tab.unauthorized();
  await settle();

  expect(tab.keys()).toEqual([]);
  expect(tab.navigations).toEqual(['/']);
  expect(tab.runner.status()).toBe('not-saved');
  tab.saves[0]({
    ok: true,
    value: {
      latest: { id: 'version-2', createdAt: '', description: 'Late' },
    },
  });
  await settle();
  expect(tab.keys()).toEqual([]);
  expect(tab.session.takeNotice()).toBe(SESSION_ENDED);
  expect(tab.session.takeNotice()).toBeUndefined();

  expect(other.keys()).toEqual([]);
  expect(other.session.takeNotice()).toBe(SESSION_ENDED);
});

test('a 401 in a tab that is not signed in leaves its local work alone', async () => {
  const tab = browser().tab();
  tab.work();
  tab.session.start();
  tab.unauthorized();
  await settle();
  expect(tab.keys()).toEqual([STORAGE_KEY, BACKUP_KEY]);
  expect(tab.navigations).toEqual([]);
});

test('an idle tab warns at 78 minutes and signs out at 80', async () => {
  const { shared, tab } = signedInTab();
  let announced = 0;
  tab.session.subscribe(() => {
    announced += 1;
  });

  await shared.advance(78 * MINUTE_MS - 1);
  expect(tab.session.warning()).toBe(false);
  await shared.advance(1);
  expect(tab.session.warning()).toBe(true);
  expect(tab.session.unsaved()).toBe(true);
  expect(announced).toBe(1);
  expect(tab.keys()).toEqual(ALL);

  await shared.advance(2 * MINUTE_MS - 1);
  expect(tab.keys()).toEqual(ALL);
  await shared.advance(1);
  expect(tab.keys()).toEqual([]);
  expect(tab.navigations).toEqual(['/']);
  expect(tab.session.warning()).toBe(false);
  expect(tab.session.takeNotice()).toBe(SESSION_ENDED);
  expect(tab.requests.signOut).toBe(0);
});

test('the warning says when there are unsaved changes, and staying signed in dismisses it', async () => {
  const { shared, tab } = signedInTab();
  tab.storage.write('summary', { summary });
  await shared.advance(78 * MINUTE_MS);
  expect(tab.session.warning()).toBe(true);
  expect(tab.session.unsaved()).toBe(true);

  tab.session.staySignedIn();
  expect(tab.session.warning()).toBe(false);
  expect(tab.requests.keepAlive).toBe(1);
  await shared.advance(78 * MINUTE_MS - 1);
  expect(tab.session.warning()).toBe(false);
  expect(tab.keys()).toEqual(ALL);
});

test('the owner typing or clicking keeps the tab signed in and tells the Worker at most once a minute', async () => {
  const { shared, tab } = signedInTab();
  await shared.advance(50 * MINUTE_MS);
  tab.press();
  tab.target.dispatchEvent(new Event('pointerdown'));
  expect(tab.requests.keepAlive).toBe(1);
  await shared.advance(30_000);
  tab.press();
  expect(tab.requests.keepAlive).toBe(1);
  await shared.advance(30_000);
  tab.press();
  expect(tab.requests.keepAlive).toBe(2);

  await shared.advance(78 * MINUTE_MS - 1);
  expect(tab.session.warning()).toBe(false);
  await shared.advance(1);
  expect(tab.session.warning()).toBe(true);
});

test('a background save is not the owner being active', async () => {
  const { shared, tab } = signedInTab();
  await shared.advance(79 * MINUTE_MS);
  tab.storage.write('summary', { summary });
  tab.runner.start();
  expect(tab.runner.status()).toBe('saving');
  await shared.advance(MINUTE_MS);
  expect(tab.keys()).toEqual([]);
});

test('activity in one tab keeps the other tabs of the browser signed in', async () => {
  const { shared, tab } = signedInTab();
  const { tab: other } = signedInTab(shared);
  await shared.advance(70 * MINUTE_MS);
  tab.press();
  await shared.advance(70 * MINUTE_MS);
  expect(other.keys()).toEqual(ALL);
  expect(other.session.warning()).toBe(false);
  await shared.advance(10 * MINUTE_MS);
  expect(other.keys()).toEqual([]);
  expect(tab.keys()).toEqual([]);
});

test('a tab opened past its deadline is wiped before anything stored is read', () => {
  const shared = browser();
  const { tab } = signedInTab(shared);
  tab.session.stop();
  shared.sleep(80 * MINUTE_MS);

  expect(tab.session.start()).toEqual({ expired: true });
  expect(tab.keys()).toEqual([]);
  expect(tab.session.takeNotice()).toBe(SESSION_ENDED);
  expect(tab.requests.keepAlive).toBe(0);
});

test('signed-in metadata without a deadline is treated as expired', () => {
  const tab = browser().tab();
  tab.work();
  tab.mock.setItem(SYNC_KEY, JSON.stringify({ localRevision: 0 }));
  expect(tab.session.start()).toEqual({ expired: true });
  expect(tab.keys()).toEqual([]);
});

test('a tab that wakes past its deadline signs out before a key press can revive it', async () => {
  for (const act of ['wake', 'press'] as const) {
    const { shared, tab } = signedInTab();
    tab.storage.write('summary', { summary });
    shared.sleep(80 * MINUTE_MS);
    tab[act]();
    await settle();
    expect(tab.keys()).toEqual([]);
    expect(tab.requests.keepAlive).toBe(0);
    expect(tab.navigations).toEqual(['/']);
    expect(tab.session.takeNotice()).toBe(SESSION_ENDED);
  }
});

test('Delete all saved data wipes every signed-in tab once the Worker confirms', async () => {
  const { shared, tab } = signedInTab();
  const { tab: other } = signedInTab(shared);

  tab.replies.deleteTimeline = false;
  expect(await tab.session.deleteAll()).toBe(false);
  expect(tab.keys()).toEqual(ALL);
  expect(other.keys()).toEqual(ALL);
  expect(tab.navigations).toEqual([]);

  tab.replies.deleteTimeline = true;
  expect(await tab.session.deleteAll()).toBe(true);
  await settle();
  expect(tab.requests.deleteTimeline).toBe(2);
  expect(tab.keys()).toEqual([]);
  expect(tab.navigations).toEqual(['/']);
  expect(tab.session.takeNotice()).toBeUndefined();
  expect(other.keys()).toEqual([]);
  expect(other.navigations).toEqual(['/']);
});

test('a signed-in tab is wiped with the reason when another tab of the browser verifies a different Sign-in email', async () => {
  const { shared, tab } = signedInTab();
  const { tab: sameOwner } = signedInTab(shared);
  const verifying = shared.tab();
  verifying.session.start();

  sameOwner.session.verified(OWNER);
  await settle();
  expect(tab.keys()).toEqual(ALL);

  expect(verifying.session.verified(OTHER_OWNER)).toBe(true);
  await settle();

  for (const stale of [tab, sameOwner]) {
    expect(stale.keys()).toEqual([]);
    expect(stale.sync.owner()).toBeUndefined();
    expect(stale.navigations).toEqual(['/']);
    expect(stale.session.takeNotice()).toBe(OWNER_CHANGED);
    expect(stale.requests.signOut).toBe(0);
  }
  expect(verifying.sync.owner()).toBe(OTHER_OWNER);
});

function staleTab(shared: ReturnType<typeof browser>, owner: string) {
  const tab = shared.tab();
  tab.work();
  tab.session.start();
  tab.sync.holdOwner(owner);
  tab.sync.markSaved('version-1', {});
  return tab;
}

test('a 401 because the browser changed owner wipes only that tab, with the reason', async () => {
  const shared = browser();
  const stale = staleTab(shared, OWNER);
  const current = staleTab(shared, OTHER_OWNER);

  stale.unauthorized('owner-changed');
  await settle();

  expect(stale.keys()).toEqual([]);
  expect(stale.navigations).toEqual(['/']);
  expect(stale.session.takeNotice()).toBe(OWNER_CHANGED);
  expect(current.keys()).toEqual(ALL);
  expect(current.navigations).toEqual([]);
});

test("Sign out and session ends in one owner's tab leave another owner's tabs alone", async () => {
  const shared = browser();
  const current = staleTab(shared, OTHER_OWNER);
  const signingOut = staleTab(shared, OWNER);

  await signingOut.session.signOut();
  await settle();
  expect(signingOut.signedOutAs).toEqual([OWNER]);
  expect(current.keys()).toEqual(ALL);

  const ended = staleTab(shared, OWNER);
  ended.unauthorized();
  await settle();
  expect(ended.keys()).toEqual([]);
  expect(current.keys()).toEqual(ALL);
  expect(current.navigations).toEqual([]);
});

test('a sign-in with nothing to save still warns at 78 minutes and signs out at 80', async () => {
  const shared = browser();
  const tab = shared.tab();
  tab.session.start();
  tab.session.verified(OWNER);
  expect(tab.session.signedIn()).toBe(true);
  expect(tab.sync.signedIn()).toBe(true);

  await shared.advance(78 * MINUTE_MS);
  expect(tab.session.warning()).toBe(true);
  await shared.advance(2 * MINUTE_MS);
  expect(tab.sync.signedIn()).toBe(false);
  expect(tab.navigations).toEqual(['/']);
  expect(tab.session.takeNotice()).toBe(SESSION_ENDED);
});

test('an unfinished Draft is unsaved work even when the submitted Resume is saved', async () => {
  const { shared, tab } = signedInTab();
  tab.storage.clearDrafts();
  expect(tab.session.unsaved()).toBe(false);
  tab.storage.writeDraft('education', { schoolName: 'Draft School' });
  expect(tab.runner.status()).toBe('saved');
  expect(tab.session.unsaved()).toBe(true);
  await shared.advance(78 * MINUTE_MS);
  expect(tab.session.warning()).toBe(true);
  expect(tab.session.unsaved()).toBe(true);
});

test('a session end another tab saw for a request sent before this tab signed in leaves this tab alone', async () => {
  const shared = browser();
  const { tab } = signedInTab(shared);
  const sentAt = shared.clock.now;
  shared.sleep(1_000);
  const fresh = shared.tab();
  fresh.work();
  fresh.session.start();
  fresh.signIn();

  tab.unauthorized(undefined, sentAt);
  await settle();

  expect(tab.keys()).toEqual([]);
  expect(fresh.keys()).toEqual(ALL);
  expect(fresh.navigations).toEqual([]);
});

test('Delete all saved data confirmed after the tab changed session leaves the new session alone', async () => {
  const { tab } = signedInTab();
  let confirm: (ok: boolean) => void = () => {};
  tab.deleteReply(new Promise((resolve) => (confirm = resolve)));
  const deleting = tab.session.deleteAll();
  await tab.session.signOut();
  tab.work();
  tab.signIn(OTHER_OWNER);
  const navigations = tab.navigations.length;

  confirm(true);
  await deleting;
  await settle();
  expect(tab.keys()).toEqual(ALL);
  expect(tab.sync.owner()).toBe(OTHER_OWNER);
  expect(tab.navigations).toHaveLength(navigations);
});

test('a Builder page field changed but not submitted is unsaved work until the page is left', async () => {
  const { tab } = signedInTab();
  tab.storage.clearDrafts();
  const form = document.createElement('form');
  form.setAttribute('data-builder-form', '');
  const input = document.createElement('input');
  input.name = 'firstName';
  input.value = 'Ada';
  form.append(input);
  document.body.append(form);
  try {
    expect(tab.session.unsaved()).toBe(false);
    input.dispatchEvent(new Event('focusin', { bubbles: true }));
    expect(tab.session.unsaved()).toBe(false);
    input.value = 'Grace';
    expect(tab.session.unsaved()).toBe(true);

    tab.navigation.dispatchEvent(new Event('navigatesuccess'));
    expect(tab.session.unsaved()).toBe(false);

    input.setAttribute('aria-invalid', 'true');
    expect(tab.session.unsaved()).toBe(true);
  } finally {
    tab.edits.stop();
    form.remove();
  }
});

test('a field outside the Builder form, such as the Sign-in email, is not unsaved work', () => {
  const { tab } = signedInTab();
  tab.storage.clearDrafts();
  const form = document.createElement('form');
  const input = document.createElement('input');
  input.name = 'email';
  form.append(input);
  document.body.append(form);
  try {
    input.dispatchEvent(new Event('focusin', { bubbles: true }));
    input.value = 'ada@example.com';
    expect(tab.session.unsaved()).toBe(false);
  } finally {
    tab.edits.stop();
    form.remove();
  }
});

test('a clean tab hears about another tab of the same owner with a failed save or an unfinished Draft before signing out', async () => {
  const shared = browser();
  const { tab } = signedInTab(shared);
  tab.storage.clearDrafts();
  const { tab: other } = signedInTab(shared);
  const stranger = staleTab(shared, OTHER_OWNER);
  const anonymous = shared.tab();
  anonymous.work();
  anonymous.session.start();
  expect(stranger.session.unsaved()).toBe(true);

  expect(tab.session.unsaved()).toBe(false);
  expect(await tab.session.unsavedInBrowser()).toEqual({
    here: false,
    elsewhere: 'unsaved',
  });
  expect(other.keys()).toEqual(ALL);

  other.storage.clearDrafts();
  expect(await tab.session.unsavedInBrowser()).toEqual({
    here: false,
    elsewhere: 'none',
  });

  other.storage.write('summary', { summary });
  other.runner.trigger();
  expect(other.runner.status()).not.toBe('saved');
  expect(await tab.session.unsavedInBrowser()).toEqual({
    here: false,
    elsewhere: 'unsaved',
  });
});

test('a tab of the same owner that cannot answer is counted as unsaved work it may have', async () => {
  const shared = browser();
  const { tab } = signedInTab(shared);
  tab.storage.clearDrafts();
  const { tab: other } = signedInTab(shared);
  other.storage.clearDrafts();
  other.freeze();

  let answer: unknown;
  void tab.session.unsavedInBrowser().then((found) => {
    answer = found;
  });
  await settle();
  expect(answer).toBeUndefined();
  await shared.advance(UNSAVED_QUERY_MS);
  expect(answer).toEqual({ here: false, elsewhere: 'unknown' });
  expect(other.keys()).toEqual(ALL);
});

test('wipe and stop immediately settle pending cross-tab unsaved queries and cancel their timers', async () => {
  for (const action of ['wipe', 'stop'] as const) {
    const shared = browser();
    const { tab } = signedInTab(shared);
    tab.storage.clearDrafts();
    const { tab: other } = signedInTab(shared);
    other.storage.clearDrafts();
    other.freeze();

    const queryTimersBefore = shared.queryTimers();
    let answer: unknown;
    void tab.session.unsavedInBrowser().then((found) => {
      answer = found;
    });
    await settle();
    expect(answer).toBeUndefined();
    expect(shared.queryTimers()).toBe(queryTimersBefore + 1);

    if (action === 'wipe') await tab.session.signOut();
    else tab.session.stop();
    await settle();

    expect(answer).toEqual({ here: false, elsewhere: 'unknown' });
    expect(shared.queryTimers()).toBe(queryTimersBefore);
  }
});

test('a tab that closed or signed out is no longer asked', async () => {
  const shared = browser();
  const { tab } = signedInTab(shared);
  tab.storage.clearDrafts();
  const { tab: closed } = signedInTab(shared);
  closed.target.dispatchEvent(new Event('pagehide'));
  closed.freeze();
  const { tab: left } = signedInTab(shared);
  await left.session.signOut();
  expect(await tab.session.unsavedInBrowser()).toEqual({
    here: false,
    elsewhere: 'none',
  });
});

test('keeping local work after verifying leaves the session of another signed-in tab of the owner in place', async () => {
  const shared = browser();
  const { tab } = signedInTab(shared);
  const verifying = shared.tab();
  verifying.session.start();
  verifying.session.verified(OWNER);

  await verifying.session.release();
  expect(verifying.requests.signOut).toBe(0);
  expect(verifying.sync.owner()).toBeUndefined();
  expect(tab.keys()).toEqual(ALL);

  const alone = browser().tab();
  alone.session.start();
  alone.session.verified(OWNER);
  await alone.session.release();
  expect(alone.signedOutAs).toEqual([OWNER]);
});

function pendingTab(shared: ReturnType<typeof browser>, owner = OWNER) {
  const tab = shared.tab();
  tab.work();
  tab.session.start();
  expect(tab.session.verified(owner)).toBe(true);
  expect(tab.sync.signedIn()).toBe(false);
  return tab;
}

const LOCAL = [STORAGE_KEY, BACKUP_KEY];

test('a verified tab still choosing what to keep warns at 78 minutes and is wiped at 80, counted from verification', async () => {
  const shared = browser();
  const tab = pendingTab(shared);

  await shared.advance(78 * MINUTE_MS - 1);
  expect(tab.session.warning()).toBe(false);
  await shared.advance(1);
  expect(tab.session.warning()).toBe(true);
  expect(tab.session.unsaved()).toBe(true);

  await shared.advance(2 * MINUTE_MS);
  expect(tab.keys()).toEqual([]);
  expect(tab.sync.owner()).toBeUndefined();
  expect(tab.navigations).toEqual(['/']);
  expect(tab.session.takeNotice()).toBe(SESSION_ENDED);
});

test('activity while choosing what to keep counts, and the deadline carries into the signed-in tab', async () => {
  const shared = browser();
  const tab = pendingTab(shared);
  await shared.advance(70 * MINUTE_MS);
  tab.press();
  await shared.advance(10 * MINUTE_MS);
  expect(tab.session.warning()).toBe(false);

  tab.session.signedIn();
  await shared.advance(68 * MINUTE_MS);
  expect(tab.session.warning()).toBe(true);
  await shared.advance(2 * MINUTE_MS);
  expect(tab.keys()).toEqual([]);
});

test('a 401 while choosing what to keep wipes the tab with the reason', async () => {
  const tab = pendingTab(browser());
  tab.unauthorized();
  await settle();
  expect(tab.keys()).toEqual([]);
  expect(tab.sync.owner()).toBeUndefined();
  expect(tab.navigations).toEqual(['/']);
  expect(tab.session.takeNotice()).toBe(SESSION_ENDED);
});

test('Sign out, a session end or another email verified in another tab wipes a tab still choosing what to keep', async () => {
  const shared = browser();
  const { tab } = signedInTab(shared);
  const choosing = pendingTab(shared);
  await tab.session.signOut();
  await settle();
  expect(choosing.keys()).toEqual([]);
  expect(choosing.sync.owner()).toBeUndefined();

  const { tab: ending } = signedInTab(shared);
  const stillChoosing = pendingTab(shared);
  ending.unauthorized();
  await settle();
  expect(stillChoosing.keys()).toEqual([]);
  expect(stillChoosing.session.takeNotice()).toBe(SESSION_ENDED);

  const lastChoosing = pendingTab(shared);
  pendingTab(shared, OTHER_OWNER);
  await settle();
  expect(lastChoosing.keys()).toEqual([]);
  expect(lastChoosing.session.takeNotice()).toBe(OWNER_CHANGED);
});

test('a tab reloaded before choosing what to keep drops the verification, keeps its local work and revokes the session', async () => {
  const shared = browser();
  const tab = pendingTab(shared);
  tab.session.stop();

  expect(tab.session.start()).toEqual({ expired: false });
  await shared.advance(UNSAVED_QUERY_MS);
  expect(tab.sync.owner()).toBeUndefined();
  expect(tab.keys()).toEqual(LOCAL);
  expect(tab.signedOutAs).toEqual([OWNER]);
  expect(tab.navigations).toEqual([]);
});

test('a tab reloaded before choosing what to keep leaves the session of another signed-in tab of the owner in place', async () => {
  const shared = browser();
  const { tab: signedIn } = signedInTab(shared);
  const tab = pendingTab(shared);
  tab.session.stop();

  tab.session.start();
  await shared.advance(UNSAVED_QUERY_MS);
  expect(tab.sync.owner()).toBeUndefined();
  expect(tab.requests.signOut).toBe(0);
  expect(signedIn.keys()).toEqual(ALL);
});

test('a tab reloaded past the deadline of a verification it never finished is wiped', () => {
  const shared = browser();
  const tab = pendingTab(shared);
  tab.session.stop();
  shared.sleep(80 * MINUTE_MS);
  expect(tab.session.start()).toEqual({ expired: true });
  expect(tab.keys()).toEqual([]);
  expect(tab.sync.owner()).toBeUndefined();
});

test('releasing a verification gives up on a Worker that never answers', async () => {
  const shared = browser();
  const tab = pendingTab(shared);
  tab.stallWorker();
  let released = false;
  void tab.session.release().then(() => {
    released = true;
  });
  await settle();
  expect(tab.sync.owner()).toBeUndefined();
  expect(released).toBe(false);
  await shared.advance(WORKER_REQUEST_TIMEOUT_MS);
  expect(released).toBe(true);
  expect(tab.keys()).toEqual(LOCAL);
});
