import { type Handle, on, ref } from 'remix/component';
import { ADMIN_DAYS, type Dashboard, monthId } from '../../shared/admin.ts';
import { FAIR_CHANCE_BOARDS } from '../../shared/job-funnel.ts';
import { ADMIN_PATHS } from '../../shared/routes.ts';
import { FIT_LEVELS } from '../../shared/schemas/jobs.ts';
import { FAIR_CHANCE_BOARD_LABELS, FIT_LABELS } from '../jobs/labels.ts';
import { Button } from '../ui/button.tsx';
import { emailCodeFetch } from '../visitor.ts';
import {
  count,
  logNotice,
  measures,
  monthHeading,
  parseView,
  trends,
  viewPath,
  type View,
} from './admin-months.tsx';
import { NotFoundPage } from './error.tsx';

const minutes = (value: number | null) =>
  value === null ? '—' : `${value.toLocaleString('en-US')} min`;
const hour = (value: number) =>
  new Date(value).toISOString().slice(0, 13).replace('T', ' ') + ':00';

function overview({ totals, completion, history }: Dashboard) {
  const { sections, submissions, tokens, sum, users, ratio } = measures({
    totals,
    completion,
  });
  const cards = [
    [
      'Submissions',
      count(submissions),
      (history ? '≈' : '') +
        count(users) +
        (users === 1 ? ' distinct user' : ' distinct users'),
    ],
    [
      'Completion time',
      minutes(completion.medianMinutes),
      completion.count === 0
        ? 'No timed completions'
        : completion.count === 1
          ? 'Median of 1 timed completion'
          : `Median of ${count(completion.count)} timed completions`,
    ],
    ['AI requests', count(sum('events')), count(sum('failures')) + ' failed'],
    [
      'Reported tokens',
      count(tokens),
      count(sum('input')) + ' in · ' + count(sum('output')) + ' out',
    ],
    [
      'Tokens per submission',
      ratio === null ? '—' : count(Math.round(ratio)),
      'Across all AI requests',
    ],
  ];
  return (
    <div className="space-y-6">
      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-5">
        {cards.map(([label, value, hint]) => (
          <div
            key={label}
            className="rounded-xl border border-slate-200 bg-slate-50 p-5"
          >
            <p className="text-sm font-medium text-slate-600">{label}</p>
            <p className="my-2 text-3xl font-semibold tracking-tight tabular-nums">
              {value}
            </p>
            <p className="text-xs text-slate-600">{hint}</p>
          </div>
        ))}
      </div>
      <section className="rounded-xl border p-5">
        <h2 className="text-lg font-semibold">Token usage by section</h2>
        {sections.length === 0 ? (
          <p className="mt-3 text-sm text-slate-600">
            No AI requests in this period.
          </p>
        ) : (
          sections.map((row) => (
            <div key={row.activity} className="mt-4">
              <div className="flex flex-wrap justify-between gap-2 text-sm">
                <span>
                  <strong>{row.activity}</strong> · {count(row.events)} requests
                  · {count(row.failures)} failed
                </span>
                <span className="tabular-nums">
                  {count(row.input)} in + {count(row.output)} out ={' '}
                  <strong>{count(row.input + row.output)}</strong>
                </span>
              </div>
              <progress
                className="mt-1 h-2 w-full accent-blue-600"
                aria-label={row.activity + ' share of reported tokens'}
                max={tokens || 1}
                value={row.input + row.output}
              />
            </div>
          ))
        )}
        {sum('missing') > 0 ? (
          <p className="mt-4 text-sm text-amber-800">
            Incomplete token counts for {count(sum('missing'))} requests. Totals
            include only reported usage.
          </p>
        ) : null}
      </section>
    </div>
  );
}

function breakdown<K extends string>(
  keys: readonly K[],
  labels: Record<K, string>,
  counts: Record<K, number>,
) {
  return {
    total: keys.reduce((sum, key) => sum + counts[key], 0),
    detail: keys
      .map((key) => `${labels[key]} ${count(counts[key])}`)
      .join(' · '),
  };
}

function jobFunnel({ jobFunnel: funnel }: Dashboard) {
  if (!funnel) return null;
  const rows: { label: string; total: number; detail?: string }[] = [
    { label: 'Visits to /jobs', total: funnel.visits },
    { label: 'Searches with a match', total: funnel.searchesWithResults },
    {
      label: 'Shortlist saves',
      ...breakdown(FIT_LEVELS, FIT_LABELS, funnel.shortlistSaves),
    },
    {
      label: 'Apply clicks',
      ...breakdown(FIT_LEVELS, FIT_LABELS, funnel.applyClicks),
    },
    {
      label: 'Fair-chance board clicks',
      ...breakdown(
        FAIR_CHANCE_BOARDS,
        FAIR_CHANCE_BOARD_LABELS,
        funnel.fairChanceClicks,
      ),
    },
  ];
  return (
    <section className="rounded-xl border p-5">
      <h2 className="text-lg font-semibold">Job search funnel</h2>
      <dl className="mt-3 grid gap-4 sm:grid-cols-2 lg:grid-cols-5">
        {rows.map(({ label, total, detail }) => (
          <div key={label}>
            <dt className="text-sm text-slate-600">{label}</dt>
            <dd className="my-1 text-2xl font-semibold tabular-nums">
              {count(total)}
            </dd>
            {detail ? (
              <dd className="text-xs text-slate-600">{detail}</dd>
            ) : null}
          </div>
        ))}
      </dl>
    </section>
  );
}

export function AdminPage(handle: Handle) {
  let data: Dashboard | undefined;
  let query: View = { days: 7, filter: 'All' };
  let unavailable = false;
  let pending = false;
  let restore = false;
  let message = '';
  let slot: HTMLElement | undefined;
  let expiry: ReturnType<typeof setTimeout> | undefined;
  const update = () => {
    if (!handle.signal.aborted) void handle.update();
  };
  async function post(path: string, body: unknown) {
    const response = await emailCodeFetch(() => slot)(path, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
      signal: handle.signal,
    });
    if (response.status === 404) {
      clear();
      unavailable = true;
    }
    return response;
  }
  function clear() {
    clearTimeout(expiry);
    data = undefined;
    query = { days: 7, filter: 'All' };
  }
  handle.signal.addEventListener('abort', () => clearTimeout(expiry));
  async function run(task: () => Promise<void>) {
    if (pending) return;
    pending = true;
    message = '';
    update();
    try {
      await task();
    } catch {
      message = 'Unable to complete the request. Please try again.';
    } finally {
      pending = false;
      if (restore) {
        restore = false;
        if (data) void run(() => load(parseView(location.search)));
      }
      update();
    }
  }
  async function load(next: View) {
    const { range: _range, metric: _metric, ...request } = next;
    const response = await post(ADMIN_PATHS.dashboard, request);
    if (response.status === 401) {
      if (data) message = 'Session expired. Sign in again.';
      clear();
      return;
    }
    if (!response.ok) throw new Error();
    const result = (await response.json()) as Dashboard;
    if (handle.signal.aborted) return;
    clearTimeout(expiry);
    data = result;
    if (
      next.monthly?.month &&
      !result.history?.months.some(
        (m) => monthId(m.start) === next.monthly?.month,
      )
    ) {
      next = { ...next, monthly: {} };
      message = 'That month is outside retained history.';
      if (!restore) history.replaceState(history.state, '', viewPath(next));
    }
    query = next;
    expiry = setTimeout(() => {
      clear();
      message = 'Session expired. Sign in again.';
      update();
    }, result.expires - Date.now());
  }
  handle.queueTask(() => {
    const token = location.hash.slice(1);
    if (token)
      history.replaceState(history.state, '', '/admin' + location.search);
    const pop = () => {
      if (location.pathname !== '/admin') return;
      if (pending) restore = true;
      else if (data) void run(() => load(parseView(location.search)));
    };
    window.addEventListener('popstate', pop);
    handle.signal.addEventListener('abort', () =>
      window.removeEventListener('popstate', pop),
    );
    void run(async () => {
      if (token) {
        const response = await post(ADMIN_PATHS.redeem, { token });
        if (!response.ok) {
          message = 'This link is invalid or expired. Request another link.';
          return;
        }
      }
      await load(parseView(location.search));
    });
  });
  function requestLink(event: Event) {
    event.preventDefault();
    const email = new FormData(event.currentTarget as HTMLFormElement).get(
      'email',
    );
    void run(async () => {
      const response = await post(ADMIN_PATHS.link, { email });
      if (!response.ok) throw new Error();
      message =
        'If this email has admin access, check your inbox for a one-time link. It expires in 15 minutes.';
    });
  }
  function logout() {
    void run(async () => {
      const response = await post(ADMIN_PATHS.logout, {});
      if (!response.ok) throw new Error();
      clear();
      message = 'Signed out.';
    });
  }
  function navigate(next: View) {
    const changed = viewPath(query) !== viewPath(next);
    void run(async () => {
      if (
        changed &&
        data?.history &&
        next.monthly &&
        !next.monthly.month &&
        !query.monthly?.month
      ) {
        query = next;
      } else await load(next);
      if (changed && data && !restore && query === next)
        history.pushState(history.state, '', viewPath(next));
    });
  }
  function change(next: View) {
    return on<HTMLButtonElement>('click', () => navigate(next));
  }
  return () => {
    if (unavailable) return <NotFoundPage />;
    const notice = message ? (
      <p
        role="status"
        className="rounded-lg bg-blue-50 p-3 text-sm text-blue-950"
      >
        {message}
      </p>
    ) : null;
    if (!data)
      return (
        <form
          className="mx-auto mt-12 max-w-md space-y-5 rounded-2xl border p-8 shadow-sm"
          mix={on<HTMLFormElement>('submit', requestLink)}
        >
          <h1 className="text-2xl font-semibold">SCC admin sign-in</h1>
          <label className="block text-sm font-medium">
            Admin email
            <input
              className="mt-2 block w-full rounded-lg border border-slate-300 p-3"
              type="email"
              autocomplete="email"
              name="email"
              required
              maxLength={254}
            />
          </label>
          <div
            mix={ref((node) => {
              slot = node;
            })}
          />
          <Button className="w-full" type="submit" disabled={pending}>
            {pending ? 'Please wait…' : 'Email me a magic link'}
          </Button>
          {notice}
        </form>
      );
    const { days, filter, visitor } = query;
    const before = data.next;
    const context = { ...query, before: undefined, visitor: undefined };
    const month = data.history?.months.find(
      (item) => monthId(item.start) === query.monthly?.month,
    );
    const monthly = !!query.monthly;
    const showLog = !month || month.logFrom !== null;
    return (
      <div className="space-y-6" aria-busy={pending}>
        <div className="flex flex-wrap items-center justify-between gap-4">
          <div>
            <p className="mb-1 text-sm font-semibold text-blue-700">
              SCC admin
            </p>
            <h1 className="text-3xl font-semibold tracking-tight">
              Resume activity
            </h1>
          </div>
          <div className="flex gap-2">
            <Button
              variant="outline"
              disabled={pending}
              mix={change({ ...context, filter, visitor })}
            >
              {pending ? 'Loading…' : 'Refresh'}
            </Button>
            <Button
              variant="outline"
              disabled={pending}
              mix={on('click', logout)}
            >
              Sign out
            </Button>
          </div>
        </div>
        {notice}
        <div className="flex flex-wrap items-center gap-2">
          {ADMIN_DAYS.map((d) => (
            <Button
              key={d}
              disabled={pending}
              aria-pressed={!monthly && days === d}
              variant={!monthly && days === d ? 'dark' : 'outline'}
              mix={change({ days: d, filter, visitor })}
            >
              {d === 1 ? 'Today' : d + ' days'}
            </Button>
          ))}
          <Button
            disabled={pending}
            aria-pressed={monthly}
            variant={monthly ? 'dark' : 'outline'}
            mix={change({
              days: 7,
              filter: 'All',
              monthly: {},
              metric: query.metric,
              range: query.range,
            })}
          >
            Monthly
          </Button>
          {!monthly ? (
            <span className="text-sm text-slate-600">UTC · Includes today</span>
          ) : null}
        </div>
        {data.history && !month ? (
          trends(data.history, query, pending, navigate)
        ) : (
          <>
            {month && data.history
              ? monthHeading(data.history, month, query, pending, navigate)
              : null}
            {month?.trackedFrom === null ? null : overview(data)}
            {monthly ? null : jobFunnel(data)}
            <section className="space-y-4">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <h2 className="text-lg font-semibold">Activity log</h2>
                {showLog ? (
                  <div className="flex flex-wrap gap-2">
                    {(['All', 'Submissions', 'Failures'] as const).map((f) => (
                      <Button
                        key={f}
                        disabled={pending}
                        aria-pressed={filter === f}
                        variant={filter === f ? 'dark' : 'outline'}
                        mix={change({ ...context, filter: f })}
                      >
                        {f}
                      </Button>
                    ))}
                  </div>
                ) : null}
              </div>
              {month && data.history ? (
                <p className="text-sm text-slate-600">
                  {logNotice(month, data.history.now)}
                </p>
              ) : null}
              {showLog ? (
                <>
                  {visitor ? (
                    <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg bg-blue-50 p-3 text-sm">
                      <strong>Export history · {visitor}</strong>
                      <Button
                        variant="outline"
                        disabled={pending}
                        mix={change({ ...context, filter })}
                      >
                        Show all users
                      </Button>
                    </div>
                  ) : (
                    <p className="text-sm text-slate-600">
                      Select a user to see their exported versions and section
                      changes. Guests are grouped by browser tab.
                    </p>
                  )}
                  <div className="overflow-x-auto rounded-xl border">
                    <table className="w-full text-left text-sm tabular-nums">
                      <thead className="bg-slate-50 text-slate-600">
                        <tr>
                          {[
                            'Hour (UTC)',
                            'Activity',
                            'HTTP',
                            'Input',
                            'Output',
                            'Completion time',
                            'User',
                            'Version and changes',
                          ].map((label) => (
                            <th className="p-3" key={label}>
                              {label}
                            </th>
                          ))}
                        </tr>
                      </thead>
                      <tbody>
                        {data.events.map((row) => (
                          <tr className="border-t" key={row.id}>
                            <td className="p-3 whitespace-nowrap">
                              {hour(row.hour)}
                            </td>
                            <td className="p-3 font-medium">
                              {row.format
                                ? row.format.toUpperCase() + ' export'
                                : row.activity}
                            </td>
                            <td
                              className={
                                row.status >= 400
                                  ? 'p-3 font-semibold text-red-700'
                                  : 'p-3 text-emerald-800'
                              }
                            >
                              {row.status}
                            </td>
                            <td className="p-3">{count(row.input)}</td>
                            <td className="p-3">{count(row.output)}</td>
                            <td className="p-3 whitespace-nowrap">
                              {minutes(row.durationMinutes)}
                            </td>
                            <td className="p-3">
                              {row.visitor ? (
                                <button
                                  type="button"
                                  className="cursor-pointer font-mono text-blue-700 underline underline-offset-2"
                                  disabled={pending}
                                  mix={change({
                                    ...context,
                                    filter: 'Submissions',
                                    visitor: row.visitor,
                                  })}
                                >
                                  {row.visitor}
                                </button>
                              ) : (
                                '—'
                              )}
                            </td>
                            <td className="p-3">
                              {row.revision ? (
                                <>
                                  <strong>v{row.revision}</strong> ·{' '}
                                  {row.changes}
                                </>
                              ) : (
                                '—'
                              )}
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                    {!data.events.length ? (
                      <p className="p-5 text-center text-sm text-slate-600">
                        No matching activity.
                      </p>
                    ) : null}
                  </div>
                  <div className="flex justify-end gap-2">
                    {query.before ? (
                      <Button
                        variant="outline"
                        disabled={pending}
                        mix={change({ ...context, filter, visitor })}
                      >
                        Newest
                      </Button>
                    ) : null}
                    {before ? (
                      <Button
                        variant="outline"
                        disabled={pending}
                        mix={change({ ...context, filter, visitor, before })}
                      >
                        Older entries
                      </Button>
                    ) : null}
                  </div>
                  <p className="text-xs text-slate-600">
                    Each user’s first click on Export PDF or Export DOCX for a
                    distinct version counts once during retention. The first
                    format is shown. Completion time measures active minutes
                    from the first answer to the first Export click for a new
                    Resume, excluding idle breaks, hidden tabs, reopened saved
                    Resumes, and builds over 8 active hours. Hours are rounded
                    down. Log filters leave overall totals unchanged.
                  </p>
                </>
              ) : null}
            </section>
          </>
        )}
      </div>
    );
  };
}
