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
  globalThis.fetch = (async (_input: RequestInfo | URL, init?: RequestInit) =>
    Response.json(
      reply((JSON.parse(String(init?.body)) as { days: number }).days),
    )) as typeof fetch;
  const view = render(<AdminPage />);
  const settle = () => new Promise((done) => setTimeout(done, 0));
  await view.act(settle);
  const funnel = () => {
    const section = [...view.$$('section')].find(
      (node) => node.querySelector('h2')?.textContent === 'Job search funnel',
    );
    return Object.fromEntries(
      [...(section?.querySelectorAll('dt') ?? [])].map((term) => {
        const [total, detail] = [
          ...term.parentElement!.querySelectorAll('dd'),
        ].map(({ textContent }) => textContent ?? '');
        return [
          term.textContent,
          detail ? [total, detail.split(' · ')] : total,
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
