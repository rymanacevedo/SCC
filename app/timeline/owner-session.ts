import { navigate as navigateTo } from 'remix/component';
import {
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
import { type SyncRunner, syncRunner } from './sync-runner.ts';
import { type SyncStorage, syncStorage } from './sync-state.ts';

export const SESSION_ENDED = 'Your session ended. Sign in again to continue.';
export const HOME_PAGE = '/';
export const SESSION_CHANNEL = 'scc:session';
// How often the owner's activity is written down and told to other tabs, and
// how often it is told to the Worker so its idle expiry keeps step.
export const ACTIVITY_RECORD_MS = 15_000;
export const KEEP_ALIVE_MS = 60_000;

type Cancel = () => void;
type Navigate = (path: string) => Promise<unknown> | unknown;
type Message =
  | { type: 'signed-out' | 'ended' }
  | { type: 'active'; idleDeadline: number };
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
  user?: Pick<UserStorage, 'clear'>;
  api?: {
    signOut: () => Promise<unknown>;
    deleteTimeline: () => Promise<{ ok: boolean }>;
    keepAlive: () => Promise<unknown>;
  };
  sessionEnded?: (listener: () => void) => Cancel;
  schedule?: (run: () => void, delayMs: number) => Cancel;
  now?: () => number;
  target?: () => EventTarget;
  channel?: () => SessionChannel | undefined;
  navigate?: Navigate;
}

// The signed-in state of this tab and how it ends: Sign out, Delete all saved
// data, 80 minutes without the owner doing anything, or the Worker answering
// 401. Every ending cancels saving, removes the User, its Drafts, the backup
// and the sync metadata, and returns home; nothing else in the app clears them.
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

  function tell(message: Message) {
    try {
      link?.postMessage(message);
    } catch {
      // Another tab that cannot be told still ends on its own deadline or 401.
    }
  }

  function disarm() {
    cancelTimer?.();
    cancelTimer = undefined;
  }

  function wipe() {
    disarm();
    warning = false;
    // Stopping drops the save and the refresh check in flight, so a late
    // reply writes nothing back.
    runner.stop();
    refresh.stop();
    user.clear();
    sync.clear();
    // In the running app both listen again, for the next sign-in.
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
    } catch {
      // The data is already gone; a failed navigation leaves an empty page.
    }
  }

  const idleDeadline = () => sync.idleDeadline() ?? 0;

  // Sets the one timer for whichever comes next, the warning or the sign-out,
  // and signs out at once when the deadline has already passed: a timer that
  // fires late after the computer slept lands here too.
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

  // The owner did something in this tab. A background save or refresh never
  // comes through here.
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

  function end() {
    if (!sync.signedIn()) return;
    tell({ type: 'ended' });
    void leave(SESSION_ENDED);
  }

  function receive(data: unknown) {
    if (!sync.signedIn() || !data || typeof data !== 'object') return;
    const message = data as { type?: unknown; idleDeadline?: unknown };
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
    // Called once when the app loads, before anything stored is rendered.
    // Answers whether the tab had sat past its deadline and was wiped.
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
    // Signs out every tab of this browser; other devices stay signed in. The
    // local data goes first, so it is gone even if the Worker cannot be told.
    async signOut(go?: Navigate) {
      if (sync.signedIn()) tell({ type: 'signed-out' });
      notice = undefined;
      wipe();
      try {
        await api.signOut();
      } catch {
        // The session then ends on the Worker's own idle expiry.
      }
      await leave(undefined, go);
    },
    // Hard-deletes the Resume timeline. Nothing local changes unless the
    // Worker confirms; answers whether it did.
    async deleteAll(go?: Navigate) {
      const result = await api.deleteTimeline();
      if (!result.ok) return false;
      tell({ type: 'signed-out' });
      await leave(undefined, go);
      return true;
    },
    staySignedIn: () => active(true),
    warning: () => warning,
    unsaved() {
      const status = runner.status();
      return status !== 'saved' && status !== 'not-saved';
    },
    // Why the tab was returned home, once.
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
