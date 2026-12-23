import { Database } from 'bun:sqlite';
import { expect, test } from 'bun:test';
import { ADMIN_PATHS, EXPORT_PATH, JOB_FUNNEL_PATH } from '../shared/routes.ts';
import { CHALLENGE_HEADER, EMAIL_CODE_ACTION } from '../shared/visitor.ts';
import { createMemoryAdminStore } from '../test/admin-store.ts';
import {
  contractRequest,
  createMemoryEmailSuppression,
  unlimitedBudget,
} from '../test/contract-request.ts';
import { emptyFunnel } from '../test/job-funnel.ts';
import { jobSearchFlags } from '../test/job-search.ts';
import { createMockJsonModel } from '../test/mock-model.ts';
import { sha256Hex } from './lib/hash.ts';
import { createApiRouter } from './router.ts';

function setup(envOverrides: Record<string, unknown> = {}) {
  let now = Date.UTC(2026, 0, 1, 12);
  const { store, db, alarmAt } = createMemoryAdminStore(() => now);
  const tasks: Promise<unknown>[] = [];
  const router = createApiRouter(
    {
      ADMIN: { getByName: () => store },
      ALLOWED_COUNTRIES: 'US',
      FLAGS: jobSearchFlags,
      REQUEST_BUDGET: unlimitedBudget,
      OPENAI_API_KEY: 'stub',
      ...envOverrides,
    },
    {
      waitUntil: (task) => tasks.push(task),
      resolveModel: () =>
        createMockJsonModel({
          expertRecommended: ['Teamwork'],
          other: ['Focus'],
        }),
    },
  );
  return {
    store,
    db,
    tasks,
    alarmAt,
    advance: (ms: number) => {
      now += ms;
    },
    post: (
      path: string,
      body: unknown,
      cookie = '',
      headers: Record<string, string> = {},
    ) =>
      router.fetch(
        contractRequest(path, body, { headers: { cookie, ...headers } }),
      ),
  };
}

const query = { days: 7, filter: 'All' } as const;
const token = 'x'.repeat(43);

test('admin links expire, redeem once and grant a separate revocable session', async () => {
  const { store, post, advance, db } = setup();
  try {
    const { dashboard, redeem, logout } = ADMIN_PATHS;
    expect(
      (await post(dashboard, query, '__Host-scc-session=' + token)).status,
    ).toBe(401);
    await store.issue(await sha256Hex(token));
    advance(15 * 60000);
    expect((await post(redeem, { token })).status).toBe(401);
    const valid = 'v'.repeat(43);
    await store.issue(await sha256Hex(valid));
    const response = await post(redeem, { token: valid });
    expect(response.status).toBe(200);
    expect((await post(redeem, { token: valid })).status).toBe(401);
    const cookie = response.headers.get('set-cookie') ?? '';
    expect(cookie).toContain('Secure; HttpOnly; SameSite=Strict');
    const header = cookie.split(';')[0];
    const data = await post(dashboard, query, header);
    expect(data.status).toBe(200);
    expect(data.headers.get('cache-control')).toBe('no-store');
    await post(logout, {}, header);
    expect((await post(dashboard, query, header)).status).toBe(401);
    await store.issue('next');
    store.redeem('next', 'session');
    advance(3600000);
    expect(store.read('session', query)).toBeNull();
  } finally {
    db.close();
  }
});

test('admin activity contains only section and usage metadata and pages without overlap', async () => {
  const { store, post, advance, db, tasks } = setup();
  try {
    await store.issue('link');
    store.redeem('link', 'session');
    const response = await post('/api/skills', {
      prompt: 'Confidential details',
    });
    expect(response.status).toBe(200);
    await Promise.all(tasks);
    expect(store.read('session', query)?.events).toEqual([
      {
        id: 1,
        hour: Date.UTC(2026, 0, 1, 12),
        activity: 'Skills',
        status: 200,
        input: 10,
        output: 20,
        format: null,
        changes: null,
        visitor: null,
        revision: null,
        durationMinutes: null,
      },
    ]);
    for (let i = 0; i < 25; i++)
      await store.record({
        activity: 'Summary',
        status: 502,
        input: null,
        output: null,
      });
    const page = store.read('session', query);
    expect(page?.events).toHaveLength(25);
    expect(page?.totals).toContainEqual({
      activity: 'Summary',
      events: 25,
      visitors: 0,
      failures: 25,
      input: 0,
      output: 0,
      missing: 25,
    });
    expect(
      store
        .read('session', { ...query, before: page?.next })
        ?.events.map((row) => row.id),
    ).toEqual([1]);
    expect(
      store.read('session', {
        ...query,
        filter: 'Failures',
        before: page?.next,
      })?.events,
    ).toEqual([]);
    advance(31 * 86400000);
    await store.alarm();
    expect(db.query('SELECT * FROM events').all()).toEqual([]);
  } finally {
    db.close();
  }
});

test('exports count distinct versions per user across both formats and concurrent retries', async () => {
  const { store, post, db, advance } = setup();
  try {
    await store.issue('link');
    store.redeem('link', 'session');
    db.run(
      "INSERT INTO events (hour,activity,status) VALUES (?, 'Submission',201)",
      [Date.UTC(2026, 0, 1, 12)],
    );
    const report = {
      visitor: 'a'.repeat(64),
      format: 'pdf',
      sections: { info: '1'.repeat(64), summary: '2'.repeat(64) },
    };
    const reordered = {
      summary: report.sections.summary,
      info: report.sections.info,
    };
    const read = () => store.read('session', query);
    expect(read()?.events).toEqual([]);
    expect(read()?.totals).toEqual([]);
    for (const invalid of [
      { ...report, format: 'txt' },
      { ...report, email: 'private@example.com' },
      { ...report, sections: {} },
      { ...report, sections: { summary: 'private' } },
      { ...report, durationMinutes: 0 },
      { ...report, durationMinutes: 481 },
      { ...report, durationMinutes: 1.5 },
      { ...report, durationMinutes: '10' },
      { ...report, durationMinutes: null },
    ]) {
      expect((await post(EXPORT_PATH, invalid)).status).toBe(400);
    }
    const results = await Promise.all(
      [report, report, { ...report, format: 'docx', sections: reordered }].map(
        (body) => post(EXPORT_PATH, body),
      ),
    );
    expect(results.map((result) => result.status)).toEqual([200, 200, 200]);
    expect(read()?.events).toHaveLength(1);
    const visitor = read()?.events[0].visitor;
    if (!visitor) throw new Error('Missing export history');
    advance(60000);
    await post(EXPORT_PATH, {
      ...report,
      format: 'docx',
      sections: { info: '1'.repeat(64), summary: '3'.repeat(64) },
    });
    await post(EXPORT_PATH, report);
    await post(EXPORT_PATH, { ...report, visitor: 'b'.repeat(64) });
    expect(read()?.totals).toMatchObject([
      { activity: 'Export', events: 3, visitors: 2 },
    ]);
    const history = store.read('session', {
      ...query,
      visitor,
      filter: 'Submissions',
    });
    expect(history?.events).toMatchObject([
      { visitor, revision: 2, changes: 'Updated Summary', format: 'docx' },
      { visitor, revision: 1, changes: 'Info, Summary' },
    ]);
    expect(JSON.stringify(history)).not.toContain(report.visitor);
    expect(JSON.stringify(history)).not.toContain(report.sections.info);
    advance(31 * 86400000);
    await store.alarm();
    expect(db.query('SELECT * FROM export_receipts').all()).toEqual([]);
  } finally {
    db.close();
  }
});

test('admin link requests fail with 403 when ADMIN_ORIGIN is unset or mismatched', async () => {
  const unset = setup();
  const mismatched = setup({
    ADMIN_ORIGIN: 'https://scc.ryan-avocado-6a07yrtc.workers.dev',
  });
  try {
    for (const instance of [unset, mismatched]) {
      const response = await instance.post(ADMIN_PATHS.link, {
        email: 'user@example.org',
      });
      expect(response.status).toBe(403);
      expect(await response.json()).toEqual({
        error: 'Use the configured admin origin',
      });
    }
  } finally {
    unset.db.close();
    mismatched.db.close();
  }
});

test('ADMIN_EMAIL_DIGESTS grants magic-link access only to listed canonical emails', async () => {
  const alphaDigest = await sha256Hex('alpha@example.org');
  const betaDigest = await sha256Hex('beta@example.org');
  const originalFetch = globalThis.fetch;
  const sent: { to: string[]; text: string }[] = [];
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url =
      typeof input === 'string'
        ? input
        : input instanceof URL
          ? input.href
          : input.url;
    if (url.includes('/turnstile/v0/siteverify')) {
      return Response.json({
        success: true,
        hostname: 'scc.example',
        action: EMAIL_CODE_ACTION,
      });
    }
    const body = JSON.parse(
      typeof init?.body === 'string' ? init.body : '{}',
    ) as {
      to: string[];
      text: string;
    };
    sent.push({ to: body.to, text: body.text });
    return Response.json({ id: `email-${sent.length}` });
  }) as typeof fetch;

  const baseEnv = {
    ADMIN_ORIGIN: 'https://scc.example',
    EMAIL_HASH_PEPPER: 'test-pepper-test-pepper-test-pepper-0001',
    RESEND_API_KEY: 're_test',
    TURNSTILE_SITE_KEY: 'public',
    TURNSTILE_SECRET_KEY: 'private',
    EMAIL_SUPPRESSION: createMemoryEmailSuppression(),
  };
  const proof = { [CHALLENGE_HEADER]: 'proof' };
  const configured = setup({
    ...baseEnv,
    ADMIN_EMAIL_DIGESTS: `${alphaDigest},${betaDigest}`,
  });
  const withoutDigests = setup(baseEnv);
  const malformed = setup({
    ...baseEnv,
    ADMIN_EMAIL_DIGESTS: 'invalid',
  });

  try {
    // Mixed-case email matching canonical digest receives a redeemable magic link.
    const allowed = await configured.post(
      ADMIN_PATHS.link,
      { email: ' Beta@example.org ' },
      '',
      proof,
    );
    expect(allowed.status).toBe(200);
    expect(await allowed.json()).toEqual({ ok: true });
    expect(sent).toHaveLength(1);
    expect(sent[0].to).toEqual(['beta@example.org']);
    const linkToken = sent[0].text.match(/#([A-Za-z0-9_-]{43})/)?.[1];
    expect(linkToken).toBeDefined();
    const redeemed = await configured.post(ADMIN_PATHS.redeem, {
      token: linkToken,
    });
    expect(redeemed.status).toBe(200);
    const cookie = redeemed.headers.get('set-cookie')?.split(';')[0];
    expect(
      (await configured.post(ADMIN_PATHS.dashboard, query, cookie)).status,
    ).toBe(200);

    // Unlisted email returns 200 without sending mail or issuing a link.
    const unlisted = await configured.post(
      ADMIN_PATHS.link,
      { email: 'other@example.org' },
      '',
      proof,
    );
    expect(unlisted.status).toBe(200);
    expect(await unlisted.json()).toEqual({ ok: true });
    expect(sent).toHaveLength(1);

    // Without ADMIN_EMAIL_DIGESTS (e.g. previews), extra emails are ignored silently.
    const previewResponse = await withoutDigests.post(
      ADMIN_PATHS.link,
      { email: 'alpha@example.org' },
      '',
      proof,
    );
    expect(previewResponse.status).toBe(200);
    expect(await previewResponse.json()).toEqual({ ok: true });
    expect(sent).toHaveLength(1);
    expect(withoutDigests.db.query('SELECT * FROM access').all()).toEqual([]);

    // Malformed ADMIN_EMAIL_DIGESTS fails without sending mail.
    const badConfig = await malformed.post(
      ADMIN_PATHS.link,
      { email: 'alpha@example.org' },
      '',
      proof,
    );
    expect(badConfig.status).toBe(500);
    expect(sent).toHaveLength(1);
  } finally {
    globalThis.fetch = originalFetch;
    configured.db.close();
    withoutDigests.db.close();
    malformed.db.close();
  }
});

test('completion time records once per visitor, ignores revisions/duplicates/format switches, and aggregates median by UTC window', async () => {
  const { store, post, db, advance } = setup();
  try {
    await store.issue('link');
    store.redeem('link', 'session');
    const sections = { info: '1'.repeat(64), summary: '2'.repeat(64) };
    const revised = { info: '1'.repeat(64), summary: '3'.repeat(64) };
    const first = { visitor: 'a'.repeat(64), format: 'pdf', sections };
    const second = { visitor: 'b'.repeat(64), format: 'pdf', sections };
    const third = { visitor: 'c'.repeat(64), format: 'docx', sections };
    const fourth = { visitor: 'd'.repeat(64), format: 'pdf', sections };

    // Empty window has no timed completions.
    expect(
      store.read('session', { days: 7, filter: 'All' })?.completion,
    ).toEqual({ medianMinutes: null, count: 0 });

    // First export for visitor a records 10 minutes; duplicate, format switch, and revision cannot replace or add completion.
    expect(
      (await post(EXPORT_PATH, { ...first, durationMinutes: 10 })).status,
    ).toBe(200);
    expect(
      (await post(EXPORT_PATH, { ...first, durationMinutes: 25 })).status,
    ).toBe(200);
    expect(
      (
        await post(EXPORT_PATH, {
          ...first,
          format: 'docx',
          durationMinutes: 30,
        })
      ).status,
    ).toBe(200);
    expect(
      (
        await post(EXPORT_PATH, {
          ...first,
          sections: revised,
          durationMinutes: 40,
        })
      ).status,
    ).toBe(200);

    // Visitor b has an untimed first export; its revision must still have null duration.
    expect((await post(EXPORT_PATH, second)).status).toBe(200);
    expect(
      (
        await post(EXPORT_PATH, {
          ...second,
          sections: revised,
          durationMinutes: 5,
        })
      ).status,
    ).toBe(200);

    // Visitor c exports 20 min today; visitor d exported 100 min 10 days ago.
    expect(
      (await post(EXPORT_PATH, { ...third, durationMinutes: 20 })).status,
    ).toBe(200);
    const tenDaysAgo = Date.UTC(2026, 0, 1, 12) - 10 * 86400000;
    db.run(
      "INSERT INTO events(hour,activity,status,sections) VALUES (?, 'Export', 200, 'Info, Summary')",
      [tenDaysAgo],
    );
    const oldId = (
      db.query('SELECT last_insert_rowid() AS id').get() as { id: number }
    ).id;
    db.run(
      'INSERT INTO export_receipts(visitor,fingerprints,format,revision,event_id,duration_minutes) VALUES (?,?,?,?,?,?)',
      ['dddd0000eeee1111', JSON.stringify(sections), 'pdf', 1, oldId, 100],
    );

    // Direct call with invalid duration leaves valid submission intact with null duration.
    await store.recordExport({
      ...fourth,
      format: 'pdf' as const,
      visitor: 'e'.repeat(64).slice(0, 16),
      durationMinutes: 999,
    });

    const sevenDays = store.read('session', { days: 7, filter: 'All' });
    expect(sevenDays?.completion).toEqual({ medianMinutes: 15, count: 2 });

    // Verify per-row durations: only visitor a v1 (10) and visitor c v1 (20) are timed.
    expect(
      sevenDays?.events.map((row) => ({
        revision: row.revision,
        durationMinutes: row.durationMinutes,
      })),
    ).toEqual([
      { revision: 1, durationMinutes: null },
      { revision: 1, durationMinutes: 20 },
      { revision: 2, durationMinutes: null },
      { revision: 1, durationMinutes: null },
      { revision: 2, durationMinutes: null },
      { revision: 1, durationMinutes: 10 },
    ]);

    // Activity filters, visitor filter, and pagination do not affect the overview card.
    expect(
      store.read('session', { days: 7, filter: 'Failures' })?.completion,
    ).toEqual({ medianMinutes: 15, count: 2 });
    expect(
      store.read('session', {
        days: 7,
        filter: 'Submissions',
        visitor:
          sevenDays?.events.find((row) => row.durationMinutes === 10)
            ?.visitor ?? undefined,
      })?.completion,
    ).toEqual({ medianMinutes: 15, count: 2 });
    for (let i = 0; i < 25; i++)
      await store.record({
        activity: 'Skills',
        status: 200,
        input: 1,
        output: 1,
      });
    const paged = store.read('session', { days: 7, filter: 'All' });
    expect(paged?.next).toBeDefined();
    expect(paged?.completion).toEqual({ medianMinutes: 15, count: 2 });
    expect(
      store.read('session', { days: 7, filter: 'All', before: paged?.next })
        ?.completion,
    ).toEqual({ medianMinutes: 15, count: 2 });

    // 30-day window includes the 10-day-old completion: [10, 20, 100] -> median 20.
    expect(
      store.read('session', { days: 30, filter: 'All' })?.completion,
    ).toEqual({ medianMinutes: 20, count: 3 });

    // 1-day window only sees today's completions: [10, 20] -> median 15.
    expect(
      store.read('session', { days: 1, filter: 'All' })?.completion,
    ).toEqual({ medianMinutes: 15, count: 2 });

    // Retention removes events and receipts after 30 days.
    advance(31 * 86400000);
    await store.alarm();
    await store.issue('link-after');
    store.redeem('link-after', 'session-after');
    expect(db.query('SELECT * FROM export_receipts').all()).toEqual([]);
    expect(
      store.read('session-after', { days: 30, filter: 'All' })?.completion,
    ).toEqual({ medianMinutes: null, count: 0 });
  } finally {
    db.close();
  }
});

const DAY = 86400000;

test('the job-search funnel counts hourly aggregates across 1, 7 and 30 UTC days, then expires them', async () => {
  const { store, post, db, advance } = setup();
  const read = async (days: 1 | 7 | 30) => {
    const id = crypto.randomUUID();
    await store.issue(id);
    store.redeem(id, `session-${id}`);
    return store.read(`session-${id}`, { days, filter: 'All' })?.jobFunnel;
  };
  try {
    expect(await read(30)).toEqual(emptyFunnel);
    const send = async (...events: object[]) => {
      for (const event of events)
        expect((await post(JOB_FUNNEL_PATH, event)).status).toBe(200);
    };
    await send(
      { event: 'visit' },
      { event: 'visit' },
      { event: 'shortlist_save', fitLevel: 'strong' },
    );
    advance(10 * DAY);
    await send(
      { event: 'visit' },
      { event: 'shortlist_save', fitLevel: 'good' },
      { event: 'apply_click', fitLevel: 'stretch' },
    );
    advance(3 * DAY);
    await send(
      { event: 'visit' },
      { event: 'visit' },
      { event: 'fair_chance_click', board: 'honest-jobs' },
      { event: 'fair_chance_click', board: 'connecting-colorado' },
      { event: 'fair_chance_click', board: 'connecting-colorado' },
    );
    const today = {
      ...emptyFunnel,
      visits: 2,
      fairChanceClicks: { 'honest-jobs': 1, 'connecting-colorado': 2 },
    };
    const week = {
      ...today,
      visits: 3,
      shortlistSaves: { strong: 0, good: 1, stretch: 0 },
      applyClicks: { strong: 0, good: 0, stretch: 1 },
    };
    expect(await read(1)).toEqual(today);
    expect(await read(7)).toEqual(week);
    expect(await read(30)).toEqual({
      ...week,
      visits: 5,
      shortlistSaves: { strong: 1, good: 1, stretch: 0 },
    });
    expect(
      db
        .query("SELECT * FROM job_funnel WHERE metric='visit' ORDER BY hour")
        .all(),
    ).toEqual([
      { hour: Date.UTC(2026, 0, 1, 12), metric: 'visit', count: 2 },
      { hour: Date.UTC(2026, 0, 11, 12), metric: 'visit', count: 1 },
      { hour: Date.UTC(2026, 0, 14, 12), metric: 'visit', count: 2 },
    ]);

    advance(18 * DAY);
    await store.alarm();
    expect(await read(30)).toEqual(week);
    advance(31 * DAY);
    await store.alarm();
    expect(db.query('SELECT * FROM job_funnel').all()).toEqual([]);
  } finally {
    db.close();
  }
});

test('cleanup keeps running while only job-search funnel counts remain', async () => {
  const { store, post, db, advance, alarmAt } = setup();
  try {
    await post(JOB_FUNNEL_PATH, { event: 'visit' });
    const scheduled = alarmAt();
    expect(scheduled).toBe(Date.UTC(2026, 0, 2, 12));
    advance(DAY);
    await store.alarm();
    expect(alarmAt()).toBe(Date.UTC(2026, 0, 3, 12));
  } finally {
    db.close();
  }
});

test('the job-search funnel refuses anything beyond its four event shapes and stores none of it', async () => {
  const { post, db } = setup();
  try {
    for (const invalid of [
      {},
      { event: 'search' },
      { event: 'shortlist_save' },
      { event: 'shortlist_save', fitLevel: 'perfect' },
      { event: 'apply_click', fitLevel: 'strong', url: 'https://jobs.example' },
      { event: 'apply_click', fitLevel: 'strong', openingId: 'usajobs:1' },
      { event: 'shortlist_save', fitLevel: 'good', employer: 'Acme' },
      { event: 'visit', visitor: 'a'.repeat(64) },
      { event: 'visit', email: 'private@example.com' },
      { event: 'visit', fitLevel: 'strong' },
      { event: 'fair_chance_click', board: 'indeed' },
      { event: 'fair_chance_click', board: 'https://www.honestjobs.com' },
      { event: 'fair_chance_click', board: 'honest-jobs', fitLevel: 'good' },
      [{ event: 'visit' }],
    ])
      expect((await post(JOB_FUNNEL_PATH, invalid)).status).toBe(400);
    expect(
      (await post(JOB_FUNNEL_PATH, { event: 'visit', pad: 'x'.repeat(4096) }))
        .status,
    ).toBe(413);
    expect(
      (
        await post(JOB_FUNNEL_PATH, { event: 'visit' }, '', {
          'Sec-Fetch-Site': 'cross-site',
        })
      ).status,
    ).toBe(403);
    expect(db.query('SELECT * FROM job_funnel').all()).toEqual([]);
  } finally {
    db.close();
  }
});

test('the job-search funnel is closed outside the allowed countries and over its request budget', async () => {
  const abroad = setup({ ALLOWED_COUNTRIES: 'CA' });
  const reserved: unknown[] = [];
  const spent = setup({
    REQUEST_BUDGET: {
      getByName: () => ({
        reserve: async (policy: unknown) => {
          reserved.push(policy);
          return { allowed: false, scope: 'global', retryAfter: 60 };
        },
      }),
    },
  });
  try {
    const visit = { event: 'visit' };
    expect((await abroad.post(JOB_FUNNEL_PATH, visit)).status).toBe(403);
    expect((await spent.post(JOB_FUNNEL_PATH, visit)).status).toBe(429);
    expect(reserved).toMatchObject([
      { pool: 'job-funnel', requireVerification: false },
    ]);
    for (const { db } of [abroad, spent])
      expect(db.query('SELECT * FROM job_funnel').all()).toEqual([]);
  } finally {
    abroad.db.close();
    spent.db.close();
  }
});

test('the job-search funnel answers 404 while jobSearchDemo is off, counting nothing and spending no budget', async () => {
  let reserved = 0;
  const { post, db } = setup({
    FLAGS: { getBooleanValue: async () => false },
    REQUEST_BUDGET: {
      getByName: () => ({
        reserve: async () => {
          reserved += 1;
          return { allowed: true };
        },
      }),
    },
  });
  try {
    for (const body of [{ event: 'visit' }, { event: 'search' }])
      expect((await post(JOB_FUNNEL_PATH, body)).status).toBe(404);
    expect(reserved).toBe(0);
    expect(db.query('SELECT * FROM job_funnel').all()).toEqual([]);
  } finally {
    db.close();
  }
});

test('AdminStore migrates legacy SQLite export_receipts tables without duration_minutes', async () => {
  const db = new Database(':memory:');
  db.exec('PRAGMA foreign_keys = ON');
  const now = Date.UTC(2026, 0, 1, 12);
  db.exec(`
    CREATE TABLE access (
      digest TEXT PRIMARY KEY, kind TEXT NOT NULL, expires INTEGER NOT NULL
    );
    CREATE TABLE events (
      id INTEGER PRIMARY KEY AUTOINCREMENT, hour INTEGER NOT NULL, activity TEXT NOT NULL,
      status INTEGER NOT NULL, input INTEGER, output INTEGER, sections TEXT
    );
    CREATE TABLE export_receipts (
      visitor TEXT NOT NULL, fingerprints TEXT NOT NULL, format TEXT NOT NULL,
      revision INTEGER NOT NULL,
      event_id INTEGER NOT NULL UNIQUE REFERENCES events(id) ON DELETE CASCADE,
      PRIMARY KEY(visitor, fingerprints)
    );
  `);
  db.run(
    "INSERT INTO events(hour,activity,status,sections) VALUES (?, 'Export', 200, 'Info')",
    [now],
  );
  db.run(
    'INSERT INTO export_receipts(visitor,fingerprints,format,revision,event_id) VALUES (?,?,?,?,?)',
    ['abcd1234efgh5678', '{"info":"' + '1'.repeat(64) + '"}', 'pdf', 1, 1],
  );
  try {
    const { store } = createMemoryAdminStore(() => now, db);
    await store.issue('link');
    store.redeem('link', 'session');
    const dashboard = store.read('session', { days: 7, filter: 'All' });
    expect(dashboard?.completion).toEqual({ medianMinutes: null, count: 0 });
    expect(dashboard?.events[0]?.durationMinutes).toBeNull();
    for (let i = 0; i < 2; i++) {
      const restarted = createMemoryAdminStore(() => now, db).store;
      const month = restarted.read('session', monthQuery('2026-01'));
      expect(month?.totals[0]).toMatchObject({ events: 1, visitors: 1 });
      expect(month?.history?.months.at(-1)?.trackedFrom).toBe(now);
    }
  } finally {
    db.close();
  }
});

const monthQuery = (month?: string) => ({ ...query, monthly: { month } });
const usage = {
  activity: 'Skills',
  input: 12,
  output: 18,
  status: 200,
} as const;
const exported = (id: number, durationMinutes?: number) => ({
  visitor: id.toString(16).padStart(16, '0'),
  format: 'pdf' as const,
  sections: { info: '1'.repeat(64) },
  durationMinutes,
});

test('monthly reads require an active session, validate months and omit the overview log', async () => {
  const { post, advance, store, db } = setup();
  try {
    const { dashboard } = ADMIN_PATHS;
    expect((await post(dashboard, monthQuery())).status).toBe(401);
    await store.issue('link');
    store.redeem('link', await sha256Hex(token));
    const cookie = '__Host-scc-admin=' + token;
    expect((await post(dashboard, monthQuery('2026-13'), cookie)).status).toBe(
      400,
    );
    await store.recordExport(exported(1));
    const res = await post(dashboard, monthQuery(), cookie);
    expect(res.status).toBe(200);
    const text = await res.text();
    expect(text).not.toContain(exported(1).visitor);
    expect(text).not.toContain('registers');
    expect(JSON.parse(text).history.months).toHaveLength(25);
    advance(3600000);
    expect((await post(dashboard, monthQuery(), cookie)).status).toBe(401);
  } finally {
    db.close();
  }
});

test('leap day, repeated exporters, partial logs and exact completion medians survive rollover', async () => {
  let now = Date.UTC(2024, 1, 1);
  const clock = () => now;
  const { store, db } = createMemoryAdminStore(clock);
  try {
    await Promise.all([
      store.recordExport(exported(1, 1)),
      store.recordExport(exported(1, 10)),
    ]);
    now = Date.UTC(2024, 1, 29, 23);
    await store.recordExport({
      ...exported(1, 9),
      sections: { info: '2'.repeat(64) },
    });
    await store.recordExport(exported(2, 480));
    await store.recordExport(exported(3));
    await store.record(usage);
    await store.record({ ...usage, status: 502, output: null });
    await store.issue('link');
    store.redeem('link', 'session');
    const feb = monthQuery('2024-02');
    const live = store.read('session', feb)!;
    expect(live.completion).toEqual({ medianMinutes: 240.5, count: 2 });
    expect(live.history?.months.at(-1)?.logFrom).toBe(Date.UTC(2024, 1, 1));
    expect(live.totals[0]).toMatchObject({ events: 4, visitors: 3 });
    expect(live.totals[1]).toMatchObject({
      events: 2,
      failures: 1,
      missing: 1,
      input: 24,
      output: 18,
    });
    now = Date.UTC(2024, 2, 3);
    const restarted = createMemoryAdminStore(clock, db).store;
    await restarted.alarm();
    await restarted.alarm();
    expect(db.query('SELECT * FROM monthly_sketch').all()).toEqual([]);
    const closed = JSON.stringify(
      db.query('SELECT * FROM monthly_closed').all(),
    );
    expect(closed).not.toContain(exported(1).visitor);
    expect(closed).not.toContain(exported(1).sections.info);
    await restarted.recordExport(exported(2, 480));
    await restarted.record(usage);
    await restarted.issue('next');
    restarted.redeem('next', 'session2');
    const detail = restarted.read('session2', { ...feb, filter: 'Failures' })!;
    expect(detail.events).toHaveLength(1);
    expect(detail.history?.months.at(-2)?.logFrom).toBe(Date.UTC(2024, 1, 2));
    expect(detail.totals).toEqual(live.totals);
    expect(detail.completion).toEqual(live.completion);
    expect(restarted.read('session2', feb)?.events).toHaveLength(5);
    expect(
      restarted.read('session2', monthQuery('2024-03'))?.totals,
    ).toHaveLength(1);
  } finally {
    db.close();
  }
});

test('December day one expires independently, January closes December and history ages out', async () => {
  let now = Date.UTC(2024, 11, 1);
  const { store, db } = createMemoryAdminStore(() => now);
  const read = async () => {
    await store.issue('link');
    store.redeem('link', String(now));
    return store.read(String(now), monthQuery('2024-12'))!;
  };
  try {
    await store.recordExport(exported(1, 4));
    now = Date.UTC(2024, 11, 31, 1);
    await store.alarm();
    expect((await read()).events).toEqual([]);
    expect(db.query('SELECT * FROM export_receipts').all()).toEqual([]);
    await store.recordExport(exported(1, 20));
    await store.recordExport(exported(2, 11));
    now = Date.UTC(2025, 0, 1);
    const jan = await read();
    expect(jan.completion).toEqual({ count: 3, medianMinutes: 11 });
    expect(jan.totals[0]).toMatchObject({ events: 3, visitors: 2 });
    now = Date.UTC(2026, 11, 31);
    await store.alarm();
    const last = await read();
    expect(last.history?.months[0].logFrom).toBeNull();
    expect(last.totals).toEqual(jan.totals);
    now = Date.UTC(2027, 0, 1);
    await store.alarm();
    expect((await read()).totals).toEqual([]);
    expect(
      db
        .query('SELECT * FROM monthly_closed WHERE start=?')
        .all(Date.UTC(2024, 11, 1)),
    ).toEqual([]);
  } finally {
    db.close();
  }
});

test('monthly failure rolls back raw activity and flags a gap without blocking retries', async () => {
  const { db, store } = setup();
  try {
    db.exec(
      "CREATE TRIGGER fail BEFORE UPDATE ON monthly_open WHEN json_extract(NEW.aggregate,'$.gap')=0 BEGIN SELECT RAISE(ABORT,'failure'); END",
    );
    await expect(store.recordExport(exported(1))).rejects.toThrow();
    expect(db.query('SELECT * FROM events').all()).toEqual([]);
    expect(db.query('SELECT * FROM export_receipts').all()).toEqual([]);
    db.exec('DROP TRIGGER fail');
    await store.recordExport(exported(1));
    await store.issue('link');
    store.redeem('link', 'session');
    const month = store.read('session', monthQuery())?.history?.months.at(-1);
    expect(month?.gap).toBe(true);
    expect(month?.totals[0].events).toBe(1);
  } finally {
    db.close();
  }
});

test('small monthly populations stay close to the unique exporter count', async () => {
  const { db, store } = setup();
  try {
    await store.issue('link');
    store.redeem('link', 'session');
    for (let i = 1; i <= 250; i++) {
      await store.recordExport(exported(i));
      if ([1, 10, 50, 100, 250].includes(i)) {
        const estimate = store.read('session', monthQuery('2026-01'))!.totals[0]
          .visitors;
        expect(Math.abs(estimate - i)).toBeLessThanOrEqual(Math.ceil(i * 0.04));
      }
    }
  } finally {
    db.close();
  }
});

test('monthly pages and visitor history stay within the month and do not affect totals', async () => {
  let now = Date.UTC(2026, 4, 30);
  const { store, db } = createMemoryAdminStore(() => now);
  try {
    await store.recordExport(exported(1, 15));
    await Promise.all(Array.from({ length: 25 }, () => store.record(usage)));
    now = Date.UTC(2026, 5, 1);
    await store.recordExport({
      ...exported(1),
      sections: { info: '2'.repeat(64) },
    });
    await store.issue('link');
    store.redeem('link', 'session');
    const may = monthQuery('2026-05');
    const first = store.read('session', may)!;
    expect(first.events).toHaveLength(25);
    const next = store.read('session', { ...may, before: first.next })!;
    const visitor = store.read('session', {
      ...may,
      visitor: exported(1).visitor,
    })!;
    expect(visitor.events).toEqual(next.events);
    expect(visitor.events.map((row) => row.revision)).toEqual([1]);
    expect(visitor.totals).toEqual(first.totals);
    expect(next.totals).toEqual(first.totals);
    expect(first.totals[1]).toMatchObject({
      events: 25,
      input: 300,
      output: 450,
    });
  } finally {
    db.close();
  }
});

test('generation still succeeds when monthly analytics storage fails', async () => {
  const { post, db, tasks } = setup();
  try {
    db.exec(
      "CREATE TRIGGER unavailable BEFORE INSERT ON events BEGIN SELECT RAISE(ABORT,'failure'); END",
    );
    expect((await post('/api/skills', { prompt: 'Skills' })).status).toBe(200);
    await Promise.all(tasks);
    expect(db.query('SELECT * FROM events').all()).toEqual([]);
  } finally {
    db.close();
  }
});
