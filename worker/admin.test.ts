import { Database } from 'bun:sqlite';
import { expect, test } from 'bun:test';
import { ADMIN_PATHS, EXPORT_PATH } from '../shared/routes.ts';
import { CHALLENGE_HEADER, EMAIL_CODE_ACTION } from '../shared/visitor.ts';
import {
  contractRequest,
  createMemoryEmailSuppression,
  unlimitedBudget,
} from '../test/contract-request.ts';
import { createMockJsonModel } from '../test/mock-model.ts';
import { AdminStore } from './lib/admin-store.ts';
import { sha256Hex } from './lib/hash.ts';
import { createApiRouter } from './router.ts';

function setup(
  getBooleanValue = async (key: string) => key === 'adminDashboard',
  envOverrides: Record<string, unknown> = {},
) {
  const db = new Database(':memory:');
  db.exec('PRAGMA foreign_keys = ON');
  let now = Date.UTC(2026, 0, 1, 12);
  let alarm: number | null = null;
  const store = new AdminStore(
    {
      sql: {
        exec(sql: string, ...params: (string | number | null)[]) {
          if (sql.includes('CREATE TABLE') || sql.includes('ALTER TABLE'))
            return db.exec(sql);
          const statement = db.query(sql);
          const trimmed = sql.trim();
          if (
            trimmed.startsWith('SELECT') ||
            trimmed.startsWith('PRAGMA') ||
            sql.includes('RETURNING id')
          )
            return { toArray: () => statement.all(...params) };
          return { rowsWritten: statement.run(...params).changes };
        },
      } as unknown as SqlStorage,
      transactionSync: (fn) => db.transaction(fn)(),
      getAlarm: async () => alarm,
      setAlarm: async (at) => {
        alarm = Number(at);
      },
    },
    () => now,
  );
  const tasks: Promise<unknown>[] = [];
  const router = createApiRouter(
    {
      FLAGS: { getBooleanValue },
      ADMIN: { getByName: () => store },
      ALLOWED_COUNTRIES: 'US',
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

test('turning off the dashboard blocks access and writes while preserving logout and generation', async () => {
  let enabled = true;
  const { store, db, post, tasks } = setup(async () => enabled);
  try {
    await store.issue(await sha256Hex(token));
    const response = await post(ADMIN_PATHS.redeem, { token });
    const cookie = response.headers.get('set-cookie')?.split(';')[0];
    expect((await post(ADMIN_PATHS.dashboard, query, cookie)).status).toBe(200);
    enabled = false;
    expect(
      (
        await post(EXPORT_PATH, {
          visitor: 'a'.repeat(64),
          format: 'pdf',
          sections: { info: 'b'.repeat(64) },
        })
      ).status,
    ).toBe(404);
    expect(
      (await post(ADMIN_PATHS.link, { email: 'user@example.org' })).status,
    ).toBe(404);
    expect((await post(ADMIN_PATHS.redeem, { token })).status).toBe(404);
    expect((await post(ADMIN_PATHS.dashboard, query, cookie)).status).toBe(404);
    expect((await post('/api/skills', { prompt: 'Skills' })).status).toBe(200);
    await Promise.all(tasks);
    expect(db.query('SELECT * FROM events').all()).toEqual([]);
    expect((await post(ADMIN_PATHS.logout, {}, cookie)).status).toBe(200);
    enabled = true;
    expect((await post(ADMIN_PATHS.dashboard, query, cookie)).status).toBe(401);
  } finally {
    db.close();
  }
});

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
  const mismatched = setup(undefined, {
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
    if (String(input).includes('/turnstile/v0/siteverify')) {
      return Response.json({
        success: true,
        hostname: 'scc.example',
        action: EMAIL_CODE_ACTION,
      });
    }
    const body = JSON.parse(String(init?.body ?? '{}')) as {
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
  const configured = setup(undefined, {
    ...baseEnv,
    ADMIN_EMAIL_DIGESTS: `${alphaDigest},${betaDigest}`,
  });
  const withoutDigests = setup(undefined, baseEnv);
  const malformed = setup(undefined, {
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
    const store = new AdminStore(
      {
        sql: {
          exec(sql: string, ...params: (string | number | null)[]) {
            if (sql.includes('CREATE TABLE') || sql.includes('ALTER TABLE'))
              return db.exec(sql);
            const statement = db.query(sql);
            const trimmed = sql.trim();
            if (
              trimmed.startsWith('SELECT') ||
              trimmed.startsWith('PRAGMA') ||
              sql.includes('RETURNING id')
            )
              return { toArray: () => statement.all(...params) };
            return { rowsWritten: statement.run(...params).changes };
          },
        } as unknown as SqlStorage,
        transactionSync: (fn) => db.transaction(fn)(),
        getAlarm: async () => null,
        setAlarm: async () => {},
      },
      () => now,
    );
    await store.issue('link');
    store.redeem('link', 'session');
    const dashboard = store.read('session', { days: 7, filter: 'All' });
    expect(dashboard?.completion).toEqual({ medianMinutes: null, count: 0 });
    expect(dashboard?.events[0]?.durationMinutes).toBeNull();
  } finally {
    db.close();
  }
});
