import { readTimeline, readVersion } from '../api.ts';
import { type UserStorage, userStorage } from '../user.ts';
import { adoptVersion, sessionGeneration } from './adopt.ts';
import {
  type FormEdits,
  formEdits,
  hasUnsavedWork,
  readLocalWork,
} from './local-work.ts';
import { type SyncRunner, syncRunner } from './sync-runner.ts';
import { type SyncStorage, syncStorage } from './sync-state.ts';

export const NOTICE_MS = 8_000;
export const UPDATED_NOTICE = 'Updated from another device';

export type RefreshEvent = 'updated' | 'notice-ended';
type Cancel = () => void;
type Page = Pick<Document, 'addEventListener' | 'visibilityState'>;

export interface CleanTabRefreshOptions {
  sync?: Pick<SyncStorage, 'signedIn' | 'baseVersionId' | 'markSaved' | 'held'>;
  storage?: Pick<UserStorage, 'read' | 'replace'>;
  edits?: Pick<FormEdits, 'unsent' | 'forget'>;
  runner?: Pick<SyncRunner, 'status' | 'trigger'>;
  timeline?: typeof readTimeline;
  version?: typeof readVersion;
  schedule?: (run: () => void, delayMs: number) => Cancel;
  target?: () => EventTarget;
  navigation?: () => EventTarget | undefined;
  page?: () => Page;
}

export function createCleanTabRefresh({
  sync = syncStorage,
  storage = userStorage,
  edits = formEdits,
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

  function announce(event: RefreshEvent) {
    for (const listener of listeners) listener(event);
  }

  function clean() {
    if (!sync.signedIn()) return false;
    const work = readLocalWork(storage, edits);
    return (
      runner.status(work.resume) === 'saved' && !hasUnsavedWork(work, true)
    );
  }

  async function check() {
    if (flight || !clean()) return;
    const current = {};
    flight = current;
    try {
      const base = sync.baseVersionId();
      const generation = sessionGeneration(sync);
      const answer = await timeline({ background: true });
      const latest = answer.ok ? answer.value.versions.at(-1) : undefined;
      if (flight !== current || !latest || latest.id === base) return;
      const snapshot = await version(latest.id, undefined, {
        background: true,
      });
      if (flight !== current || !snapshot.ok) return;
      if (!clean() || sync.baseVersionId() !== base) return;
      const adopted = adoptVersion(
        latest.id,
        snapshot.value.resume,
        generation,
        {
          storage,
          sync,
          runner,
        },
      );
      if (!adopted) return;
      edits.forget();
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
    edits.forget();
    void check();
  };

  return {
    check,
    notice: () => cancelNotice !== undefined,
    subscribe(listener: (event: RefreshEvent) => void) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    start() {
      if (!stopListening) {
        const controller = new AbortController();
        const options = { signal: controller.signal };
        target().addEventListener('focus', onFocus, options);
        navigation()?.addEventListener('navigatesuccess', onNavigated, options);
        page().addEventListener('visibilitychange', onVisible, options);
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
    },
  };
}

export type CleanTabRefresh = ReturnType<typeof createCleanTabRefresh>;
export const cleanTabRefresh = createCleanTabRefresh();
