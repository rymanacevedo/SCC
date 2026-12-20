import { readTimeline, readVersion } from '../api.ts';
import { type UserStorage, userStorage } from '../user.ts';
import { adoptVersion } from './adopt.ts';
import { type SyncRunner, syncRunner } from './sync-runner.ts';
import { type SyncStorage, syncStorage } from './sync-state.ts';

export const NOTICE_MS = 8_000;
export const UPDATED_NOTICE = 'Updated from another device';

// `updated`: a newer Latest replaced the local User, so the page showing it is
// out of date. `notice-ended`: the notice about that has run its time.
export type RefreshEvent = 'updated' | 'notice-ended';
type Cancel = () => void;
type Page = Pick<
  Document,
  'querySelector' | 'querySelectorAll' | 'addEventListener' | 'visibilityState'
>;

export interface CleanTabRefreshOptions {
  sync?: Pick<SyncStorage, 'signedIn' | 'baseVersionId' | 'markSaved'>;
  storage?: Pick<UserStorage, 'read' | 'replace'>;
  runner?: Pick<SyncRunner, 'status' | 'trigger'>;
  timeline?: typeof readTimeline;
  version?: typeof readVersion;
  schedule?: (run: () => void, delayMs: number) => Cancel;
  target?: () => EventTarget;
  // The Navigation API, where the browser has it. Without it every navigation
  // loads the app again, and the check at start covers it.
  navigation?: () => EventTarget | undefined;
  page?: () => Page;
}

// The first things an owner does before a form can change under their hands.
const TOUCHES = ['pointerdown', 'keydown', 'focusin'] as const;

// Keeps an idle signed-in tab on the newest Latest. On a navigation or when
// the tab gets focus, a tab with nothing of its own to lose asks whether
// another tab or device saved since, and takes that Resume version if so. The
// tab is asked again when the answer arrives, so nothing typed, drafted or
// submitted in between is ever replaced. Its reads are background reads: they
// never count as the owner being active.
export function createCleanTabRefresh({
  sync = syncStorage,
  storage = userStorage,
  runner = syncRunner,
  timeline = readTimeline,
  version = readVersion,
  schedule = (run, delayMs) => {
    const timer = setTimeout(run, delayMs);
    return () => clearTimeout(timer);
  },
  target = () => window,
  navigation = () => (window as { navigation?: EventTarget }).navigation,
  page = () => document,
}: CleanTabRefreshOptions = {}) {
  const listeners = new Set<(event: RefreshEvent) => void>();
  let stopListening: Cancel | undefined;
  let cancelNotice: Cancel | undefined;
  let flight: object | undefined;
  // The forms as they were when the owner first touched the page, or nothing
  // while the page is untouched.
  let untouched: string | undefined;

  function announce(event: RefreshEvent) {
    for (const listener of listeners) listener(event);
  }

  function forms() {
    return JSON.stringify(
      [...page().querySelectorAll('form')].map((form) =>
        [...new FormData(form)].map(([name, value]) => [
          name,
          typeof value === 'string' ? value : value.name,
        ]),
      ),
    );
  }

  function touch() {
    untouched ??= forms();
  }

  // Typed answers the owner has not submitted, or submitted and had refused.
  function unsentEdits() {
    return (
      page().querySelector('form [aria-invalid="true"]') !== null ||
      (untouched !== undefined && untouched !== forms())
    );
  }

  function clean() {
    if (!sync.signedIn()) return false;
    const stored = storage.read();
    return (
      stored.ok &&
      Object.keys(stored.value.drafts).length === 0 &&
      runner.status(stored.value.user) === 'saved' &&
      !unsentEdits()
    );
  }

  async function check() {
    if (flight || !clean()) return;
    const current = {};
    flight = current;
    try {
      const base = sync.baseVersionId();
      const answer = await timeline({ background: true });
      const latest = answer.ok ? answer.value.versions.at(-1) : undefined;
      if (flight !== current || !latest || latest.id === base) return;
      const snapshot = await version(latest.id, undefined, {
        background: true,
      });
      if (flight !== current || !snapshot.ok) return;
      if (!clean() || sync.baseVersionId() !== base) return;
      const adopted = adoptVersion(latest.id, snapshot.value.resume, {
        storage,
        sync,
        runner,
      });
      if (!adopted) return;
      untouched = undefined;
      cancelNotice?.();
      cancelNotice = schedule(() => {
        cancelNotice = undefined;
        announce('notice-ended');
      }, NOTICE_MS);
      announce('updated');
    } finally {
      if (flight === current) flight = undefined;
    }
  }

  const onFocus = () => void check();
  const onVisible = () => {
    if (page().visibilityState === 'visible') void check();
  };
  const onNavigated = () => {
    untouched = undefined;
    void check();
  };

  return {
    check,
    // True for a short while after a newer Latest was taken.
    notice: () => cancelNotice !== undefined,
    subscribe(listener: (event: RefreshEvent) => void) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    // Called once when the app loads.
    start() {
      if (!stopListening) {
        const controller = new AbortController();
        const options = { signal: controller.signal };
        target().addEventListener('focus', onFocus, options);
        navigation()?.addEventListener('navigatesuccess', onNavigated, options);
        page().addEventListener('visibilitychange', onVisible, options);
        for (const type of TOUCHES)
          page().addEventListener(type, touch, { ...options, capture: true });
        stopListening = () => controller.abort();
      }
      void check();
    },
    stop() {
      stopListening?.();
      stopListening = undefined;
      cancelNotice?.();
      cancelNotice = undefined;
      flight = undefined;
      untouched = undefined;
    },
  };
}

export type CleanTabRefresh = ReturnType<typeof createCleanTabRefresh>;
export const cleanTabRefresh = createCleanTabRefresh();
