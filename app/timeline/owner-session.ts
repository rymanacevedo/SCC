import { navigate as navigateTo } from 'remix/component';
import {
  AUTH_REFUSALS,
  SESSION_IDLE_MS,
  SESSION_IDLE_WARNING_MS,
} from '../../shared/schemas/timeline.ts';
import {
  deleteTimeline,
  onSessionEnded,
  readTimeline,
  type SessionEndedListener,
  signOut,
} from '../api.ts';
import { type UserStorage, userStorage } from '../user.ts';
import { cleanTabRefresh } from './clean-tab-refresh.ts';
import {
  type FormEdits,
  formEdits,
  hasUnsavedWork,
  readLocalWork,
} from './local-work.ts';
import { type SyncRunner, syncRunner } from './sync-runner.ts';
import { type SyncStorage, syncStorage } from './sync-state.ts';

export const SESSION_ENDED = 'Your session ended. Sign in again to continue.';
export const OWNER_CHANGED =
  'You signed in with another email in this browser. Sign in again to continue here.';
export const HOME_PAGE = '/';
export const SESSION_CHANNEL = 'scc:session';
export const ACTIVITY_RECORD_MS = 15_000;
export const KEEP_ALIVE_MS = 60_000;
export const UNSAVED_QUERY_MS = 500;
export const WORKER_REQUEST_TIMEOUT_MS = 10_000;

export type UnsavedElsewhere = 'none' | 'unsaved' | 'unknown';
export const UNSAVED_ELSEWHERE: Record<
  Exclude<UnsavedElsewhere, 'none'>,
  string
> = {
  unsaved: 'Another tab in this browser has work that is not saved yet.',
  unknown:
    'Another tab in this browser did not answer, so it may have work that is not saved yet.',
};
export interface UnsavedInBrowser {
  here: boolean;
  elsewhere: UnsavedElsewhere;
}

type Cancel = () => void;
type Navigate = (path: string) => unknown;
type Announcement =
  | { type: 'signed-in' | 'signed-out' | 'hello' | 'here' | 'bye' }
  | { type: 'ended'; sentAt: number }
  | { type: 'active'; idleDeadline: number }
  | { type: 'ask'; query: string }
  | { type: 'answer'; query: string; to: string; unsaved: boolean };
type Message = Announcement & { owner: string; tab: string };
interface Query {
  waiting: Set<string>;
  unsaved: boolean;
  finish(): void;
}
export interface SessionChannel {
  postMessage(message: Message): void;
  onmessage: ((event: { data: unknown }) => void) | null;
  close(): void;
}

export interface OwnerSessionOptions {
  sync?: SyncStorage;
  runner?: Pick<
    SyncRunner,
    'start' | 'stop' | 'status' | 'subscribe' | 'refresh'
  >;
  refresh?: { start(): void; stop(): void };
  user?: Pick<UserStorage, 'read' | 'clear'>;
  edits?: Pick<FormEdits, 'unsent' | 'forget'>;
  api?: {
    signOut: (
      owner: string | undefined,
      signal?: AbortSignal,
    ) => Promise<unknown>;
    deleteTimeline: (signal?: AbortSignal) => Promise<{ ok: boolean }>;
    keepAlive: () => Promise<unknown>;
  };
  sessionEnded?: (listener: SessionEndedListener) => Cancel;
  schedule?: (run: () => void, delayMs: number) => Cancel;
  now?: () => number;
  target?: () => EventTarget;
  channel?: () => SessionChannel | undefined;
  navigate?: Navigate;
  newId?: () => string;
}

export function createOwnerSession({
  sync = syncStorage,
  runner = syncRunner,
  refresh = cleanTabRefresh,
  user = userStorage,
  edits = formEdits,
  api = { signOut, deleteTimeline, keepAlive: () => readTimeline() },
  sessionEnded = onSessionEnded,
  schedule = (run, delayMs) => {
    const timer = setTimeout(run, delayMs);
    return () => clearTimeout(timer);
  },
  now = Date.now,
  target = () => window,
  channel = () =>
    typeof BroadcastChannel === 'undefined'
      ? undefined
      : (new BroadcastChannel(SESSION_CHANNEL) as SessionChannel),
  navigate = (path) => navigateTo(path),
  newId = () => crypto.randomUUID(),
}: OwnerSessionOptions = {}) {
  const self = newId();
  const peers = new Set<string>();
  const queries = new Map<string, Query>();
  const listeners = new Set<() => void>();
  let cancelTimer: Cancel | undefined;
  let warning = false;
  let notice: string | undefined;
  let lastRecorded = Number.NEGATIVE_INFINITY;
  let lastKeepAlive = Number.NEGATIVE_INFINITY;
  let link: SessionChannel | undefined;
  let stopListening: Cancel | undefined;

  function announce() {
    for (const listener of listeners) listener();
  }

  function tell(message: Announcement, owner = sync.owner()) {
    if (owner === undefined) return;
    try {
      link?.postMessage({ ...message, owner, tab: self });
    } catch {}
  }

  function disarm() {
    cancelTimer?.();
    cancelTimer = undefined;
  }

  function forgetPeer(tab: string) {
    peers.delete(tab);
    for (const query of queries.values()) {
      query.waiting.delete(tab);
      if (!query.waiting.size) query.finish();
    }
  }

  function depart() {
    tell({ type: 'bye' });
    peers.clear();
    for (const query of [...queries.values()]) query.finish();
  }

  function wipe() {
    disarm();
    warning = false;
    depart();
    runner.stop();
    refresh.stop();
    user.clear();
    sync.clear();
    edits.forget();
    if (stopListening) {
      runner.start();
      refresh.start();
    } else runner.refresh();
    announce();
  }

  async function bounded<T>(request: (signal: AbortSignal) => Promise<T>) {
    const timeout = new AbortController();
    const cancel = schedule(() => timeout.abort(), WORKER_REQUEST_TIMEOUT_MS);
    try {
      return await request(timeout.signal);
    } finally {
      cancel();
    }
  }

  async function revoke(owner: string | undefined) {
    try {
      await bounded((signal) => api.signOut(owner, signal));
    } catch {}
  }

  async function release() {
    const owner = sync.owner();
    if (owner === undefined || sync.signedIn()) return;
    const shared = peers.size > 0;
    depart();
    disarm();
    warning = false;
    sync.clear();
    announce();
    if (!shared) await revoke(owner);
  }

  async function leave(message?: string, go: Navigate = navigate) {
    notice = message;
    wipe();
    try {
      await go(HOME_PAGE);
    } catch {}
  }

  const idleDeadline = () => sync.idleDeadline() ?? 0;
  const generation = () => sync.held()?.generation;
  const inSession = () => sync.owner() !== undefined || sync.signedIn();

  function arm() {
    disarm();
    if (!inSession()) return;
    const remaining = idleDeadline() - now();
    if (remaining <= 0) {
      void leave(SESSION_ENDED);
      return;
    }
    const untilWarning =
      remaining - (SESSION_IDLE_MS - SESSION_IDLE_WARNING_MS);
    const warn = untilWarning <= 0;
    cancelTimer = schedule(arm, warn ? remaining : untilWarning);
    if (warn !== warning) {
      warning = warn;
      announce();
    }
  }

  function active(force = false) {
    if (!inSession()) return;
    const at = now();
    if (at >= idleDeadline()) {
      arm();
      return;
    }
    if (!force && !warning && at - lastRecorded < ACTIVITY_RECORD_MS) return;
    lastRecorded = at;
    const deadline = at + SESSION_IDLE_MS;
    sync.keepActive(deadline);
    tell({ type: 'active', idleDeadline: deadline });
    arm();
    if (force || at - lastKeepAlive >= KEEP_ALIVE_MS) {
      lastKeepAlive = at;
      void api.keepAlive();
    }
  }

  function end(code?: string, sentAt = now()) {
    if (!inSession()) return;
    if (code === AUTH_REFUSALS.ownerChanged) {
      void leave(OWNER_CHANGED);
      return;
    }
    tell({ type: 'ended', sentAt });
    void leave(SESSION_ENDED);
  }

  const unsaved = () =>
    inSession() &&
    hasUnsavedWork(readLocalWork(user, edits), runner.status() === 'saved');

  function meet(message: {
    type?: unknown;
    tab?: unknown;
    query?: unknown;
    to?: unknown;
    unsaved?: unknown;
  }) {
    const { tab } = message;
    if (typeof tab !== 'string' || tab === self) return;
    if (message.type === 'bye') {
      forgetPeer(tab);
      return;
    }
    peers.add(tab);
    if (message.type === 'signed-in' || message.type === 'hello')
      tell({ type: 'here' });
    else if (message.type === 'ask' && typeof message.query === 'string')
      tell({
        type: 'answer',
        query: message.query,
        to: tab,
        unsaved: unsaved(),
      });
    else if (message.type === 'answer' && message.to === self) {
      const query =
        typeof message.query === 'string'
          ? queries.get(message.query)
          : undefined;
      if (!query) return;
      query.waiting.delete(tab);
      if (message.unsaved !== false) query.unsaved = true;
      if (!query.waiting.size) query.finish();
    }
  }

  function receive(data: unknown) {
    if (!data || typeof data !== 'object') return;
    const message = data as {
      type?: unknown;
      owner?: unknown;
      tab?: unknown;
      idleDeadline?: unknown;
      sentAt?: unknown;
    };
    const owner = sync.owner();
    if (owner === undefined) return;
    if (message.owner !== owner) {
      if (message.type === 'signed-in' && typeof message.owner === 'string')
        void leave(OWNER_CHANGED);
      return;
    }
    meet(message);
    if (message.type === 'signed-out') void leave();
    else if (message.type === 'ended') {
      const since = sync.held()?.since ?? Number.NEGATIVE_INFINITY;
      if (typeof message.sentAt !== 'number' || message.sentAt >= since)
        void leave(SESSION_ENDED);
    } else if (
      message.type === 'active' &&
      typeof message.idleDeadline === 'number' &&
      message.idleDeadline > idleDeadline() &&
      message.idleDeadline <= now() + SESSION_IDLE_MS
    ) {
      sync.keepActive(message.idleDeadline);
      arm();
    }
  }

  return {
    start() {
      stopListening?.();
      const events = target();
      const onActivity = () => active();
      const options = { capture: true, passive: true };
      events.addEventListener('pointerdown', onActivity, options);
      events.addEventListener('keydown', onActivity, options);
      for (const wake of ['pageshow', 'focus', 'visibilitychange'])
        events.addEventListener(wake, arm);
      const onHide = () => depart();
      const onShow = () => tell({ type: 'hello' });
      events.addEventListener('pagehide', onHide);
      events.addEventListener('pageshow', onShow);
      link = channel();
      if (link) link.onmessage = ({ data }) => receive(data);
      const stopEnded = sessionEnded(end);
      const stopRunner = runner.subscribe(() => {
        if (inSession() && !cancelTimer) arm();
      });
      stopListening = () => {
        events.removeEventListener('pointerdown', onActivity, options);
        events.removeEventListener('keydown', onActivity, options);
        for (const wake of ['pageshow', 'focus', 'visibilitychange'])
          events.removeEventListener(wake, arm);
        events.removeEventListener('pagehide', onHide);
        events.removeEventListener('pageshow', onShow);
        depart();
        link?.close();
        link = undefined;
        stopEnded();
        stopRunner();
      };
      if (inSession() && now() >= idleDeadline()) {
        wipe();
        notice = SESSION_ENDED;
        return { expired: true };
      }
      tell({ type: 'hello' });
      arm();
      const unfinished = sync.signedIn() ? undefined : generation();
      if (unfinished !== undefined)
        schedule(() => {
          if (generation() === unfinished) void release();
        }, UNSAVED_QUERY_MS);
      return { expired: false };
    },
    stop() {
      stopListening?.();
      stopListening = undefined;
      disarm();
      warning = false;
      notice = undefined;
    },
    signedIn() {
      const stored = sync.signIn();
      arm();
      return stored;
    },
    verified(owner: string) {
      depart();
      if (!sync.holdOwner(owner)) return false;
      tell({ type: 'signed-in' }, owner);
      arm();
      return true;
    },
    release,
    unsavedInBrowser(): Promise<UnsavedInBrowser> {
      const here = unsaved();
      if (!link || !peers.size || sync.owner() === undefined)
        return Promise.resolve({ here, elsewhere: 'none' });
      const id = newId();
      return new Promise((resolve) => {
        let cancel: Cancel | undefined;
        const query: Query = {
          waiting: new Set(peers),
          unsaved: false,
          finish() {
            if (!queries.delete(id)) return;
            cancel?.();
            resolve({
              here,
              elsewhere: query.unsaved
                ? 'unsaved'
                : query.waiting.size
                  ? 'unknown'
                  : 'none',
            });
          },
        };
        queries.set(id, query);
        cancel = schedule(() => query.finish(), UNSAVED_QUERY_MS);
        tell({ type: 'ask', query: id });
      });
    },
    async signOut(go: Navigate = navigate) {
      if (sync.signedIn()) tell({ type: 'signed-out' });
      notice = undefined;
      const owner = sync.owner();
      wipe();
      void revoke(owner);
      try {
        await go(HOME_PAGE);
      } catch {}
    },
    async deleteAll(go?: Navigate) {
      const sentUnder = generation();
      const result = await bounded((signal) =>
        api.deleteTimeline(signal),
      ).catch(() => ({ ok: false }));
      if (!result.ok) return false;
      if (generation() !== sentUnder) return true;
      tell({ type: 'signed-out' });
      await leave(undefined, go);
      return true;
    },
    staySignedIn: () => active(true),
    warning: () => warning,
    unsaved,
    takeNotice() {
      const message = notice;
      notice = undefined;
      return message;
    },
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
  };
}

export type OwnerSession = ReturnType<typeof createOwnerSession>;
export const ownerSession = createOwnerSession();
