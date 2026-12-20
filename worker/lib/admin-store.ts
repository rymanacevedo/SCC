import {
  ADMIN_SESSION_SECONDS,
  type AdminEvent,
  type Dashboard,
  type DashboardQuery,
} from '../../shared/admin.ts';

const HOUR = 3600000;
const DAY = 24 * HOUR;
const PAGE = 25;

type Storage = Pick<
  DurableObjectStorage,
  'transactionSync' | 'getAlarm' | 'setAlarm'
> & { sql: Pick<SqlStorage, 'exec'> };

export class AdminStore {
  private sql: Storage['sql'];

  constructor(
    private storage: Storage,
    private clock = Date.now,
  ) {
    this.sql = storage.sql;
    this.sql.exec(`
      CREATE TABLE IF NOT EXISTS access (
        digest TEXT PRIMARY KEY, kind TEXT NOT NULL, expires INTEGER NOT NULL
      );
      CREATE TABLE IF NOT EXISTS events (
        id INTEGER PRIMARY KEY AUTOINCREMENT, hour INTEGER NOT NULL, activity TEXT NOT NULL,
        status INTEGER NOT NULL, input INTEGER, output INTEGER, sections TEXT
      );
      CREATE INDEX IF NOT EXISTS by_hour ON events(hour);
    `);
  }

  private async scheduleCleanup() {
    if ((await this.storage.getAlarm()) === null)
      await this.storage.setAlarm(this.clock() + DAY);
  }

  async alarm() {
    const now = this.clock();
    this.sql.exec('DELETE FROM access WHERE expires <= ?', now);
    this.sql.exec('DELETE FROM events WHERE hour < ?', now - 30 * DAY);
    if (
      this.sql.exec('SELECT 1 FROM events LIMIT 1').toArray().length ||
      this.sql.exec('SELECT 1 FROM access LIMIT 1').toArray().length
    )
      await this.storage.setAlarm(now + DAY);
  }

  async issue(digest: string) {
    this.sql.exec(
      "INSERT INTO access VALUES (?, 'link', ?)",
      digest,
      this.clock() + 15 * 60000,
    );
    await this.scheduleCleanup();
  }

  revoke(digest: string) {
    this.sql.exec('DELETE FROM access WHERE digest=?', digest);
  }

  redeem(link: string, session: string) {
    return this.storage.transactionSync(() => {
      const now = this.clock();
      const consumed = this.sql.exec(
        "DELETE FROM access WHERE kind='link' AND digest=? AND expires>?",
        link,
        now,
      );
      if (!consumed.rowsWritten) return false;
      this.sql.exec(
        "INSERT INTO access VALUES (?, 'session', ?)",
        session,
        now + ADMIN_SESSION_SECONDS * 1000,
      );
      return true;
    });
  }

  async record(event: AdminEvent) {
    const { activity, status, input, output, sections } = event;
    this.sql.exec(
      'INSERT INTO events(hour,activity,status,input,output,sections) VALUES (?,?,?,?,?,?)',
      Math.floor(this.clock() / HOUR) * HOUR,
      activity,
      status,
      input,
      output,
      sections,
    );
    await this.scheduleCleanup();
  }

  read(
    session: string,
    { days, filter, before }: DashboardQuery,
  ): Dashboard | null {
    const now = this.clock();
    const [access] = this.sql
      .exec<{ expires: number }>(
        "SELECT expires FROM access WHERE kind='session' AND digest=? AND expires>?",
        session,
        now,
      )
      .toArray();
    if (!access) return null;
    const since = Math.floor(now / DAY) * DAY - (days - 1) * DAY;
    const totals = this.sql
      .exec<Dashboard['totals'][number]>(
        `
      SELECT activity, COUNT(*) AS events, SUM(status>=400) AS failures,
        COALESCE(SUM(input),0) AS input, COALESCE(SUM(output),0) AS output,
        SUM(input IS NULL OR output IS NULL) AS missing
      FROM events WHERE hour>=? GROUP BY activity ORDER BY activity
    `,
        since,
      )
      .toArray();
    const condition =
      filter === 'Submissions'
        ? "AND activity='Submission'"
        : filter === 'Failures'
          ? 'AND status>=400'
          : '';
    const events = this.sql
      .exec<Dashboard['events'][number]>(
        `
      SELECT * FROM events WHERE hour>=? AND id<? ${condition} ORDER BY id DESC LIMIT ?
    `,
        since,
        before ?? Number.MAX_SAFE_INTEGER,
        PAGE + 1,
      )
      .toArray();
    const more = events.length > PAGE;
    if (more) events.pop();
    return {
      totals,
      events,
      next: more ? events.at(-1)?.id : undefined,
      expires: access.expires,
    };
  }
}
