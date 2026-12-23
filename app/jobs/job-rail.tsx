import { type Handle, on } from 'remix/component';
import { SECTION_LABELS } from '../../shared/resumeDiff.ts';
import {
  COLORADO_AREAS,
  type ColoradoArea,
  type JobSearchResponse,
  TARGET_ROLE_MAX_LENGTH,
  WORK_MODES,
} from '../../shared/schemas/jobs.ts';
import { searchJobs } from '../api.ts';
import { Alert } from '../ui/alert.tsx';
import { Button } from '../ui/button.tsx';
import { classes } from '../ui/classes.ts';
import { Spinner } from '../ui/spinner.tsx';
import type { User } from '../user.ts';
import { AREA_LABELS, WORK_MODE_LABELS } from './labels.ts';
import { MatchedOpenings } from './matched-openings.tsx';
import {
  type BuiltJobSearch,
  buildJobSearch,
  type JobSearchPreferences,
  MATCH_SECTIONS,
  type MatchSection,
  matchableSections,
} from './request.ts';

type Search =
  | { state: 'idle' | 'searching' | 'failed' }
  | { state: 'done'; response: JobSearchResponse };

const panelClass = 'rounded-xl border border-slate-200 bg-white p-6';
const legendClass = 'block text-sm font-medium text-gray-700';
const controlClass =
  'mt-1 block w-full rounded-md border border-slate-300 bg-white px-3 py-2 text-base text-slate-900 shadow-xs';

function roleExample({ experience = [] }: User) {
  const titled = experience.filter(({ jobTitle }) => jobTitle.trim());
  const job =
    titled.find(({ currentlyEmployed }) => currentlyEmployed) ?? titled[0];
  return `e.g. ${job?.jobTitle.trim() ?? 'Office Assistant'}`;
}

function searchGuidance(built: BuiltJobSearch) {
  if (built.ok) return undefined;
  return built.overLimit
    ? `Your ${SECTION_LABELS[built.overLimit]} is too long to search with. Shorten it, or turn it off here.`
    : 'Select at least one Section to search.';
}

export function JobRail(handle: Handle<{ user: User }>) {
  let preferences: JobSearchPreferences = {
    area: 'all-colorado',
    workMode: 'any',
    targetRole: '',
  };
  let excluded: readonly MatchSection[] = [];
  let search: Search = { state: 'idle' };

  function prefer(change: Partial<JobSearchPreferences>) {
    preferences = { ...preferences, ...change };
    void handle.update();
  }
  function toggle(section: MatchSection) {
    excluded = excluded.includes(section)
      ? excluded.filter((other) => other !== section)
      : [...excluded, section];
    void handle.update();
  }
  const isIncluded = (section: MatchSection) => !excluded.includes(section);
  const build = () =>
    buildJobSearch(
      handle.props.user,
      preferences,
      matchableSections(handle.props.user).filter(isIncluded),
    );

  async function runSearch() {
    const built = build();
    if (search.state === 'searching' || !built.ok) return;
    search = { state: 'searching' };
    void handle.update();
    const result = await searchJobs(built.request, handle.signal);
    if (handle.signal.aborted) return;
    search = result.ok
      ? { state: 'done', response: result.value }
      : { state: 'failed' };
    void handle.update();
  }

  return () => {
    const { user } = handle.props;
    const available = matchableSections(user);
    const guidance = searchGuidance(build());
    const searching = search.state === 'searching';
    const areaId = `${handle.id}-area`;
    const roleId = `${handle.id}-role`;
    const guidanceId = `${handle.id}-guidance`;
    return (
      <section aria-label="Colorado job matching" className="space-y-4">
        <form
          novalidate
          className="space-y-4 rounded-xl border border-slate-200 bg-slate-50 p-5"
          mix={on<HTMLFormElement>('submit', (event) => {
            event.preventDefault();
            void runSearch();
          })}
        >
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
            <div>
              <label htmlFor={areaId} className={legendClass}>
                Colorado area
              </label>
              <select
                id={areaId}
                className={controlClass}
                mix={on('change', (event) =>
                  prefer({ area: event.currentTarget.value as ColoradoArea }),
                )}
              >
                {COLORADO_AREAS.map((area) => (
                  <option
                    key={area}
                    value={area}
                    selected={preferences.area === area}
                  >
                    {AREA_LABELS[area]}
                  </option>
                ))}
              </select>
            </div>
            <div>
              <label htmlFor={roleId} className={legendClass}>
                Role focus (optional)
              </label>
              <input
                id={roleId}
                type="text"
                autoComplete="off"
                maxLength={TARGET_ROLE_MAX_LENGTH}
                value={preferences.targetRole}
                placeholder={roleExample(user)}
                className={controlClass}
                mix={on('input', (event) =>
                  prefer({ targetRole: event.currentTarget.value }),
                )}
              />
            </div>
          </div>
          <fieldset>
            <legend className={legendClass}>Work arrangement</legend>
            <div className="mt-1 grid grid-cols-4 gap-1 rounded-lg bg-slate-200 p-1">
              {WORK_MODES.map((workMode) => {
                const active = preferences.workMode === workMode;
                return (
                  <button
                    key={workMode}
                    type="button"
                    aria-pressed={active}
                    className={classes(
                      'cursor-pointer rounded-md px-2 py-1.5 text-sm font-medium',
                      active
                        ? 'bg-white text-slate-900 shadow-xs'
                        : 'text-slate-700 hover:text-slate-950',
                    )}
                    mix={on('click', () => prefer({ workMode }))}
                  >
                    {WORK_MODE_LABELS[workMode]}
                  </button>
                );
              })}
            </div>
          </fieldset>
          <fieldset>
            <legend className={legendClass}>Match using</legend>
            <div className="mt-1 flex flex-wrap gap-2">
              {MATCH_SECTIONS.map((section) => {
                const submitted = available.includes(section);
                const included = submitted && isIncluded(section);
                return (
                  <button
                    key={section}
                    type="button"
                    aria-pressed={included}
                    disabled={!submitted}
                    title={submitted ? undefined : 'Not in your Resume yet'}
                    className={classes(
                      'cursor-pointer rounded-full border px-3 py-1 text-sm font-medium disabled:cursor-not-allowed disabled:opacity-50',
                      included
                        ? 'border-blue-200 bg-blue-50 text-blue-800'
                        : 'border-slate-300 bg-white text-slate-600',
                    )}
                    mix={on('click', () => toggle(section))}
                  >
                    <span aria-hidden="true">{included ? '✓ ' : '+ '}</span>
                    {SECTION_LABELS[section]}
                  </button>
                );
              })}
            </div>
          </fieldset>
          <div className="flex flex-wrap items-center gap-3">
            <Button
              type="submit"
              disabled={searching || guidance !== undefined}
              aria-describedby={guidance ? guidanceId : undefined}
            >
              {searching ? 'Searching…' : 'Find matching jobs'}
            </Button>
            <p id={guidanceId} role="status" className="text-sm text-rose-700">
              {guidance}
            </p>
          </div>
        </form>
        {searching ? (
          <div className={panelClass}>
            <Spinner label="Matching Colorado jobs to your Resume…" />
          </div>
        ) : null}
        {search.state === 'failed' ? (
          <Alert tone="error">
            The job search didn't work. Please try again.
          </Alert>
        ) : null}
        {search.state === 'done' ? (
          <MatchedOpenings response={search.response} />
        ) : null}
      </section>
    );
  };
}
