import {
  ADMIN_SESSION_SECONDS,
  monthId,
  monthStart,
  type GenerationEvent,
  type Dashboard,
  type DashboardQuery,
} from '../../shared/admin.ts';
import {
  type ExportReport,
  isValidDurationMinutes,
  MAX_COMPLETION_MINUTES,
  MIN_COMPLETION_MINUTES,
} from '../../shared/exports.ts';
import {
  FAIR_CHANCE_BOARDS,
  type JobFunnel,
  type JobFunnelCount,
  jobFunnelMetric,
} from '../../shared/job-funnel.ts';
import { diffResume, SECTION_LABELS } from '../../shared/resumeDiff.ts';
import { FIT_LEVELS } from '../../shared/schemas/jobs.ts';
import { HOUR, Monthly, RETENTION } from './monthly.ts';

const DAY = 24 * HOUR;
const PAGE = 25;

function median(sorted: number[]): number | null {
  const count = sorted.length;
  if (count === 0) return null;
  const middle = Math.floor(count / 2);
  return count % 2 === 1
    ? sorted[middle]!
    : (sorted[middle - 1]! + sorted[middle]!) / 2;
}

const byKey = <Key extends string>(
  keys: readonly Key[],
  count: (key: Key) => number,
) =>
  Object.fromEntries(keys.map((key) => [key, count(key)])) as Record<
    Key,
    number
  >;

type Storage = Pick<
  DurableObjectStorage,
  'transactionSync' | 'getAlarm' | 'setAlarm'
> & { sql: Pick<SqlStorage, 'exec'> };

export class AdminStore {
  private monthly: Monthly;
  private sql: Storage['sql'];

  constructor(
    private storage: Storage,
    private clock = Date.now,
  ) {
    this.sql = storage.sql;
    this.sql.exec(`
      CREATE TABLE IF NOT EXISTS monthly_tracking (tracked INTEGER NOT NULL);
      CREATE TABLE IF NOT EXISTS monthly_open (start INTEGER PRIMARY KEY, aggregate TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS monthly_sketch (id INTEGER PRIMARY KEY, secret TEXT NOT NULL, registers BLOB NOT NULL);
      CREATE TABLE IF NOT EXISTS monthly_closed (start INTEGER PRIMARY KEY, result TEXT NOT NULL);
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
        duration_minutes INTEGER,
        PRIMARY KEY(visitor, fingerprints)
      );
      CREATE TABLE IF NOT EXISTS job_funnel (
        hour INTEGER NOT NULL, metric TEXT NOT NULL, count INTEGER NOT NULL,
        PRIMARY KEY(hour, metric)
      );
      CREATE INDEX IF NOT EXISTS by_visitor ON export_receipts(visitor, event_id);
    `);
    const columns = this.sql
      .exec<{ name: string }>('PRAGMA table_info(export_receipts)')
      .toArray();
    if (!columns.some((column) => column.name === 'duration_minutes'))
      this.sql.exec(
        'ALTER TABLE export_receipts ADD COLUMN duration_minutes INTEGER',
      );
    this.monthly = new Monthly(this.sql);
    storage.transactionSync(() => this.monthly.initialize(this.clock()));
  }

  private write(record: (now: number) => void) {
    const now = this.clock();
    try {
      this.storage.transactionSync(() => record(now));
    } catch (error) {
      // Record the gap separately after rollback. Storage itself may be down.
      try {
        this.storage.transactionSync(() => this.monthly.record(now, null));
      } catch {
        // oxlint-disable-next-line no-console
        console.error({ category: 'admin_gap_unavailable' });
      }
      throw error;
    }
  }

  private nextAlarm(now: number) {
    return Math.min(now + DAY, monthStart(now, 1));
  }

  private async scheduleCleanup() {
    if ((await this.storage.getAlarm()) === null)
      await this.storage.setAlarm(this.nextAlarm(this.clock()));
  }

  async alarm() {
    const now = this.clock();
    this.sql.exec('DELETE FROM access WHERE expires <= ?', now);
    this.sql.exec('DELETE FROM events WHERE hour < ?', now - RETENTION);
    this.sql.exec('DELETE FROM job_funnel WHERE hour < ?', now - RETENTION);
    this.storage.transactionSync(() => this.monthly.roll(now));
    await this.storage.setAlarm(this.nextAlarm(now));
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

  async recordExport({
    visitor,
    format,
    sections,
    durationMinutes,
  }: ExportReport) {
    // Order the keys on the server so retries, reordered JSON and both formats agree.
    const labels = Object.keys(
      SECTION_LABELS,
    ) as (keyof typeof SECTION_LABELS)[];
    const fingerprints = JSON.stringify(sections, labels);
    const validDuration = isValidDurationMinutes(durationMinutes)
      ? durationMinutes
      : null;
    this.write((now) => {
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
          Math.floor(now / HOUR) * HOUR,
          description,
        )
        .toArray();
      this.sql.exec(
        'INSERT INTO export_receipts(visitor,fingerprints,format,revision,event_id,duration_minutes) VALUES (?,?,?,?,?,?)',
        visitor,
        fingerprints,
        format,
        (previous?.revision ?? 0) + 1,
        event.id,
        previous ? null : validDuration,
      );
      this.monthly.record(now, {
        activity: 'Export',
        status: 200,
        input: null,
        output: null,
        visitor,
        duration: previous ? null : validDuration,
      });
    });
    await this.scheduleCleanup();
  }

  async record(event: GenerationEvent) {
    const { activity, status, input, output } = event;
    this.write((now) => {
      this.sql.exec(
        'INSERT INTO events(hour,activity,status,input,output) VALUES (?,?,?,?,?)',
        Math.floor(now / HOUR) * HOUR,
        activity,
        status,
        input,
        output,
      );
      this.monthly.record(now, { ...event, visitor: null, duration: null });
    });
    await this.scheduleCleanup();
  }

  async countJobFunnel(count: JobFunnelCount) {
    this.sql.exec(
      `INSERT INTO job_funnel(hour,metric,count) VALUES (?,?,1)
        ON CONFLICT(hour,metric) DO UPDATE SET count=count+1`,
      Math.floor(this.clock() / HOUR) * HOUR,
      jobFunnelMetric(count),
    );
    await this.scheduleCleanup();
  }

  private readJobFunnel(since: number): JobFunnel {
    const counts = new Map(
      this.sql
        .exec<{ metric: string; count: number }>(
          'SELECT metric, SUM(count) AS count FROM job_funnel WHERE hour>=? GROUP BY metric',
          since,
        )
        .toArray()
        .map(({ metric, count }) => [metric, count]),
    );
    const total = (count: JobFunnelCount) =>
      counts.get(jobFunnelMetric(count)) ?? 0;
    return {
      visits: total({ event: 'visit' }),
      searchesWithResults: total({ event: 'search_with_results' }),
      shortlistSaves: byKey(FIT_LEVELS, (fitLevel) =>
        total({ event: 'shortlist_save', fitLevel }),
      ),
      applyClicks: byKey(FIT_LEVELS, (fitLevel) =>
        total({ event: 'apply_click', fitLevel }),
      ),
      fairChanceClicks: byKey(FAIR_CHANCE_BOARDS, (board) =>
        total({ event: 'fair_chance_click', board }),
      ),
    };
  }

  read(
    session: string,
    { days, filter, before, visitor, monthly }: DashboardQuery,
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
    const history = monthly
      ? this.storage.transactionSync(() => this.monthly.history(now))
      : undefined;
    const selected = history?.months.find(
      (item) => monthId(item.start) === monthly?.month,
    );
    const since =
      selected?.logFrom ?? Math.floor(now / DAY) * DAY - (days - 1) * DAY;
    // Prior releases recorded timeline saves as Submission. Exclude them until retention clears them.
    const visible = "hour>=? AND activity<>'Submission'";
    const totals = history
      ? (selected?.totals ?? [])
      : this.sql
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
    const durations = history
      ? []
      : this.sql
          .exec<{ duration_minutes: number }>(
            `
      SELECT duration_minutes
      FROM events JOIN export_receipts ON event_id=id
      WHERE ${visible} AND activity='Export' AND duration_minutes BETWEEN ? AND ?
      ORDER BY duration_minutes ASC
    `,
            since,
            MIN_COMPLETION_MINUTES,
            MAX_COMPLETION_MINUTES,
          )
          .toArray()
          .map((row) => row.duration_minutes);
    const condition =
      filter === 'Submissions'
        ? "AND activity='Export'"
        : filter === 'Failures'
          ? 'AND status>=400'
          : '';
    const events =
      history && !selected?.logFrom
        ? []
        : this.sql
            .exec<Dashboard['events'][number]>(
              `
      SELECT id, hour, activity, status, input, output, format, visitor, revision,
        sections AS changes, duration_minutes AS durationMinutes
      FROM events LEFT JOIN export_receipts ON event_id=id
      WHERE ${visible} ${selected ? 'AND hour<?' : ''} AND id<? ${condition} ${visitor ? 'AND visitor=?' : ''} ORDER BY id DESC LIMIT ?
    `,
              since,
              ...(selected ? [selected.end] : []),
              before ?? Number.MAX_SAFE_INTEGER,
              ...(visitor ? [visitor] : []),
              PAGE + 1,
            )
            .toArray();
    const more = events.length > PAGE;
    if (more) events.pop();
    return {
      history,
      totals,
      completion: selected?.completion ?? {
        medianMinutes: median(durations),
        count: durations.length,
      },
      jobFunnel: history ? undefined : this.readJobFunnel(since),
      events,
      next: more ? events.at(-1)?.id : undefined,
      expires: access.expires,
    };
  }
}
