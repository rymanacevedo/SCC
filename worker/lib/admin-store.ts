import {
  ADMIN_SESSION_SECONDS,
  type GenerationEvent,
  type Dashboard,
  type DashboardQuery,
} from '../../shared/admin.ts';
import type { ExportReport } from '../../shared/exports.ts';
import { diffResume, SECTION_LABELS } from '../../shared/resumeDiff.ts';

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
      CREATE TABLE IF NOT EXISTS export_receipts (
        visitor TEXT NOT NULL, fingerprints TEXT NOT NULL, format TEXT NOT NULL,
        revision INTEGER NOT NULL,
        event_id INTEGER NOT NULL UNIQUE REFERENCES events(id) ON DELETE CASCADE,
        PRIMARY KEY(visitor, fingerprints)
      );
      CREATE INDEX IF NOT EXISTS by_visitor ON export_receipts(visitor, event_id);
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

  async recordExport({ visitor, format, sections }: ExportReport) {
    // Order the keys on the server so retries, reordered JSON and both formats agree.
    const labels = Object.keys(
      SECTION_LABELS,
    ) as (keyof typeof SECTION_LABELS)[];
    const fingerprints = JSON.stringify(sections, labels);
    this.storage.transactionSync(() => {
      if (
        this.sql
          .exec(
            'SELECT 1 FROM export_receipts WHERE visitor=? AND fingerprints=?',
            visitor,
            fingerprints,
          )
          .toArray().length
      )
        return;
      const [previous] = this.sql
        .exec<{ revision: number; fingerprints: string }>(
          'SELECT revision,fingerprints FROM export_receipts WHERE visitor=? ORDER BY event_id DESC LIMIT 1',
          visitor,
        )
        .toArray();
      const diff = diffResume(
        previous && JSON.parse(previous.fingerprints),
        sections,
      );
      if (diff.empty) return;
      const description = previous
        ? diff.description
        : labels
            .filter((key) => sections[key])
            .map((key) => SECTION_LABELS[key])
            .join(', ');
      const [event] = this.sql
        .exec<{ id: number }>(
          "INSERT INTO events(hour,activity,status,sections) VALUES (?, 'Export', 200, ?) RETURNING id",
          Math.floor(this.clock() / HOUR) * HOUR,
          description,
        )
        .toArray();
      this.sql.exec(
        'INSERT INTO export_receipts(visitor,fingerprints,format,revision,event_id) VALUES (?,?,?,?,?)',
        visitor,
        fingerprints,
        format,
        (previous?.revision ?? 0) + 1,
        event.id,
      );
    });
    await this.scheduleCleanup();
  }

  async record(event: GenerationEvent) {
    const { activity, status, input, output } = event;
    this.sql.exec(
      'INSERT INTO events(hour,activity,status,input,output) VALUES (?,?,?,?,?)',
      Math.floor(this.clock() / HOUR) * HOUR,
      activity,
      status,
      input,
      output,
    );
    await this.scheduleCleanup();
  }

  read(
    session: string,
    { days, filter, before, visitor }: DashboardQuery,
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
    // Prior releases recorded timeline saves as Submission. Exclude them until retention clears them.
    const visible = "hour>=? AND activity<>'Submission'";
    const totals = this.sql
      .exec<Dashboard['totals'][number]>(
        `
      SELECT activity, COUNT(*) AS events, COUNT(DISTINCT visitor) AS visitors, SUM(status>=400) AS failures,
        COALESCE(SUM(input),0) AS input, COALESCE(SUM(output),0) AS output,
        SUM(activity<>'Export' AND (input IS NULL OR output IS NULL)) AS missing
      FROM events LEFT JOIN export_receipts ON event_id=id WHERE ${visible} GROUP BY activity ORDER BY activity
    `,
        since,
      )
      .toArray();
    const condition =
      filter === 'Submissions'
        ? "AND activity='Export'"
        : filter === 'Failures'
          ? 'AND status>=400'
          : '';
    const events = this.sql
      .exec<Dashboard['events'][number]>(
        `
      SELECT id, hour, activity, status, input, output, format, visitor, revision, sections AS changes
      FROM events LEFT JOIN export_receipts ON event_id=id
      WHERE ${visible} AND id<? ${condition} ${visitor ? 'AND visitor=?' : ''} ORDER BY id DESC LIMIT ?
    `,
        since,
        before ?? Number.MAX_SAFE_INTEGER,
        ...(visitor ? [visitor] : []),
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
