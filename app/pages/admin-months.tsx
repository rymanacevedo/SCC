import { on } from 'remix/component';
import {
  ADMIN_DAYS,
  MONTH_PATTERN,
  monthId,
  type Dashboard,
  type DashboardQuery,
  type Month,
} from '../../shared/admin.ts';
import { Button } from '../ui/button.tsx';

const metrics = {
  submissions: 'Submissions',
  users: 'Distinct users',
  minutes: 'Completion time',
  requests: 'AI requests',
  failures: 'AI failures',
  tokens: 'Reported tokens',
  ratio: 'Tokens per submission',
};
type Metric = keyof typeof metrics;
const keys = Object.keys(metrics) as Metric[];
const columns = keys.filter((key) => key !== 'failures');

export type View = DashboardQuery & { range?: 12 | 24; metric?: Metric };
export function parseView(search: string): View {
  const params = new URLSearchParams(search);
  const days = ADMIN_DAYS.find((n) => String(n) === params.get('days')) ?? 7;
  if (params.get('view') !== 'monthly') return { days, filter: 'All' };
  const id = params.get('month') ?? '';
  return {
    days: 7,
    filter: 'All',
    monthly: { month: MONTH_PATTERN.test(id) ? id : undefined },
    range: params.get('range') === '24' ? 24 : 12,
    metric: keys.find((key) => key === params.get('metric')) ?? 'submissions',
  };
}
export function viewPath({
  days,
  monthly,
  range = 12,
  metric = 'submissions',
}: View) {
  if (!monthly) return days === 7 ? '/admin' : '/admin?days=' + days;
  const params = new URLSearchParams({
    view: 'monthly',
    range: String(range),
    metric,
  });
  if (monthly.month) params.set('month', monthly.month);
  return '/admin?' + params.toString();
}

export const count = (value: number | null) =>
  value === null ? '—' : value.toLocaleString('en-US');
export function measures({
  totals,
  completion,
}: Pick<Dashboard, 'totals' | 'completion'>) {
  const exports = totals.find((row) => row.activity === 'Export');
  const submissions = exports?.events ?? 0;
  const sections = totals.filter((row) => row.activity !== 'Export');
  const sum = (key: 'input' | 'output' | 'events' | 'failures' | 'missing') =>
    sections.reduce((n, row) => n + row[key], 0);
  const tokens = sum('input') + sum('output');
  return {
    sections,
    sum,
    tokens,
    submissions,
    users: exports?.visitors ?? 0,
    minutes: completion.medianMinutes,
    requests: sum('events'),
    failures: sum('failures'),
    ratio: submissions ? tokens / submissions : null,
  };
}
function display(metric: Metric, value: number | null) {
  if (value === null) return '—';
  if (metric === 'users') return '≈' + count(value);
  if (metric === 'minutes') return count(value) + ' min';
  return count(metric === 'ratio' ? Math.round(value) : value);
}
const date = (ms: number) => new Date(ms).toISOString().slice(0, 10);
const name = (ms: number, short = false) =>
  new Date(ms).toLocaleString('en-US', {
    timeZone: 'UTC',
    month: short ? 'short' : 'long',
    year: short ? '2-digit' : 'numeric',
  });
function coverage(month: Month, now: number) {
  const { start, end, trackedFrom, gap, totals } = month;
  if (trackedFrom === null) return 'No coverage';
  const labels = [];
  if (now < end) labels.push('Month to date');
  if (trackedFrom > start || gap) labels.push('Partial coverage');
  if (gap) labels.push('Reporting gap');
  if (now < end || trackedFrom > start)
    labels.push(date(trackedFrom) + ' – ' + date(Math.min(now, end - 1)));
  const events = totals.reduce((n, row) => n + row.events, 0);
  if (!events) labels.push('No activity');
  else if (events < 5) labels.push('Sparse activity');
  return labels.join(' · ');
}

function point(month: Month, now: number) {
  const values = measures(month);
  return {
    month,
    label: coverage(month, now),
    complete:
      month.end <= now && month.trackedFrom === month.start && !month.gap,
    value: (key: Metric) => (month.trackedFrom === null ? null : values[key]),
  };
}
type Point = ReturnType<typeof point>;
function change(key: Metric, current: Point, previous?: Point) {
  const before = previous?.value(key);
  const after = current.value(key);
  if (
    !current.complete ||
    !previous?.complete ||
    previous.month.end !== current.month.start ||
    !before ||
    after === null
  )
    return '—';
  const delta = (after - before) / before;
  if (!delta) return 'Unchanged';
  const positive = key === 'users' || key === 'submissions';
  const neutral = key === 'requests' || key === 'tokens';
  const color = neutral
    ? ''
    : positive === delta > 0
      ? 'text-emerald-700'
      : 'text-red-700';
  return (
    <span className={color}>
      {delta > 0 ? '↑ Up +' : '↓ Down −'}
      {count(Number(Math.abs(delta * 100).toFixed(1)))}%
    </span>
  );
}

type History = NonNullable<Dashboard['history']>;
type Navigate = (view: View) => void;

export function trends(
  { months, now }: History,
  view: View,
  pending: boolean,
  navigate: Navigate,
) {
  const { range = 12, metric = 'submissions' } = view;
  const points = months.map((month) => point(month, now));
  const shown = points.slice(-range - 1);
  const peak = Math.max(1, ...shown.map((item) => item.value(metric) ?? 0));
  const open = (month: Month) =>
    on<HTMLButtonElement>('click', () =>
      navigate({ ...view, monthly: { month: monthId(month.start) } }),
    );
  return (
    <div className="space-y-5">
      <section className="rounded-xl border border-slate-200 p-4 sm:p-6">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h2 className="text-xl font-semibold">Monthly trends</h2>
            <p className="text-sm text-slate-600">
              {date(shown[0].month.start)} – {date(now)} UTC
            </p>
          </div>
          <div className="flex flex-wrap gap-2">
            <select
              aria-label="Chart metric"
              disabled={pending}
              className="rounded-md border p-2 text-sm"
              mix={on<HTMLSelectElement>('change', (event) => {
                const selected = keys.find(
                  (key) => key === event.currentTarget.value,
                );
                if (selected) navigate({ ...view, metric: selected });
              })}
            >
              {keys.map((key) => (
                <option key={key} value={key} selected={metric === key}>
                  {metrics[key]}
                </option>
              ))}
            </select>
            {([12, 24] as const).map((n) => (
              <Button
                key={n}
                variant={n === range ? 'dark' : 'outline'}
                aria-pressed={n === range}
                disabled={pending}
                mix={on('click', () => navigate({ ...view, range: n }))}
              >
                {n} months
              </Button>
            ))}
          </div>
        </div>
        <div className="mt-5 overflow-x-auto">
          <div className="flex gap-1" aria-label={metrics[metric]}>
            {shown.map((item, index) => {
              const { start, end } = item.month;
              const value = item.value(metric);
              const title = [
                name(start),
                metrics[metric] + ' ' + display(metric, value),
                item.label,
              ]
                .filter(Boolean)
                .join(' · ');
              const align = index < shown.length / 2 ? 'left-0' : 'right-0';
              return (
                <button
                  key={start}
                  type="button"
                  aria-label={title}
                  disabled={pending}
                  className="group relative flex min-w-11 flex-1 cursor-pointer flex-col justify-end pt-20 hover:bg-blue-50 focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-blue-700"
                  mix={open(item.month)}
                >
                  <span
                    className={
                      'absolute top-0 z-10 hidden w-52 rounded-md bg-slate-900 p-2 text-xs text-white group-hover:block group-focus:block ' +
                      align
                    }
                  >
                    {title}
                  </span>
                  <span className="flex h-40 w-full items-end justify-center border-b border-slate-300">
                    {value === null ? (
                      <span className="text-slate-400">—</span>
                    ) : (
                      <span
                        className={
                          'w-2/3 rounded-t-sm ' +
                          (end > now
                            ? 'bg-blue-200 bg-[repeating-linear-gradient(135deg,transparent_0_4px,#60a5fa_4px_7px)]'
                            : 'bg-blue-600 group-hover:bg-blue-800')
                        }
                        style={{
                          height: Math.max(1, (value / peak) * 100) + '%',
                        }}
                      />
                    )}
                  </span>
                  <span className="mt-2 w-full text-xs text-slate-600">
                    {name(start, true)}
                  </span>
                </button>
              );
            })}
          </div>
        </div>
        <p className="mt-4 text-sm text-slate-600">
          Striped bar · {shown.at(-1)?.label} UTC
        </p>
      </section>
      <section>
        <h2 className="text-lg font-semibold">Monthly comparison</h2>
        <p className="mb-4 text-sm text-slate-600">
          ≈ Estimated users · Changes compare consecutive fully tracked months.
          Sparse activity means fewer than five events.
        </p>
        <div className="hidden grid-cols-7 gap-2 rounded-t-xl bg-slate-100 p-4 text-right text-xs font-semibold lg:grid">
          <span className="text-left">Month</span>
          {columns.map((key) => (
            <span key={key}>{metrics[key]}</span>
          ))}
        </div>
        {shown.toReversed().map((item, index) => (
          <button
            type="button"
            key={item.month.start}
            disabled={pending}
            mix={open(item.month)}
            className="mb-2 grid w-full cursor-pointer grid-cols-3 items-center gap-2 rounded-xl border border-slate-200 p-4 text-right text-sm hover:bg-blue-50 lg:mb-0 lg:grid-cols-7 lg:rounded-none lg:border-t-0"
          >
            <span className="text-left font-semibold text-blue-800">
              {name(item.month.start)}
              <span className="block text-xs font-normal text-slate-600">
                {item.label}
              </span>
            </span>
            {columns.map((key) => (
              <span
                key={key}
                className={
                  key === 'users' || key === 'submissions'
                    ? 'tabular-nums'
                    : 'hidden tabular-nums lg:block'
                }
              >
                <span className="block text-xs text-slate-600 lg:sr-only">
                  {metrics[key]}
                </span>
                {display(key, item.value(key))}
                <span className="block text-xs text-slate-500">
                  {change(key, item, points[points.length - index - 2])}
                </span>
              </span>
            ))}
          </button>
        ))}
      </section>
    </div>
  );
}

export function monthHeading(
  { months, now }: History,
  month: Month,
  view: View,
  pending: boolean,
  navigate: Navigate,
) {
  const index = months.indexOf(month);
  const move = (target?: Month) =>
    on<HTMLButtonElement>('click', () =>
      navigate({
        ...view,
        filter: 'All',
        visitor: undefined,
        before: undefined,
        monthly: { month: target && monthId(target.start) },
      }),
    );
  return (
    <div className="flex flex-wrap items-center justify-between gap-3">
      <div>
        <h2 className="text-xl font-semibold">{name(month.start)} UTC</h2>
        <p className="text-sm text-slate-600">{coverage(month, now)}</p>
      </div>
      <div className="flex flex-wrap gap-2">
        <Button variant="outline" disabled={pending} mix={move()}>
          All months
        </Button>
        <Button
          variant="outline"
          disabled={pending || !index}
          mix={move(months[index - 1])}
        >
          Previous month
        </Button>
        <Button
          variant="outline"
          disabled={pending || !months[index + 1]}
          mix={move(months[index + 1])}
        >
          Next month
        </Button>
      </div>
    </div>
  );
}

export function logNotice(month: Month, now: number) {
  if (month.trackedFrom === null) return 'No activity coverage for this month.';
  if (month.logFrom === null)
    return 'Activity expired. Individual records are cleared after 30 days.';
  const range =
    date(month.logFrom) + ' – ' + date(Math.min(month.end - 1, now)) + ' UTC';
  return (
    (month.logFrom > month.trackedFrom
      ? 'Partial log. Totals cover the wider tracked period. Available activity from '
      : 'Available activity from ') + range
  );
}
