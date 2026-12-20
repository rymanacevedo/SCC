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
  signOut,
} from '../api.ts';
import { type UserStorage, userStorage } from '../user.ts';
import { cleanTabRefresh } from './clean-tab-refresh.ts';
import { hasUnsavedWork, readLocalWork } from './local-work.ts';
import { type SyncRunner, syncRunner } from './sync-runner.ts';
import { type SyncStorage, syncStorage } from './sync-state.ts';

export const SESSION_ENDED = 'Your session ended. Sign in again to continue.';
export const OWNER_CHANGED =
  'You signed in with another email in this browser. Sign in again to continue here.';
export const HOME_PAGE = '/';
export const SESSION_CHANNEL = 'scc:session';
export const ACTIVITY_RECORD_MS = 15_000;
export const KEEP_ALIVE_MS = 60_000;

type Cancel = () => void;
type Navigate = (path: string) => Promise<unknown> | unknown;
type Announcement =
  | { type: 'signed-in' | 'signed-out' | 'ended' }
  | { type: 'active'; idleDeadline: number };
type Message = Announcement & { owner: string };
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
  api?: {
    signOut: (owner: string | undefined) => Promise<unknown>;
    deleteTimeline: () => Promise<{ ok: boolean }>;
    keepAlive: () => Promise<unknown>;
  };
  sessionEnded?: (listener: (code?: string) => void) => Cancel;
  schedule?: (run: () => void, delayMs: number) => Cancel;
  now?: () => number;
  target?: () => EventTarget;
  channel?: () => SessionChannel | undefined;
  navigate?: Navigate;
}

export function createOwnerSession({
  sync = syncStorage,
  runner = syncRunner,
  refresh = cleanTabRefresh,
  user = userStorage,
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
}: OwnerSessionOptions = {}) {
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
      link?.postMessage({ ...message, owner });
    } catch {}
  }

  function disarm() {
    cancelTimer?.();
    cancelTimer = undefined;
  }

  function wipe() {
    disarm();
    warning = false;
    runner.stop();
    refresh.stop();
    user.clear();
    sync.clear();
    if (stopListening) {
      runner.start();
      refresh.start();
    } else runner.refresh();
    announce();
  }

  async function leave(message?: string, go: Navigate = navigate) {
    notice = message;
    wipe();
    try {
      await go(HOME_PAGE);
    } catch {}
  }

  const idleDeadline = () => sync.idleDeadline() ?? 0;

  function arm() {
    disarm();
    if (!sync.signedIn()) return;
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
    if (!sync.signedIn()) return;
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

  function end(code?: string) {
    if (!sync.signedIn()) return;
    if (code === AUTH_REFUSALS.ownerChanged) {
      void leave(OWNER_CHANGED);
      return;
    }
    tell({ type: 'ended' });
    void leave(SESSION_ENDED);
  }

  function receive(data: unknown) {
    if (!sync.signedIn() || !data || typeof data !== 'object') return;
    const message = data as {
      type?: unknown;
      owner?: unknown;
      idleDeadline?: unknown;
    };
    if (message.owner !== sync.owner()) {
      if (message.type === 'signed-in' && typeof message.owner === 'string')
        void leave(OWNER_CHANGED);
      return;
    }
    if (message.type === 'signed-out') void leave();
    else if (message.type === 'ended') void leave(SESSION_ENDED);
    else if (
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
      link = channel();
      if (link) link.onmessage = ({ data }) => receive(data);
      const stopEnded = sessionEnded(end);
      const stopRunner = runner.subscribe(() => {
        if (sync.signedIn() && !cancelTimer) arm();
      });
      stopListening = () => {
        events.removeEventListener('pointerdown', onActivity, options);
        events.removeEventListener('keydown', onActivity, options);
        for (const wake of ['pageshow', 'focus', 'visibilitychange'])
          events.removeEventListener(wake, arm);
        link?.close();
        link = undefined;
        stopEnded();
        stopRunner();
      };
      if (sync.signedIn() && now() >= idleDeadline()) {
        wipe();
        notice = SESSION_ENDED;
        return { expired: true };
      }
      arm();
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
      if (!sync.holdOwner(owner)) return false;
      tell({ type: 'signed-in' }, owner);
      return true;
    },
    async signOut(go?: Navigate) {
      if (sync.signedIn()) tell({ type: 'signed-out' });
      notice = undefined;
      const owner = sync.owner();
      wipe();
      try {
        await api.signOut(owner);
      } catch {}
      await leave(undefined, go);
    },
    async deleteAll(go?: Navigate) {
      const result = await api.deleteTimeline();
      if (!result.ok) return false;
      tell({ type: 'signed-out' });
      await leave(undefined, go);
      return true;
    },
    staySignedIn: () => active(true),
    warning: () => warning,
    unsaved: () =>
      sync.signedIn() &&
      hasUnsavedWork(readLocalWork(user), runner.status() === 'saved'),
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
