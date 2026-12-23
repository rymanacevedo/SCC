import { afterEach, expect, test } from 'bun:test';
import { render } from 'remix/component/test';
import type { Dashboard } from '../../shared/admin.ts';
import { ADMIN_PATHS } from '../../shared/routes.ts';
import { emptyFunnel } from '../../test/job-funnel.ts';
import { AdminPage } from './admin.tsx';

const originalFetch = globalThis.fetch;

afterEach(() => {
  globalThis.fetch = originalFetch;
});

function mockDashboard(data: Dashboard) {
  globalThis.fetch = (async (input: string | URL | Request) => {
    const url =
      typeof input === 'string'
        ? input
        : input instanceof URL
          ? input.toString()
          : input.url;
    if (url.endsWith(ADMIN_PATHS.dashboard)) {
      return Response.json(data);
    }
    return new Response(null, { status: 404 });
  }) as typeof fetch;
}

async function renderAdmin(data: Dashboard) {
  mockDashboard(data);
  const view = render(<AdminPage />);
  await view.act(async () => {
    await new Promise((done) => setTimeout(done, 0));
  });
  return view;
}

test('overview shows median completion time and count, and Activity log shows minutes or —', async () => {
  const hour = Date.UTC(2026, 0, 1, 12);
  const view = await renderAdmin({
    totals: [
      {
        activity: 'Export',
        events: 3,
        visitors: 2,
        failures: 0,
        input: 0,
        output: 0,
        missing: 0,
      },
      {
        activity: 'Skills',
        events: 1,
        visitors: 0,
        failures: 0,
        input: 10,
        output: 20,
        missing: 0,
      },
    ],
    completion: { medianMinutes: 12.5, count: 2 },
    jobFunnel: emptyFunnel,
    events: [
      {
        id: 4,
        hour,
        activity: 'Export',
        status: 200,
        input: null,
        output: null,
        format: 'pdf',
        visitor: 'aaaa1111bbbb2222',
        revision: 1,
        changes: 'Info, Summary',
        durationMinutes: 14,
      },
      {
        id: 3,
        hour,
        activity: 'Export',
        status: 200,
        input: null,
        output: null,
        format: 'docx',
        visitor: 'aaaa1111bbbb2222',
        revision: 2,
        changes: 'Updated Summary',
        durationMinutes: null,
      },
      {
        id: 2,
        hour,
        activity: 'Skills',
        status: 200,
        input: 10,
        output: 20,
        format: null,
        visitor: null,
        revision: null,
        changes: null,
        durationMinutes: null,
      },
    ],
    expires: Date.now() + 3600_000,
  });
  try {
    const text = view.container.textContent ?? '';
    expect(text).toContain('Completion time');
    expect(text).toContain('12.5 min');
    expect(text).toContain('Median of 2 timed completions');
    const headers = Array.from(view.$$('th')).map((node) => node.textContent);
    const completionIndex = headers.indexOf('Completion time');
    expect(completionIndex).toBeGreaterThan(-1);
    const rows = Array.from(view.$$('tbody tr'));
    expect(rows[0]!.querySelectorAll('td')[completionIndex]!.textContent).toBe(
      '14 min',
    );
    expect(rows[1]!.querySelectorAll('td')[completionIndex]!.textContent).toBe(
      '—',
    );
    expect(rows[2]!.querySelectorAll('td')[completionIndex]!.textContent).toBe(
      '—',
    );
  } finally {
    view.cleanup();
  }
});

test('overview shows — and No timed completions when there are no eligible completions', async () => {
  const view = await renderAdmin({
    totals: [],
    completion: { medianMinutes: null, count: 0 },
    jobFunnel: emptyFunnel,
    events: [],
    expires: Date.now() + 3600_000,
  });
  try {
    const text = view.container.textContent ?? '';
    expect(text).toContain('No timed completions');
    const cards = Array.from(view.$$('div')).filter((node) =>
      node.textContent?.startsWith('Completion time'),
    );
    expect(cards.some((node) => node.textContent?.includes('—'))).toBe(true);
  } finally {
    view.cleanup();
  }
});

test('the Job search funnel shows totals and breakdowns for the selected UTC days', async () => {
  const reply = (days: number): Dashboard => ({
    totals: [],
    completion: { medianMinutes: null, count: 0 },
    jobFunnel:
      days === 7
        ? {
            visits: 1234,
            searchesWithResults: 56,
            shortlistSaves: { strong: 7, good: 5, stretch: 3 },
            applyClicks: { strong: 4, good: 2, stretch: 1 },
            fairChanceClicks: { 'honest-jobs': 6, 'connecting-colorado': 2 },
          }
        : emptyFunnel,
    events: [],
    expires: Date.now() + 3600_000,
  });
  globalThis.fetch = (async (_input: RequestInfo | URL, init?: RequestInit) => {
    if (typeof init?.body !== 'string')
      throw new Error('Expected a JSON dashboard request');
    const { days } = JSON.parse(init.body) as { days: number };
    return Response.json(reply(days));
  }) as typeof fetch;
  const view = render(<AdminPage />);
  const settle = () => new Promise((done) => setTimeout(done, 0));
  await view.act(settle);
  const funnel = () => {
    const section = [...view.$$('section')].find(
      (node) => node.querySelector('h2')?.textContent === 'Job search funnel',
    );
    return Object.fromEntries(
      [...(section?.querySelectorAll('dt') ?? [])].map((term) => {
        const total = term.nextElementSibling;
        const detail = total?.nextElementSibling;
        const parts =
          detail?.tagName === 'DD'
            ? detail.textContent?.match(/[A-Za-z][A-Za-z ]* [\d,]+/g)
            : undefined;
        return [
          term.textContent,
          parts ? [total?.textContent, parts] : total?.textContent,
        ];
      }),
    );
  };
  try {
    expect(funnel()).toEqual({
      'Visits to /jobs': '1,234',
      'Searches with a match': '56',
      'Shortlist saves': [
        '15',
        ['Strong fit 7', 'Good fit 5', 'Stretch fit 3'],
      ],
      'Apply clicks': ['7', ['Strong fit 4', 'Good fit 2', 'Stretch fit 1']],
      'Fair-chance board clicks': [
        '8',
        ['Honest Jobs 6', 'Connecting Colorado 2'],
      ],
    });
    await view.act(async () => {
      [...view.$$('button')]
        .find((button) => button.textContent === 'Today')!
        .click();
      await settle();
    });
    expect(Object.values(funnel()).map((value) => [value].flat()[0])).toEqual(
      Array(5).fill('0'),
    );
  } finally {
    view.cleanup();
  }
});

function monthlyDashboard(): Dashboard {
  const now = Date.UTC(2026, 0, 14);
  const months = Array.from({ length: 25 }, (_, i) => {
    const start = Date.UTC(2024, i, 1);
    const events = i === 22 ? 0 : i;
    return {
      start,
      end: Date.UTC(2024, i + 1, 1),
      trackedFrom: i < 2 ? null : i === 2 ? start + 86400000 : start,
      gap: i === 18,
      logFrom: i < 23 ? null : i === 23 ? start + 14 * 86400000 : start,
      totals: events
        ? [
            {
              activity: 'Export' as const,
              events,
              visitors: 2,
              input: 0,
              output: 0,
              failures: 0,
              missing: 0,
            },
            {
              activity: 'Skills' as const,
              events: i === 3 ? 1 : 7,
              visitors: 0,
              input: 1020,
              output: 980,
              failures: 3,
              missing: 1,
            },
          ]
        : [],
      completion: {
        medianMinutes: events ? 15.5 : null,
        count: events ? 2 : 0,
      },
    };
  });
  return {
    history: { months, now },
    totals: months[23].totals,
    completion: months[23].completion,
    jobFunnel: emptyFunnel,
    events: [],
    expires: Date.now() + 3600000,
  };
}

test('Monthly keeps the selected trend and range through detail, filters, bookmarks and popstate', async () => {
  const original = location.href;
  const { happyDOM } = window as unknown as {
    happyDOM: { setURL(url: string): void };
  };
  happyDOM.setURL('https://scc.example/admin');
  history.replaceState(
    null,
    '',
    '/admin?view=monthly&range=bad&metric=bad&month=2026-99',
  );
  const view = await renderAdmin(monthlyDashboard());
  const bars = () => [...view.$$('button[aria-label]')] as HTMLButtonElement[];
  const button = (text: string) =>
    [...view.$$('button')].find((b) => b.textContent === text)!;
  const act = (action: () => void) =>
    view.act(async () => {
      action();
      await new Promise((done) => setTimeout(done, 0));
    });
  const click = (text: string) => act(() => button(text).click());
  try {
    expect(bars()).toHaveLength(13);
    expect(bars()[0].getAttribute('aria-label')).toContain('January 2025');
    expect(bars().at(-1)?.getAttribute('aria-label')).toContain(
      'Month to date',
    );
    expect(view.container.textContent).toContain('↓ Down −100%');
    expect(view.container.textContent).toContain('No activity');
    expect(view.container.textContent).toContain('Reporting gap');
    await click('24 months');
    expect(bars()).toHaveLength(25);
    expect(bars()[0].getAttribute('aria-label')).toContain('No coverage');
    expect(bars()[2].getAttribute('aria-label')).toContain('Partial coverage');
    expect(bars()[3].getAttribute('aria-label')).toContain('Sparse activity');
    for (const [metric, value] of Object.entries({
      submissions: 'Submissions 23',
      minutes: '15.5 min',
      requests: 'AI requests 7',
      failures: 'AI failures 3',
      tokens: 'Reported tokens 2,000',
      ratio: 'Tokens per submission 87',
      users: '≈2',
    })) {
      await act(() => {
        const select = view.container.querySelector('select')!;
        select.value = metric;
        select.dispatchEvent(new Event('change', { bubbles: true }));
      });
      expect(bars()[23].getAttribute('aria-label')).toContain(value);
    }
    const bookmark = location.href;
    expect(bookmark).toContain('range=24&metric=users');
    bars()[23].focus();
    expect(document.activeElement).toBe(bars()[23]);
    await act(() => bars()[23].click());
    expect(location.search).toContain('month=2025-12');
    expect(view.container.textContent).toContain('Partial log');
    await click('Failures');
    expect(view.container.textContent).toContain('≈2 distinct users');
    await click('Previous month');
    expect(view.container.textContent).toContain('Activity expired');
    await click('Next month');
    await click('Next month');
    expect(button('Next month').hasAttribute('disabled')).toBe(true);
    expect(view.container.textContent).toContain(
      'Available activity from 2026-01-01',
    );
    await click('All months');
    expect(location.href).toBe(bookmark);
    const cards = [...view.$$('section button')].filter(
      (b) =>
        b.textContent?.includes('Distinct users') &&
        !b.getAttribute('aria-label'),
    );
    expect(cards[0].textContent).toContain('January 2026');
    await act(() => cards[0].click());
    await act(() => {
      history.replaceState(null, '', bookmark);
      window.dispatchEvent(new Event('popstate'));
    });
    expect(bars()).toHaveLength(25);
    expect(bars()[23].getAttribute('aria-label')).toContain('≈2');
  } finally {
    view.cleanup();
    happyDOM.setURL(original);
  }
});

test('a monthly bookmark loads detail directly and a 401 clears it', async () => {
  const original = location.href;
  const { happyDOM } = window as unknown as {
    happyDOM: { setURL(url: string): void };
  };
  happyDOM.setURL(
    'https://scc.example/admin?view=monthly&range=24&metric=minutes&month=2025-12',
  );
  const view = await renderAdmin(monthlyDashboard());
  try {
    expect(view.container.textContent).toContain('December 2025 UTC');
    globalThis.fetch = (async (_input: RequestInfo | URL) =>
      new Response(null, { status: 401 })) as typeof fetch;
    await view.act(async () => {
      [...view.$$('button')].find((b) => b.textContent === 'Refresh')!.click();
      await new Promise((done) => setTimeout(done, 0));
    });
    expect(view.container.textContent).toContain('Session expired');
    expect(view.container.textContent).not.toContain('December 2025 UTC');
  } finally {
    view.cleanup();
    happyDOM.setURL(original);
  }
});

test('manual Monthly refresh reflects new committed totals', async () => {
  const data = monthlyDashboard();
  const original = location.href;
  const { happyDOM } = window as unknown as {
    happyDOM: { setURL(url: string): void };
  };
  happyDOM.setURL('https://scc.example/admin');
  const view = await renderAdmin({ ...data, history: undefined });
  try {
    mockDashboard(data);
    await view.act(async () => {
      [...view.$$('button')].find((b) => b.textContent === 'Monthly')!.click();
      await new Promise((done) => setTimeout(done, 0));
    });
    expect(view.$$('button[aria-label]')).toHaveLength(13);
    data.history!.months.at(-1)!.totals[0].events = 42;
    mockDashboard(data);
    await view.act(async () => {
      [...view.$$('button')].find((b) => b.textContent === 'Refresh')!.click();
      await new Promise((done) => setTimeout(done, 0));
    });
    expect(view.$('button[aria-label*="Submissions 42"]')).not.toBeNull();
  } finally {
    view.cleanup();
    happyDOM.setURL(original);
  }
});
