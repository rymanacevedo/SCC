import { hmac } from '@noble/hashes/hmac.js';
import { sha256 } from '@noble/hashes/sha2.js';
import {
  HISTORY_MONTHS,
  monthStart,
  type Activity,
  type Month,
} from '../../shared/admin.ts';
import { isValidDurationMinutes } from '../../shared/exports.ts';

export const HOUR = 3600000;
export const RETENTION = 30 * 24 * HOUR;
const retainedHour = (now: number) =>
  Math.ceil((now - RETENTION) / HOUR) * HOUR;
type Sql = Pick<SqlStorage, 'exec'>;
type Sample = {
  activity: Activity;
  status: number;
  input: number | null;
  output: number | null;
  visitor: string | null;
  duration: number | null;
};
type Aggregate = {
  totals: Month['totals'];
  minutes: Record<number, number>;
  gap: boolean;
};
const empty = (): Aggregate => ({ totals: [], minutes: {}, gap: false });

// HyperLogLog with linear counting for small populations. Only the open
// month needs registers. Never persist an individual hash or a reusable key.
const precision = 14;
const size = 1 << precision;
type Sketch = { secret: string; registers: ArrayBuffer };
function newSketch(): Sketch {
  return {
    secret: crypto.randomUUID(),
    registers: new ArrayBuffer(size),
  };
}
const encode = (text: string) => new TextEncoder().encode(text);
function observe(registers: Uint8Array, secret: string, visitor: string) {
  const digest = new DataView(
    hmac(sha256, encode(secret), encode(visitor)).buffer,
  );
  const index = digest.getUint16(0) >>> (16 - precision);
  registers[index] = Math.max(
    registers[index],
    1 + Math.clz32(digest.getUint32(2)),
  );
}
function estimate(registers: ArrayBuffer) {
  let zeros = 0;
  let sum = 0;
  for (const rank of new Uint8Array(registers)) {
    if (!rank) zeros++;
    sum += 2 ** -rank;
  }
  const raw = ((0.7213 / (1 + 1.079 / size)) * size * size) / sum;
  return Math.round(
    zeros && raw <= 2.5 * size ? size * Math.log(size / zeros) : raw,
  );
}

function accumulate(state: Aggregate, sample: Sample) {
  const { activity, status, input, output, duration } = sample;
  let row = state.totals.find((item) => item.activity === activity);
  if (!row) {
    row = {
      activity,
      events: 0,
      visitors: 0,
      failures: 0,
      input: 0,
      output: 0,
      missing: 0,
    };
    state.totals.push(row);
  }
  row.events++;
  row.failures += Number(status >= 400);
  row.input += input ?? 0;
  row.output += output ?? 0;
  if (activity !== 'Export' && (input === null || output === null))
    row.missing++;
  if (activity === 'Export' && isValidDurationMinutes(duration))
    state.minutes[duration] = (state.minutes[duration] ?? 0) + 1;
}

function summary({ totals, minutes, gap }: Aggregate, sketch?: Sketch) {
  const exports = totals.find((row) => row.activity === 'Export');
  if (exports && sketch)
    exports.visitors = Math.min(exports.events, estimate(sketch.registers));
  const count = Object.values(minutes).reduce((sum, n) => sum + n, 0);
  // Integer property keys iterate in ascending order.
  function at(index: number) {
    for (const [minute, frequency] of Object.entries(minutes)) {
      if (index < frequency) return Number(minute);
      index -= frequency;
    }
    throw new Error('Invalid completion histogram');
  }
  const medianMinutes = count
    ? (at(Math.floor((count - 1) / 2)) + at(Math.floor(count / 2))) / 2
    : null;
  return { totals, completion: { count, medianMinutes }, gap };
}

type Open = { start: number; aggregate: string };

// All calls run inside the owning store's synchronous transaction. Event
// time is assigned there, so no pending writer can target a closed month.
export class Monthly {
  constructor(private sql: Sql) {}

  initialize(now: number) {
    if (this.open()) return;
    const current = monthStart(now);
    const from = retainedHour(now);
    const states = new Map<number, { state: Aggregate; sketch: Sketch }>();
    let tracked = Math.floor(now / HOUR) * HOUR;
    let cursor = 0;
    for (;;) {
      const rows = this.sql
        .exec<Sample & { hour: number; id: number }>(
          `SELECT id,hour,activity,status,input,output,visitor,duration_minutes AS duration
         FROM events LEFT JOIN export_receipts ON event_id=id
         WHERE id>? AND hour>=? AND hour<=? AND activity<>'Submission'
         ORDER BY id LIMIT 500`,
          cursor,
          from,
          now,
        )
        .toArray();
      for (const row of rows) {
        cursor = row.id;
        tracked = Math.min(tracked, row.hour);
        const start = monthStart(row.hour);
        let bucket = states.get(start);
        if (!bucket) {
          bucket = { state: empty(), sketch: newSketch() };
          states.set(start, bucket);
        }
        accumulate(bucket.state, row);
        if (row.visitor)
          observe(
            new Uint8Array(bucket.sketch.registers),
            bucket.sketch.secret,
            row.visitor,
          );
      }
      if (rows.length < 500) break;
    }
    this.sql.exec('INSERT INTO monthly_tracking VALUES (?)', tracked);
    for (const [start, { state, sketch }] of states) {
      if (start < current) this.close(start, state, sketch);
      else this.saveSketch(sketch);
    }
    this.sql.exec(
      'INSERT INTO monthly_open VALUES (?,?)',
      current,
      JSON.stringify(states.get(current)?.state ?? empty()),
    );
  }

  private open() {
    return this.sql.exec<Open>('SELECT * FROM monthly_open').toArray()[0];
  }

  private sketch() {
    return this.sql
      .exec<Sketch>('SELECT secret,registers FROM monthly_sketch')
      .toArray()[0];
  }

  private saveSketch(sketch: Sketch) {
    this.sql.exec(
      'INSERT OR REPLACE INTO monthly_sketch VALUES (1,?,?)',
      sketch.secret,
      sketch.registers,
    );
  }

  private close(start: number, state: Aggregate, sketch?: Sketch) {
    this.sql.exec(
      'INSERT INTO monthly_closed VALUES (?,?)',
      start,
      JSON.stringify(summary(state, sketch)),
    );
  }

  roll(now: number) {
    const open = this.open();
    const current = monthStart(now);
    if (open.start === current) return open;
    if (open.start > current) throw new Error('Month already closed');
    const oldest = monthStart(now, -HISTORY_MONTHS);
    if (open.start >= oldest)
      this.close(open.start, JSON.parse(open.aggregate), this.sketch());
    this.sql.exec('DELETE FROM monthly_sketch');
    this.sql.exec('DELETE FROM monthly_closed WHERE start<?', oldest);
    this.sql.exec(
      'UPDATE monthly_tracking SET tracked=? WHERE tracked<?',
      oldest,
      oldest,
    );
    const aggregate = JSON.stringify(empty());
    this.sql.exec(
      'UPDATE monthly_open SET start=?,aggregate=?',
      current,
      aggregate,
    );
    return { start: current, aggregate };
  }

  record(now: number, sample: Sample | null) {
    const state: Aggregate = JSON.parse(this.roll(now).aggregate);
    if (!sample) state.gap = true;
    else {
      accumulate(state, sample);
      if (sample.visitor) {
        const sketch = this.sketch() ?? newSketch();
        const registers = new Uint8Array(sketch.registers);
        observe(registers, sketch.secret, sample.visitor);
        this.saveSketch({ secret: sketch.secret, registers: registers.buffer });
      }
    }
    this.sql.exec('UPDATE monthly_open SET aggregate=?', JSON.stringify(state));
  }

  history(now: number) {
    const open = this.roll(now);
    const [{ tracked }] = this.sql
      .exec<{ tracked: number }>('SELECT tracked FROM monthly_tracking')
      .toArray();
    const closed = new Map(
      this.sql
        .exec<{ start: number; result: string }>('SELECT * FROM monthly_closed')
        .toArray()
        .map(({ start, result }) => [
          start,
          JSON.parse(result) as ReturnType<typeof summary>,
        ]),
    );
    const months = Array.from(
      { length: HISTORY_MONTHS + 1 },
      (_, index): Month => {
        const start = monthStart(now, index - HISTORY_MONTHS);
        const end = monthStart(start, 1);
        const trackedFrom = tracked >= end ? null : Math.max(start, tracked);
        const earliest = retainedHour(now);
        const logFrom =
          trackedFrom === null || earliest >= end
            ? null
            : Math.max(earliest, trackedFrom);
        const result =
          start === open.start
            ? summary(JSON.parse(open.aggregate), this.sketch())
            : (closed.get(start) ?? summary(empty()));
        return { start, end, trackedFrom, logFrom, ...result };
      },
    );
    return { months, now };
  }
}
