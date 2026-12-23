import { retryAfterMs } from '../../shared/retry-after.ts';
import type { ResumeVersion } from '../../shared/schemas/timeline.ts';
import { type SaveVersionResult, saveVersion } from '../api.ts';
import { resumeLimitErrors } from '../builder/entry-cap.ts';
import {
  type Section,
  type User,
  type UserStorage,
  userStorage,
} from '../user.ts';
import {
  type SavePlan,
  type SyncStorage,
  syncStorage,
  UNSTORED,
} from './sync-state.ts';

export const SAVE_TIMEOUT_MS = 15_000;
export const RETRY_BASE_MS = 1_000;
export const RETRY_CAP_MS = 60_000;
export const RETRY_AFTER_CAP_MS = 60 * 60_000;

export type SyncStatus =
  | 'not-saved'
  | 'saving'
  | 'saved'
  | 'unsaved'
  | 'full'
  | 'conflict'
  | 'over-limit';

export interface SaveConflict {
  latest: ResumeVersion | null;
  again: boolean;
}

type Pause = 'conflict' | 'full' | 'signed-out' | 'rejected' | 'unstored';
type SaveFailure = Extract<SaveVersionResult, { ok: false }>;
type Cancel = () => void;

export interface SyncRunnerOptions {
  sync?: SyncStorage;
  user?: () => User | undefined;
  save?: typeof saveVersion;
  schedule?: (run: () => void, delayMs: number) => Cancel;
  random?: () => number;
  now?: () => number;
  newId?: () => string;
  target?: () => EventTarget;
  timeoutMs?: number;
}

function pauseFor({ error, status }: SaveFailure): Pause | undefined {
  if (status === 409) return 'full';
  if (status === 412) return 'conflict';
  if (status === 401) return 'signed-out';
  if (status === undefined)
    return error === 'validation' ? 'rejected' : undefined;
  return status >= 400 && status < 500 && status !== 408 && status !== 429
    ? 'rejected'
    : undefined;
}

function retryDelayMs({ status, retryAfter }: SaveFailure, now: number) {
  if (status !== 429 && status !== 503) return undefined;
  const delay = retryAfterMs(retryAfter, now);
  return delay === undefined ? undefined : Math.min(delay, RETRY_AFTER_CAP_MS);
}

export function createSyncRunner({
  sync = syncStorage,
  user: readUser = () => {
    const stored = userStorage.read();
    return stored.ok ? stored.value.user : undefined;
  },
  save = saveVersion,
  schedule = (run, delayMs) => {
    const timer = setTimeout(run, delayMs);
    return () => clearTimeout(timer);
  },
  random = Math.random,
  now = Date.now,
  newId = () => crypto.randomUUID(),
  target = () => window,
  timeoutMs = SAVE_TIMEOUT_MS,
}: SyncRunnerOptions = {}) {
  const listeners = new Set<() => void>();
  const waiters = new Set<() => void>();
  let flight: object | undefined;
  let abortFlight: Cancel | undefined;
  let cancelRetry: Cancel | undefined;
  let retryNotBefore = 0;
  let failures = 0;
  let paused: Pause | undefined;
  let conflict: SaveConflict | undefined;
  let overriding = false;
  let changedInFlight = false;
  let ownerAsked = false;
  let guarded = false;
  let started = false;

  function status(user = readUser()): SyncStatus {
    if (!sync.signedIn()) return 'not-saved';
    if (flight) return 'saving';
    if (user && sync.status(user) === 'saved') return 'saved';
    if (user && resumeLimitErrors(user).length) return 'over-limit';
    return paused === 'full' || paused === 'conflict' ? paused : 'unsaved';
  }

  function warn(event: Event) {
    event.preventDefault();
    (event as BeforeUnloadEvent).returnValue = '';
  }

  function guard(wanted: boolean) {
    if (wanted === guarded) return;
    guarded = wanted;
    if (wanted) target().addEventListener('beforeunload', warn);
    else target().removeEventListener('beforeunload', warn);
  }

  function announce() {
    const current = status();
    guard(current !== 'not-saved' && current !== 'saved');
    for (const waiter of waiters) waiter();
    for (const listener of listeners) listener();
  }

  function pause(reason: Pause) {
    paused = reason;
    announce();
  }

  function clearRetry() {
    cancelRetry?.();
    cancelRetry = undefined;
    retryNotBefore = 0;
  }

  function settle(plan: SavePlan, result: Awaited<ReturnType<typeof save>>) {
    const changed = changedInFlight;
    const again = overriding;
    changedInFlight = false;
    overriding = false;
    if (result.ok) {
      failures = 0;
      if (sync.confirmSave(plan, result.value.latest.id)) run();
      else pause(UNSTORED);
      return;
    }
    const reason = pauseFor(result);
    if (reason && (reason !== 'rejected' || !changed)) {
      if (reason === 'conflict')
        conflict = { latest: result.latest ?? null, again };
      pause(reason);
      return;
    }
    if (reason) {
      run();
      return;
    }
    const retryAfter = retryDelayMs(result, now());
    const backoff =
      Math.min(RETRY_CAP_MS, RETRY_BASE_MS * 2 ** Math.min(failures, 30)) *
      (0.5 + random() / 2);
    failures += 1;
    retryNotBefore = retryAfter === undefined ? 0 : now() + retryAfter;
    cancelRetry = schedule(() => {
      cancelRetry = undefined;
      retryNotBefore = 0;
      run();
    }, retryAfter ?? backoff);
    announce();
  }

  function run() {
    if (flight) return;
    clearRetry();
    const user = readUser();
    if (user && resumeLimitErrors(user).length) {
      announce();
      return;
    }
    const plan = user && sync.planSave(user, newId);
    if (plan === UNSTORED) {
      pause(UNSTORED);
      return;
    }
    if (!user || !plan) {
      announce();
      return;
    }
    const current = {};
    const controller = new AbortController();
    const cancelTimeout = schedule(() => controller.abort(), timeoutMs);
    flight = current;
    abortFlight = () => {
      cancelTimeout();
      controller.abort();
    };
    announce();
    const background = !ownerAsked;
    ownerAsked = false;
    void save(
      {
        saveId: plan.saveId,
        previousSaveId: plan.previousSaveId,
        supersededSaveIds: plan.supersededSaveIds,
        baseVersionId: plan.baseVersionId,
        resume: user,
      },
      controller.signal,
      { background },
    ).then((result) => {
      cancelTimeout();
      if (flight !== current) return;
      flight = undefined;
      abortFlight = undefined;
      settle(plan, result);
    });
  }

  function trigger() {
    ownerAsked = true;
    join();
  }

  function join() {
    paused = undefined;
    conflict = undefined;
    if (flight) {
      changedInFlight = true;
      return;
    }
    if (cancelRetry && now() < retryNotBefore) {
      announce();
      return;
    }
    run();
  }

  function online() {
    if (cancelRetry) join();
  }

  return {
    status,
    trigger,
    retry: trigger,
    refresh: announce,
    conflict: () => conflict,
    saveOver(reviewed: ResumeVersion | null) {
      if (flight || paused !== 'conflict') return;
      if (!sync.rebase(reviewed?.id)) {
        pause(UNSTORED);
        return;
      }
      overriding = true;
      trigger();
    },
    settled(signal?: AbortSignal) {
      return new Promise<void>((resolve) => {
        const done = () => {
          if (flight && !signal?.aborted) return;
          waiters.delete(done);
          signal?.removeEventListener('abort', done);
          resolve();
        };
        waiters.add(done);
        signal?.addEventListener('abort', done);
        done();
      });
    },
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    start() {
      if (!started) target().addEventListener('online', online);
      started = true;
      run();
    },
    stop() {
      if (started) target().removeEventListener('online', online);
      started = false;
      clearRetry();
      flight = undefined;
      for (const waiter of waiters) waiter();
      abortFlight?.();
      abortFlight = undefined;
      failures = 0;
      paused = undefined;
      conflict = undefined;
      overriding = false;
      changedInFlight = false;
      ownerAsked = false;
      guard(false);
    },
  };
}

export type SyncRunner = ReturnType<typeof createSyncRunner>;
export const syncRunner = createSyncRunner();

export function withSync(
  storage: UserStorage,
  runner: Pick<SyncRunner, 'trigger'>,
): UserStorage {
  function saved<T extends { ok: boolean }>(result: T) {
    if (result.ok) runner.trigger();
    return result;
  }
  return {
    ...storage,
    write: <K extends Section>(section: K, value: NonNullable<User[K]>) =>
      saved(storage.write(section, value)),
    writeEntry: (section, entry) => saved(storage.writeEntry(section, entry)),
    deleteEntry: (section, id) => saved(storage.deleteEntry(section, id)),
  };
}
