import {
  isValidDurationMinutes,
  MAX_COMPLETION_MINUTES,
  MIN_COMPLETION_MINUTES,
} from '../../shared/exports.ts';
import { APP_ROUTE_PATTERNS } from '../../shared/routes.ts';
import { flags } from '../flags.ts';

export const COMPLETION_TIMER_KEY = 'scc:completion-timer';
export const IDLE_CAP_MS = 5 * 60_000;
export const MINUTE_MS = 60_000;
export const MAX_ACTIVE_MS = MAX_COMPLETION_MINUTES * MINUTE_MS;

const TIMER_VERSION = 1;
const USER_STORAGE_KEY = 'scc:user';
const NON_BUILDER_PATHS = new Set<string>([
  '/',
  '/admin',
  '/privacy',
  '/timeline',
]);
const BUILDER_OR_PREVIEW_PATHS = new Set<string>(
  APP_ROUTE_PATTERNS.filter((path) => !NON_BUILDER_PATHS.has(path)),
);

type RunningTimerState = {
  version: typeof TIMER_VERSION;
  status: 'running';
  accumulatedMs: number;
  lastInteractionAt: number | null;
  accountedUntil: number | null;
};
type TimerState =
  | RunningTimerState
  | { version: typeof TIMER_VERSION; status: 'stopped' | 'ineligible' };

type ReadResult =
  | { kind: 'ok'; state: TimerState }
  | { kind: 'absent' }
  | { kind: 'corrupt' }
  | { kind: 'unavailable' };

const resetListeners = new Set<() => void>();

export function onCompletionTimerReset(listener: () => void): () => void {
  resetListeners.add(listener);
  return () => {
    resetListeners.delete(listener);
  };
}

export function clearCompletionTimer(storage: Storage, notify = true) {
  try {
    storage.removeItem(COMPLETION_TIMER_KEY);
  } catch {}
  if (notify) {
    for (const listener of resetListeners) listener();
  }
}

export function roundDurationMinutes(ms: number): number | undefined {
  if (!Number.isFinite(ms) || ms < 0 || ms > MAX_ACTIVE_MS) return undefined;
  const rounded = Math.max(MIN_COMPLETION_MINUTES, Math.round(ms / MINUTE_MS));
  return isValidDurationMinutes(rounded) ? rounded : undefined;
}

export function isBuilderOrPreviewPath(pathname: string): boolean {
  return BUILDER_OR_PREVIEW_PATHS.has(pathname);
}

function isValidTime(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0;
}

function parseTimerState(raw: string): TimerState | null {
  let value: unknown;
  try {
    value = JSON.parse(raw);
  } catch {
    return null;
  }
  if (!value || typeof value !== 'object') return null;
  const record = value as Record<string, unknown>;
  if (record.version !== TIMER_VERSION) return null;
  if (record.status === 'stopped' || record.status === 'ineligible')
    return { version: TIMER_VERSION, status: record.status };
  if (record.status !== 'running') return null;
  const { accumulatedMs, lastInteractionAt, accountedUntil } = record;
  if (
    typeof accumulatedMs !== 'number' ||
    !Number.isFinite(accumulatedMs) ||
    accumulatedMs < 0 ||
    accumulatedMs > MAX_ACTIVE_MS
  )
    return null;
  if (lastInteractionAt === null && accountedUntil === null)
    return {
      version: TIMER_VERSION,
      status: 'running',
      accumulatedMs,
      lastInteractionAt: null,
      accountedUntil: null,
    };
  if (
    isValidTime(lastInteractionAt) &&
    isValidTime(accountedUntil) &&
    accountedUntil >= lastInteractionAt &&
    accountedUntil <= lastInteractionAt + IDLE_CAP_MS
  )
    return {
      version: TIMER_VERSION,
      status: 'running',
      accumulatedMs,
      lastInteractionAt,
      accountedUntil,
    };
  return null;
}

function advance(
  state: RunningTimerState,
  now: number,
): { ok: true; state: RunningTimerState } | { ok: false } {
  if (state.lastInteractionAt === null || state.accountedUntil === null)
    return { ok: true, state };
  if (
    !Number.isFinite(now) ||
    now < state.accountedUntil ||
    now < state.lastInteractionAt
  )
    return { ok: false };
  const end = Math.min(now, state.lastInteractionAt + IDLE_CAP_MS);
  const accumulatedMs = state.accumulatedMs + (end - state.accountedUntil);
  if (!Number.isFinite(accumulatedMs) || accumulatedMs > MAX_ACTIVE_MS)
    return { ok: false };
  return {
    ok: true,
    state: {
      ...state,
      accumulatedMs,
      accountedUntil: end,
    },
  };
}

function defaultHasContent(storage: Storage): boolean {
  try {
    const raw = storage.getItem(USER_STORAGE_KEY);
    if (raw === null) return false;
    const parsed = JSON.parse(raw) as {
      user?: Record<string, unknown>;
      drafts?: Record<string, unknown>;
    };
    if (!parsed || typeof parsed !== 'object') return true;
    const hasUser =
      parsed.user !== undefined &&
      typeof parsed.user === 'object' &&
      parsed.user !== null &&
      Object.keys(parsed.user).length > 0;
    const hasDrafts =
      parsed.drafts !== undefined &&
      typeof parsed.drafts === 'object' &&
      parsed.drafts !== null &&
      Object.keys(parsed.drafts).length > 0;
    return hasUser || hasDrafts;
  } catch {
    return true;
  }
}

function isAnswerTarget(event: Event): boolean {
  const target = event.target;
  if (!(target instanceof Element)) return false;
  if (event.type === 'click') {
    return Boolean(
      target.closest('[data-suggestion-pick]') ||
      target.closest('form[data-builder-form] button[name]'),
    );
  }
  if (event.type === 'input' || event.type === 'change') {
    return Boolean(target.closest('form[data-builder-form]'));
  }
  return false;
}

export interface CompletionTimerOptions {
  storage?: () => Storage;
  now?: () => number;
  page?: () => Pick<
    Document,
    'visibilityState' | 'addEventListener' | 'removeEventListener'
  >;
  target?: () => EventTarget;
  navigation?: () => EventTarget | undefined;
  pathname?: () => string;
  enabled?: () => boolean;
  subscribeFlags?: (listener: (enabled: boolean) => void) => () => void;
  hasContent?: () => boolean;
  listenResets?: boolean;
}

export function createCompletionTimer({
  storage = () => window.sessionStorage,
  now = Date.now,
  page = () => document,
  target = () => window,
  navigation = () => (window as { navigation?: EventTarget }).navigation,
  pathname = () => window.location.pathname,
  enabled = () => flags.current().adminDashboard,
  subscribeFlags = (listener) =>
    flags.subscribe((next) => listener(next.adminDashboard)),
  hasContent = () => defaultHasContent(storage()),
  listenResets = false,
}: CompletionTimerOptions = {}) {
  let stopListening: (() => void) | undefined;
  let answeredWhileDisabled = false;

  const isVisible = () => page().visibilityState === 'visible';
  const onTrackedPath = () => isBuilderOrPreviewPath(pathname());

  function readState(): ReadResult {
    try {
      const raw = storage().getItem(COMPLETION_TIMER_KEY);
      if (raw === null) return { kind: 'absent' };
      const parsed = parseTimerState(raw);
      return parsed ? { kind: 'ok', state: parsed } : { kind: 'corrupt' };
    } catch {
      return { kind: 'unavailable' };
    }
  }

  function writeState(state: TimerState): boolean {
    try {
      storage().setItem(COMPLETION_TIMER_KEY, JSON.stringify(state));
      return true;
    } catch {
      return false;
    }
  }

  function removeState() {
    try {
      storage().removeItem(COMPLETION_TIMER_KEY);
    } catch {}
  }

  function markIneligible() {
    writeState({ version: TIMER_VERSION, status: 'ineligible' });
  }

  function pause() {
    if (!enabled()) return;
    const current = readState();
    if (current.kind === 'corrupt') {
      markIneligible();
      return;
    }
    if (current.kind !== 'ok' || current.state.status !== 'running') return;
    if (current.state.lastInteractionAt === null) return;
    const advanced = advance(current.state, now());
    if (!advanced.ok) {
      markIneligible();
      return;
    }
    writeState({
      ...advanced.state,
      lastInteractionAt: null,
      accountedUntil: null,
    });
  }

  function recordInteraction(isAnswer: boolean) {
    if (!onTrackedPath()) return;
    if (!enabled()) {
      if (isAnswer) {
        const current = readState();
        if (current.kind !== 'ok' || current.state.status !== 'running')
          answeredWhileDisabled = true;
      }
      return;
    }
    if (!isVisible()) return;
    const at = now();
    if (!isValidTime(at)) {
      markIneligible();
      return;
    }
    const current = readState();
    if (current.kind === 'unavailable') return;
    if (current.kind === 'corrupt') {
      markIneligible();
      return;
    }
    if (current.kind === 'absent') {
      if (!isAnswer) return;
      if (answeredWhileDisabled || hasContent()) {
        markIneligible();
        return;
      }
      writeState({
        version: TIMER_VERSION,
        status: 'running',
        accumulatedMs: 0,
        lastInteractionAt: at,
        accountedUntil: at,
      });
      return;
    }
    if (current.state.status !== 'running') return;
    const advanced = advance(current.state, at);
    if (!advanced.ok) {
      markIneligible();
      return;
    }
    writeState({
      ...advanced.state,
      lastInteractionAt: at,
      accountedUntil: at,
    });
  }

  function handleFlagChange(isEnabled: boolean) {
    if (!isEnabled) {
      removeState();
      return;
    }
    const current = readState();
    if (current.kind === 'unavailable') return;
    if (current.kind === 'corrupt') {
      markIneligible();
      return;
    }
    if (current.kind === 'absent' && (answeredWhileDisabled || hasContent())) {
      markIneligible();
    }
  }

  function clear() {
    answeredWhileDisabled = false;
    removeState();
  }

  function stop(): number | undefined {
    if (!enabled()) return undefined;
    const current = readState();
    if (current.kind === 'corrupt') {
      markIneligible();
      return undefined;
    }
    if (current.kind !== 'ok' || current.state.status !== 'running')
      return undefined;
    const advanced = advance(current.state, now());
    if (!advanced.ok) {
      markIneligible();
      return undefined;
    }
    if (!writeState({ version: TIMER_VERSION, status: 'stopped' }))
      return undefined;
    return roundDurationMinutes(advanced.state.accumulatedMs);
  }

  function start() {
    stopListening?.();
    const initial = readState();
    if (initial.kind === 'corrupt') {
      if (enabled()) markIneligible();
      else removeState();
    } else if (initial.kind === 'ok' && initial.state.status === 'running') {
      // Fresh JS boot (e.g. after refresh): never add time spent away.
      writeState({
        ...initial.state,
        lastInteractionAt: null,
        accountedUntil: null,
      });
    }

    const doc = page();
    const win = target();
    const nav = navigation();
    const options = { capture: true, passive: true };
    const onAnswerEvent = (event: Event) =>
      recordInteraction(isAnswerTarget(event));
    const onClick = (event: Event) => {
      if (isAnswerTarget(event)) recordInteraction(true);
    };
    const onInteraction = () => recordInteraction(false);
    const onVisibility = () => {
      if (doc.visibilityState === 'hidden') pause();
    };
    const onNavigate = () => {
      if (!onTrackedPath()) pause();
    };

    doc.addEventListener('input', onAnswerEvent, options);
    doc.addEventListener('change', onAnswerEvent, options);
    doc.addEventListener('click', onClick, options);
    doc.addEventListener('pointerdown', onInteraction, options);
    doc.addEventListener('keydown', onInteraction, options);
    doc.addEventListener('visibilitychange', onVisibility);
    win.addEventListener('pagehide', pause);
    win.addEventListener('popstate', onNavigate);
    nav?.addEventListener('navigatesuccess', onNavigate);
    const stopFlags = subscribeFlags(handleFlagChange);
    const stopResets = listenResets
      ? onCompletionTimerReset(() => {
          answeredWhileDisabled = false;
        })
      : () => {};

    stopListening = () => {
      doc.removeEventListener('input', onAnswerEvent, options);
      doc.removeEventListener('change', onAnswerEvent, options);
      doc.removeEventListener('click', onClick, options);
      doc.removeEventListener('pointerdown', onInteraction, options);
      doc.removeEventListener('keydown', onInteraction, options);
      doc.removeEventListener('visibilitychange', onVisibility);
      win.removeEventListener('pagehide', pause);
      win.removeEventListener('popstate', onNavigate);
      nav?.removeEventListener('navigatesuccess', onNavigate);
      stopFlags();
      stopResets();
    };
  }

  return {
    start,
    destroy() {
      stopListening?.();
      stopListening = undefined;
    },
    recordAnswer: () => recordInteraction(true),
    recordActivity: () => recordInteraction(false),
    pause,
    stop,
    clear,
  };
}

export type CompletionTimer = ReturnType<typeof createCompletionTimer>;
export const completionTimer = createCompletionTimer({ listenResets: true });
