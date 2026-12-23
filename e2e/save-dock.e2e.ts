import { expect, test } from 'bun:test';
import type { Page } from 'puppeteer';
import { seededEnvelope } from './fixtures.ts';
import { click, clickLabel, openBrowser, waitPath } from './support.ts';

const VIEWPORT = { width: 800, height: 600 };

async function waitDockPadding(page: Page) {
  await page.waitForFunction(() => {
    const dock = document.querySelector('[data-save-dock]');
    if (!dock) return false;
    const spb = Number.parseFloat(
      getComputedStyle(document.documentElement).scrollPaddingBottom,
    );
    return (
      Number.isFinite(spb) && spb >= dock.getBoundingClientRect().height + 16
    );
  });
}

async function assertElementUnobscured(
  page: Page,
  selector: string,
  { aboveDock, allowTall = false }: { aboveDock: boolean; allowTall?: boolean },
) {
  const result = await page.evaluate(
    (selector, aboveDock, allowTall) => {
      const target = document.querySelector(selector) as HTMLElement | null;
      const dock = document.querySelector(
        '[data-save-dock]',
      ) as HTMLElement | null;
      if (!target || !dock)
        return {
          ok: false,
          reason: `Missing ${!target ? selector : '[data-save-dock]'}`,
        };
      const tr = target.getBoundingClientRect();
      const dr = dock.getBoundingClientRect();
      const top = Math.max(tr.top, 0);
      const bottom = Math.min(tr.bottom, window.innerHeight);
      const cx = tr.left + tr.width / 2;
      const cy = allowTall
        ? bottom - Math.min(20, (bottom - top) / 2)
        : (tr.top + tr.bottom) / 2;
      const hit = document.elementFromPoint(cx, cy);
      const hitSelf = Boolean(
        hit && (hit === target || target.contains(hit) || hit.contains(target)),
      );
      if ((!allowTall && tr.top < 0) || tr.bottom > window.innerHeight)
        return {
          ok: false,
          reason: `${selector} outside viewport: top=${Math.round(tr.top)} bottom=${Math.round(tr.bottom)}`,
        };
      if (aboveDock && tr.bottom > dr.top)
        return {
          ok: false,
          reason: `${selector} overlaps dock: bottom=${Math.round(tr.bottom)} dockTop=${Math.round(dr.top)}`,
        };
      if (!hitSelf)
        return {
          ok: false,
          reason: `${selector} hit blocked by ${hit?.tagName} (${hit?.getAttribute('aria-label') ?? hit?.textContent?.slice(0, 30)})`,
        };
      return {
        ok: true,
        gap: Math.round(dr.top - tr.bottom),
      };
    },
    selector,
    aboveDock,
    allowTall,
  );
  expect(result).toEqual(expect.objectContaining({ ok: true }));
}

async function assertBottomControlsClear(page: Page) {
  await page.evaluate(() =>
    window.scrollTo(0, document.documentElement.scrollHeight),
  );
  await page.waitForFunction(() => {
    const dock = document.querySelector('[data-save-dock]');
    const nav = document.querySelector('form nav');
    return Boolean(dock && nav);
  });
  await assertElementUnobscured(page, 'form nav a', { aboveDock: true });
  await assertElementUnobscured(page, 'form nav button[type="submit"]', {
    aboveDock: true,
  });
}

async function assertTabWalkClear(page: Page, expectDockControl = true) {
  await page.evaluate(() => {
    const start = document.querySelector('main h1') as HTMLElement | null;
    if (start) {
      start.setAttribute('tabindex', '-1');
      start.focus({ preventScroll: true });
      start.removeAttribute('tabindex');
    }
    window.scrollTo(0, 0);
  });
  const seen = new Set<string>();
  const visited: string[] = [];
  const issues: string[] = [];
  let sawDockControl = false;
  let sawPrevious = false;
  let sawNext = false;

  for (let step = 0; step < 25; step++) {
    await page.keyboard.press('Tab');
    const state = await page.evaluate(() => {
      const active = document.activeElement as HTMLElement | null;
      const dock = document.querySelector(
        '[data-save-dock]',
      ) as HTMLElement | null;
      const footer = document.querySelector('footer');
      if (!active || !dock || active === document.body) return null;
      const inDock = dock.contains(active);
      const inFooter = Boolean(footer?.contains(active));
      const key = `${inDock ? 'dock' : 'page'}:${active.tagName}:${active.getAttribute('name') ?? ''}:${active.textContent?.trim() ?? ''}`;
      const ar = active.getBoundingClientRect();
      const dr = dock.getBoundingClientRect();
      const hit = document.elementFromPoint(
        ar.left + ar.width / 2,
        ar.top + ar.height / 2,
      );
      const hitSelf = Boolean(
        hit && (hit === active || active.contains(hit) || hit.contains(active)),
      );
      const position = active.compareDocumentPosition(dock);
      const beforeDock = Boolean(position & Node.DOCUMENT_POSITION_FOLLOWING);
      return {
        key,
        text: active.textContent?.trim() ?? '',
        inDock,
        inFooter,
        beforeDock,
        top: Math.round(ar.top),
        bottom: Math.round(ar.bottom),
        dockTop: Math.round(dr.top),
        viewportHeight: window.innerHeight,
        hitSelf,
        hitTag: hit?.tagName ?? 'none',
      };
    });
    if (!state) continue;
    visited.push(
      `${state.key} (top=${state.top} bottom=${state.bottom} dockTop=${state.dockTop} inDock=${state.inDock} inFooter=${state.inFooter})`,
    );
    if (seen.has(state.key)) break;
    seen.add(state.key);
    if (state.inFooter) break;
    if (state.text === 'Previous') sawPrevious = true;
    if (state.text === 'Next Step') sawNext = true;
    if (state.inDock) {
      sawDockControl = true;
      if (!state.hitSelf)
        issues.push(`dock control ${state.key} hit blocked by ${state.hitTag}`);
      continue;
    }
    if (state.beforeDock) {
      if (state.top < 0 || state.bottom > state.viewportHeight)
        issues.push(
          `${state.key} outside viewport: top=${state.top} bottom=${state.bottom}`,
        );
      if (state.bottom > state.dockTop)
        issues.push(
          `${state.key} behind dock: bottom=${state.bottom} dockTop=${state.dockTop}`,
        );
      if (!state.hitSelf)
        issues.push(`${state.key} hit blocked by ${state.hitTag}`);
    }
  }

  expect(sawPrevious, `visited=${JSON.stringify(visited)}`).toBe(true);
  expect(sawNext, `visited=${JSON.stringify(visited)}`).toBe(true);
  if (expectDockControl)
    expect(sawDockControl, `visited=${JSON.stringify(visited)}`).toBe(true);
  expect(issues, `visited=${JSON.stringify(visited)}`).toEqual([]);
}

test('sticky SaveDock clears Previous, Next Step, keyboard focus, and Preview at 800×600', async () => {
  const { browser, page } = await openBrowser();
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(String(error)));
  try {
    await page.setViewport(VIEWPORT);

    // Non-dock page has no stray root scroll-padding-bottom.
    expect(
      await page.evaluate(
        () => getComputedStyle(document.documentElement).scrollPaddingBottom,
      ),
    ).toMatch(/^(auto|0px)$/);

    // 1. Collapsed SaveDock on Builder page (/info).
    const envelope = seededEnvelope();
    await page.evaluate(
      (data) => sessionStorage.setItem('scc:user', JSON.stringify(data)),
      envelope,
    );
    await page.goto(`${process.env.SCC_E2E_ORIGIN}/info`);
    await waitPath(page, '/info');
    await waitDockPadding(page);
    await assertTabWalkClear(page);
    await assertBottomControlsClear(page);

    // 2. Expanded email drawer inside SaveDock on /info.
    await clickLabel(page, 'Save my progress');
    await page.waitForSelector('form[data-save-email]');
    await waitDockPadding(page);
    await assertTabWalkClear(page);
    await assertBottomControlsClear(page);
    await clickLabel(page, 'Not now');
    await page.waitForFunction(
      () => !document.querySelector('form[data-save-email]'),
    );

    // 3. Clicking Next Step without center-scroll navigates cleanly.
    await click(page, 'form nav button[type="submit"]');
    await waitPath(page, '/experience-summary');

    // 4. Over-limit alert state inside SaveDock on /info.
    const overCap = {
      ...envelope,
      user: {
        ...envelope.user,
        education: ['a', 'b', 'c', 'd'].map((educationId) => ({
          educationId,
        })),
      },
    };
    await page.evaluate(
      (data) => sessionStorage.setItem('scc:user', JSON.stringify(data)),
      overCap,
    );
    await page.goto(`${process.env.SCC_E2E_ORIGIN}/info`);
    await waitPath(page, '/info');
    await clickLabel(page, 'Save my progress');
    await page.waitForSelector('[data-save-limit]');
    await waitDockPadding(page);
    await assertTabWalkClear(page, false);
    await assertBottomControlsClear(page);

    // 5. Preview page (/resume) with SaveDock.
    await page.evaluate(
      (data) => sessionStorage.setItem('scc:user', JSON.stringify(data)),
      envelope,
    );
    await page.goto(`${process.env.SCC_E2E_ORIGIN}/resume`);
    await waitPath(page, '/resume');
    await page.waitForSelector('article[aria-label="Resume Preview"]');
    await waitDockPadding(page);
    await page.evaluate(() =>
      window.scrollTo(0, document.documentElement.scrollHeight),
    );
    await assertElementUnobscured(
      page,
      'article[aria-label="Resume Preview"]',
      { aboveDock: true, allowTall: true },
    );

    expect(errors).toEqual([]);
  } finally {
    await browser.close();
  }
}, 60_000);
