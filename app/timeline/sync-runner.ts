import type { ResumeVersion } from '../../shared/schemas/timeline.ts';
import { type SaveVersionResult, saveVersion } from '../api.ts';
import {
  type Section,
  type User,
  type UserStorage,
  userStorage,
} from '../user.ts';
import { type SavePlan, type SyncStorage, syncStorage } from './sync-state.ts';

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
  | 'conflict';

// The Latest a save was refused against (`null` when the Worker named none),
// and whether that save was already the owner's choice to save over a conflict.
export interface SaveConflict {
  latest: ResumeVersion | null;
  again: boolean;
}

// Why automatic retries stopped: sending the same save again cannot succeed
// until the owner does something.
type Pause = 'conflict' | 'full' | 'signed-out' | 'rejected';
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

// `Retry-After` on a 429 or 503, as delay seconds or an HTTP date.
function retryAfterMs({ status, retryAfter }: SaveFailure, now: number) {
  if ((status !== 429 && status !== 503) || retryAfter === undefined)
    return undefined;
  const value = retryAfter.trim();
  const delay = /^\d+$/.test(value)
    ? Number(value) * 1_000
    : Date.parse(value) - now;
  return Number.isFinite(delay)
    ? Math.min(Math.max(delay, 0), RETRY_AFTER_CAP_MS)
    : undefined;
}

// The one place a signed-in tab uploads Resume versions from. Every reason to
// save (a Builder submission, a retry timer, the browser coming back online,
// the Retry button, a reload) asks this runner, and it keeps at most one save
// in flight, sending whatever the User is when that save starts.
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
  let flight: object | undefined;
  let abortFlight: Cancel | undefined;
  let cancelRetry: Cancel | undefined;
  let retryNotBefore = 0;
  let failures = 0;
  let paused: Pause | undefined;
  let conflict: SaveConflict | undefined;
  let overriding = false;
  let changedInFlight = false;
  // Whether the owner asked for the next save (a submission, Retry). A save
  // the runner starts on its own is a background one, which the Worker does
  // not count as the owner being active.
  let ownerAsked = false;
  let guarded = false;
  let started = false;

  function status(user = readUser()): SyncStatus {
    if (!sync.signedIn()) return 'not-saved';
    if (flight) return 'saving';
    if (user && sync.status(user) === 'saved') return 'saved';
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
    for (const listener of listeners) listener();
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
      sync.confirmSave(plan, result.value.latest.id);
      run();
      return;
    }
    const pause = pauseFor(result);
    if (pause && !changed) {
      paused = pause;
      if (pause === 'conflict')
        conflict = { latest: result.latest ?? null, again };
      announce();
      return;
    }
    if (pause) {
      run();
      return;
    }
    const retryAfter = retryAfterMs(result, now());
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
    const plan = user && sync.planSave(user, newId);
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

  // A new reason to save. It joins the save in flight, or a wait the Worker
  // asked for with `Retry-After`; otherwise it saves now.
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
    // Set while a 412 has paused saving, until the owner chooses a copy.
    conflict: () => conflict,
    // The owner's choice to keep the local copy: it is sent again, checked
    // against the Latest they reviewed, so that version stays on the Resume
    // timeline right before it. A Latest newer than that is a conflict again.
    saveOver(reviewed: ResumeVersion | null) {
      if (flight || paused !== 'conflict') return;
      sync.rebase(reviewed?.id);
      overriding = true;
      trigger();
    },
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    // Called once when the app loads: picks up edits a reload interrupted and
    // listens for the browser coming back online.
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

// User storage whose confirmed Resume writes also ask the runner to save.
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
