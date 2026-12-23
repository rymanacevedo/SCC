import { expect, test } from 'bun:test';
import { createSessionStorageMock } from '../../test/storage.ts';
import { createUserStorage, STORAGE_KEY } from '../user.ts';
import {
  COMPLETION_TIMER_KEY,
  createCompletionTimer,
  IDLE_CAP_MS,
  MAX_ACTIVE_MS,
  MINUTE_MS,
  roundDurationMinutes,
} from './completion-timer.ts';

function createFakePage() {
  const docTarget = new EventTarget();
  const winTarget = new EventTarget();
  const navTarget = new EventTarget();
  let visibilityState: DocumentVisibilityState = 'visible';
  let pathname = '/info';
  const page = {
    get visibilityState() {
      return visibilityState;
    },
    addEventListener: docTarget.addEventListener.bind(docTarget),
    removeEventListener: docTarget.removeEventListener.bind(docTarget),
  };
  return {
    page,
    win: winTarget,
    nav: navTarget,
    setVisibility(next: DocumentVisibilityState) {
      visibilityState = next;
      docTarget.dispatchEvent(new Event('visibilitychange'));
    },
    navigate(next: string) {
      pathname = next;
      navTarget.dispatchEvent(new Event('navigatesuccess'));
    },
    hidePage() {
      winTarget.dispatchEvent(new Event('pagehide'));
    },
    pathname: () => pathname,
    dispatchDoc(type: string, target?: EventTarget) {
      const event = new Event(type, { bubbles: true });
      if (target) Object.defineProperty(event, 'target', { value: target });
      docTarget.dispatchEvent(event);
    },
  };
}

function setup({
  enabled = true,
  initialStorage,
}: {
  enabled?: boolean;
  initialStorage?: Storage;
} = {}) {
  const storage = initialStorage ?? createSessionStorageMock();
  const env = createFakePage();
  let now = Date.UTC(2026, 0, 1, 12, 0, 0);
  let flagEnabled = enabled;
  let flagListener: ((value: boolean) => void) | undefined;
  const makeTimer = () =>
    createCompletionTimer({
      storage: () => storage,
      now: () => now,
      page: () => env.page,
      target: () => env.win,
      navigation: () => env.nav,
      pathname: env.pathname,
      enabled: () => flagEnabled,
      subscribeFlags(listener) {
        flagListener = listener;
        return () => {
          flagListener = undefined;
        };
      },
    });
  let timer = makeTimer();
  timer.start();
  return {
    storage,
    env,
    get timer() {
      return timer;
    },
    advance(ms: number) {
      now += ms;
    },
    setClock(value: number) {
      now = value;
    },
    setFlag(next: boolean) {
      flagEnabled = next;
      flagListener?.(next);
    },
    refresh() {
      timer.destroy();
      timer = makeTimer();
      timer.start();
    },
    cleanup() {
      timer.destroy();
    },
  };
}

test('roundDurationMinutes rounds to nearest whole minute with min 1 and discards > 8 hours before rounding', () => {
  expect(roundDurationMinutes(0)).toBe(1);
  expect(roundDurationMinutes(29_999)).toBe(1);
  expect(roundDurationMinutes(30_000)).toBe(1);
  expect(roundDurationMinutes(89_999)).toBe(1);
  expect(roundDurationMinutes(90_000)).toBe(2);
  expect(roundDurationMinutes(12 * MINUTE_MS + 30_000)).toBe(13);
  expect(roundDurationMinutes(MAX_ACTIVE_MS)).toBe(480);
  expect(roundDurationMinutes(MAX_ACTIVE_MS + 1)).toBeUndefined();
  expect(roundDurationMinutes(-1)).toBeUndefined();
  expect(roundDurationMinutes(Number.NaN)).toBeUndefined();
  expect(roundDurationMinutes(Number.POSITIVE_INFINITY)).toBeUndefined();
});

test('excludes browsing before first answer, starts on typing/selecting/Suggestion, counts Preview/Revisits/waits', () => {
  const ctx = setup();
  try {
    // Browsing home and info before answering does not start timer.
    ctx.env.navigate('/');
    ctx.timer.recordActivity();
    ctx.advance(15 * MINUTE_MS);
    ctx.env.navigate('/info');
    ctx.timer.recordActivity();
    ctx.advance(10 * MINUTE_MS);
    expect(ctx.storage.getItem(COMPLETION_TIMER_KEY)).toBeNull();

    // First answer via form input starts timer at 0.
    const form = document.createElement('form');
    form.setAttribute('data-builder-form', '');
    const input = document.createElement('input');
    form.appendChild(input);
    ctx.env.dispatchDoc('input', input);
    expect(ctx.storage.getItem(COMPLETION_TIMER_KEY)).not.toBeNull();

    // 2 min working, wait 2 min for Suggestions, 1 min Revisit, 1 min on Preview = 6 min.
    ctx.advance(2 * MINUTE_MS);
    ctx.env.navigate('/experience-entry');
    ctx.timer.recordActivity();
    ctx.advance(2 * MINUTE_MS);
    ctx.env.navigate('/summary');
    ctx.timer.recordActivity();
    ctx.advance(MINUTE_MS);
    ctx.env.navigate('/resume');
    ctx.timer.recordActivity();
    ctx.advance(MINUTE_MS);
    expect(ctx.timer.stop()).toBe(6);

    // First click stopped timer; subsequent clicks, format switches, and revisions yield undefined.
    ctx.advance(5 * MINUTE_MS);
    expect(ctx.timer.stop()).toBeUndefined();
  } finally {
    ctx.cleanup();
  }
});

test('accepting a Suggestion or selecting an education level button starts the timer', () => {
  const suggestionCtx = setup();
  try {
    suggestionCtx.env.navigate('/skills');
    const suggestion = document.createElement('button');
    suggestion.setAttribute('data-suggestion-pick', '');
    suggestionCtx.env.dispatchDoc('click', suggestion);
    suggestionCtx.advance(2 * MINUTE_MS);
    expect(suggestionCtx.timer.stop()).toBe(2);
  } finally {
    suggestionCtx.cleanup();
  }

  const educationCtx = setup();
  try {
    educationCtx.env.navigate('/education-level');
    const form = document.createElement('form');
    form.setAttribute('data-builder-form', '');
    const option = document.createElement('button');
    option.name = 'educationLevel';
    form.appendChild(option);
    educationCtx.env.dispatchDoc('click', option);
    educationCtx.advance(3 * MINUTE_MS);
    expect(educationCtx.timer.stop()).toBe(3);
  } finally {
    educationCtx.cleanup();
  }
});

test('30-minute visible break contributes 5 minutes; hidden break contributes 0 and resumes only on next interaction', () => {
  const ctx = setup();
  try {
    ctx.timer.recordAnswer();
    ctx.advance(MINUTE_MS);
    // 30-minute visible idle break -> capped at 5 min.
    ctx.advance(30 * MINUTE_MS);
    ctx.timer.recordActivity();
    // 1 min active, then hide tab for 30 minutes -> adds 0 min.
    ctx.advance(MINUTE_MS);
    ctx.env.setVisibility('hidden');
    ctx.advance(30 * MINUTE_MS);
    // Tab becomes visible again without interaction -> still paused.
    ctx.env.setVisibility('visible');
    ctx.advance(10 * MINUTE_MS);
    // Next interaction in visible Preview resumes; 2 more min active.
    ctx.env.navigate('/resume');
    ctx.timer.recordActivity();
    ctx.advance(2 * MINUTE_MS);
    // Total = 5 (visible break) + 1 (active) + 0 (hidden) + 0 (visible before interaction) + 2 = 8 min.
    expect(ctx.timer.stop()).toBe(8);
  } finally {
    ctx.cleanup();
  }
});

test('persists across refresh and sign-in to save the same Resume while excluding time away', () => {
  const ctx = setup();
  try {
    ctx.timer.recordAnswer();
    ctx.advance(2 * MINUTE_MS);
    // Refresh after saving page state; wait 20 minutes away before returning.
    ctx.env.hidePage();
    ctx.advance(20 * MINUTE_MS);
    ctx.refresh();
    // Even before interacting after refresh, time away is excluded.
    ctx.advance(10 * MINUTE_MS);
    // Leaving to /timeline pauses and excludes time spent there.
    ctx.timer.recordActivity();
    ctx.advance(MINUTE_MS);
    ctx.env.navigate('/timeline');
    ctx.advance(15 * MINUTE_MS);
    ctx.env.navigate('/resume');
    ctx.timer.recordActivity();
    ctx.advance(MINUTE_MS);
    // Total = 2 + 1 + 1 = 4 min.
    expect(ctx.timer.stop()).toBe(4);
  } finally {
    ctx.cleanup();
  }
});

test('fresh boot excludes time away even if pagehide never fired', () => {
  const ctx = setup();
  try {
    ctx.timer.recordAnswer();
    ctx.advance(2 * MINUTE_MS);
    ctx.timer.recordActivity(); // checkpoint accumulatedMs = 2 min
    // Simulate crash / refresh without pagehide, then 30 min away.
    ctx.advance(30 * MINUTE_MS);
    ctx.refresh();
    expect(ctx.timer.stop()).toBe(2);
  } finally {
    ctx.cleanup();
  }
});

test('discards measurements exceeding 8 active hours before rounding', () => {
  const ctx = setup();
  try {
    ctx.timer.recordAnswer();
    // Accumulate 8 hours in 5-minute steps.
    const steps = MAX_ACTIVE_MS / IDLE_CAP_MS;
    for (let i = 0; i < steps; i++) {
      ctx.advance(IDLE_CAP_MS);
      ctx.timer.recordActivity();
    }
    ctx.advance(1); // 8h + 1ms -> discard before rounding
    expect(ctx.timer.stop()).toBeUndefined();
  } finally {
    ctx.cleanup();
  }
});

test('clears timing on userStorage.clear and excludes reopened saved Resumes on userStorage.replace', () => {
  const ctx = setup();
  const userStore = createUserStorage(
    () => ctx.storage,
    () => {},
  );
  try {
    ctx.timer.recordAnswer();
    ctx.advance(3 * MINUTE_MS);
    userStore.clear();
    expect(ctx.storage.getItem(COMPLETION_TIMER_KEY)).toBeNull();

    // After clear (sign-out / session wipe / start over), a new Resume can be timed again.
    ctx.timer.recordAnswer();
    ctx.advance(2 * MINUTE_MS);
    expect(ctx.timer.stop()).toBe(2);

    // Replacing with a saved Resume clears timing and prevents restarting on the reopened Resume.
    userStore.replace({ summary: { summary: 'Saved summary text' } });
    expect(ctx.storage.getItem(COMPLETION_TIMER_KEY)).toBeNull();
    ctx.timer.recordAnswer();
    ctx.advance(4 * MINUTE_MS);
    expect(ctx.timer.stop()).toBeUndefined();
  } finally {
    ctx.cleanup();
  }
});

test('respects adminDashboard flag: collects nothing while disabled and skips builds already underway when enabled', () => {
  // Case 1: User starts answering while disabled, then flag flips on mid-build.
  const midBuild = setup({ enabled: false });
  try {
    midBuild.timer.recordAnswer();
    expect(midBuild.storage.getItem(COMPLETION_TIMER_KEY)).toBeNull();
    midBuild.advance(2 * MINUTE_MS);
    midBuild.setFlag(true);
    midBuild.timer.recordAnswer();
    midBuild.advance(2 * MINUTE_MS);
    expect(midBuild.timer.stop()).toBeUndefined();
  } finally {
    midBuild.cleanup();
  }

  // Case 2: Existing user content present when flag enables (no timer key).
  const existing = setup({ enabled: false });
  try {
    existing.storage.setItem(
      STORAGE_KEY,
      JSON.stringify({
        version: 1,
        timestamp: new Date().toISOString(),
        user: { info: { firstName: 'Ada' } },
        drafts: {},
      }),
    );
    existing.setFlag(true);
    existing.timer.recordAnswer();
    existing.advance(2 * MINUTE_MS);
    expect(existing.timer.stop()).toBeUndefined();
  } finally {
    existing.cleanup();
  }

  // Case 3: Refresh while timer already running keeps timing when flags.load resolves true.
  const refreshed = setup({ enabled: true });
  try {
    refreshed.timer.recordAnswer();
    refreshed.advance(2 * MINUTE_MS);
    refreshed.storage.setItem(
      STORAGE_KEY,
      JSON.stringify({
        version: 1,
        timestamp: new Date().toISOString(),
        user: { info: { firstName: 'Ada' } },
        drafts: {},
      }),
    );
    refreshed.env.hidePage();
    refreshed.refresh();
    refreshed.setFlag(true);
    refreshed.timer.recordActivity();
    refreshed.advance(MINUTE_MS);
    expect(refreshed.timer.stop()).toBe(3);
  } finally {
    refreshed.cleanup();
  }

  // Case 4: Disabling flag while running clears timing.
  const disabled = setup({ enabled: true });
  try {
    disabled.timer.recordAnswer();
    disabled.advance(MINUTE_MS);
    disabled.setFlag(false);
    expect(disabled.storage.getItem(COMPLETION_TIMER_KEY)).toBeNull();
    expect(disabled.timer.stop()).toBeUndefined();
  } finally {
    disabled.cleanup();
  }
});

test('corrupt state, clock anomalies, and unavailable storage never throw and omit unreliable measurements', () => {
  const corrupt = setup();
  try {
    corrupt.storage.setItem(COMPLETION_TIMER_KEY, '{not-json');
    corrupt.timer.recordAnswer();
    expect(corrupt.timer.stop()).toBeUndefined();
  } finally {
    corrupt.cleanup();
  }

  const clock = setup();
  try {
    clock.timer.recordAnswer();
    clock.advance(2 * MINUTE_MS);
    clock.timer.recordActivity();
    // Clock jumps backwards.
    clock.setClock(Date.UTC(2025, 0, 1));
    expect(clock.timer.stop()).toBeUndefined();
  } finally {
    clock.cleanup();
  }

  const brokenStorage = {
    length: 0,
    clear() {
      throw new Error('unavailable');
    },
    getItem() {
      throw new Error('unavailable');
    },
    key() {
      return null;
    },
    removeItem() {
      throw new Error('unavailable');
    },
    setItem() {
      throw new Error('unavailable');
    },
  } satisfies Storage;
  const unavailable = setup({ initialStorage: brokenStorage });
  try {
    expect(() => unavailable.timer.recordAnswer()).not.toThrow();
    expect(() => unavailable.timer.recordActivity()).not.toThrow();
    expect(() => unavailable.timer.pause()).not.toThrow();
    expect(unavailable.timer.stop()).toBeUndefined();
  } finally {
    unavailable.cleanup();
  }
});
