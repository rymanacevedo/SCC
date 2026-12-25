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
  initialStorage,
}: {
  initialStorage?: Storage;
} = {}) {
  const storage = initialStorage ?? createSessionStorageMock();
  const env = createFakePage();
  let now = Date.UTC(2026, 0, 1, 12, 0, 0);
  const makeTimer = () =>
    createCompletionTimer({
      storage: () => storage,
      now: () => now,
      page: () => env.page,
      target: () => env.win,
      navigation: () => env.nav,
      pathname: env.pathname,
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
    ctx.env.navigate('/');
    ctx.timer.recordActivity();
    ctx.advance(15 * MINUTE_MS);
    ctx.env.navigate('/info');
    ctx.timer.recordActivity();
    ctx.advance(10 * MINUTE_MS);
    expect(ctx.storage.getItem(COMPLETION_TIMER_KEY)).toBeNull();

    const form = document.createElement('form');
    form.setAttribute('data-builder-form', '');
    const input = document.createElement('input');
    form.appendChild(input);
    ctx.env.dispatchDoc('input', input);
    expect(ctx.storage.getItem(COMPLETION_TIMER_KEY)).not.toBeNull();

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
    ctx.advance(30 * MINUTE_MS);
    ctx.timer.recordActivity();
    ctx.advance(MINUTE_MS);
    ctx.env.setVisibility('hidden');
    ctx.advance(30 * MINUTE_MS);
    ctx.env.setVisibility('visible');
    ctx.advance(10 * MINUTE_MS);
    ctx.env.navigate('/resume');
    ctx.timer.recordActivity();
    ctx.advance(2 * MINUTE_MS);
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
    ctx.env.hidePage();
    ctx.advance(20 * MINUTE_MS);
    ctx.refresh();
    ctx.advance(10 * MINUTE_MS);
    ctx.timer.recordActivity();
    ctx.advance(MINUTE_MS);
    ctx.env.navigate('/timeline');
    ctx.advance(15 * MINUTE_MS);
    ctx.env.navigate('/resume');
    ctx.timer.recordActivity();
    ctx.advance(MINUTE_MS);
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
    ctx.timer.recordActivity();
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
    const steps = MAX_ACTIVE_MS / IDLE_CAP_MS;
    for (let i = 0; i < steps; i++) {
      ctx.advance(IDLE_CAP_MS);
      ctx.timer.recordActivity();
    }
    ctx.advance(1);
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

    ctx.timer.recordAnswer();
    ctx.advance(2 * MINUTE_MS);
    expect(ctx.timer.stop()).toBe(2);

    userStore.replace({ summary: { summary: 'Saved summary text' } });
    expect(ctx.storage.getItem(COMPLETION_TIMER_KEY)).toBeNull();
    ctx.timer.recordAnswer();
    ctx.advance(4 * MINUTE_MS);
    expect(ctx.timer.stop()).toBeUndefined();
  } finally {
    ctx.cleanup();
  }
});

test('excludes existing content without a timer', () => {
  const existing = setup();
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
    existing.timer.recordAnswer();
    existing.advance(2 * MINUTE_MS);
    expect(existing.timer.stop()).toBeUndefined();
  } finally {
    existing.cleanup();
  }
});

test('preserves running time across refresh with saved content', () => {
  const refreshed = setup();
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
    refreshed.timer.recordActivity();
    refreshed.advance(MINUTE_MS);
    expect(refreshed.timer.stop()).toBe(3);
  } finally {
    refreshed.cleanup();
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
