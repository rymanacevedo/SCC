import { Database } from 'bun:sqlite';
import { expect, test } from 'bun:test';
import { ADMIN_PATHS, EXPORT_PATH } from '../shared/routes.ts';
import { contractRequest, unlimitedBudget } from '../test/contract-request.ts';
import { createMockJsonModel } from '../test/mock-model.ts';
import { AdminStore } from './lib/admin-store.ts';
import { sha256Hex } from './lib/hash.ts';
import { createApiRouter } from './router.ts';

function setup(
  getBooleanValue = async (key: string) => key === 'adminDashboard',
  envOverrides: Partial<Env> = {},
) {
  const db = new Database(':memory:');
  db.exec('PRAGMA foreign_keys = ON');
  let now = Date.UTC(2026, 0, 1, 12);
  let alarm: number | null = null;
  const store = new AdminStore(
    {
      sql: {
        exec(sql: string, ...params: (string | number | null)[]) {
          if (sql.includes('CREATE TABLE')) return db.exec(sql);
          const statement = db.query(sql);
          if (sql.trim().startsWith('SELECT') || sql.includes('RETURNING id'))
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
    post: (path: string, body: unknown, cookie = '') =>
      router.fetch(contractRequest(path, body, { headers: { cookie } })),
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
