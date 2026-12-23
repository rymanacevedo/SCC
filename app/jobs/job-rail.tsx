import { type Handle, on } from 'remix/component';
import { SECTION_LABELS } from '../../shared/resumeDiff.ts';
import {
  COLORADO_AREAS,
  type ColoradoArea,
  type JobSearchRequest,
  type JobSearchResponse,
  type MatchedOpening,
  TARGET_ROLE_MAX_LENGTH,
  WORK_MODES,
} from '../../shared/schemas/jobs.ts';
import { searchJobs } from '../api.ts';
import { Button } from '../ui/button.tsx';
import { Chip } from '../ui/chip.tsx';
import { classes } from '../ui/classes.ts';
import { Spinner } from '../ui/spinner.tsx';
import type { User } from '../user.ts';
import { EmptyMatches } from './empty-matches.tsx';
import { FailedSearch } from './failed-search.tsx';
import { type JobSearchFailure, jobSearchFailure } from './failure.ts';
import { FairChanceBoards } from './fair-chance-boards.tsx';
import { countJobFunnel } from './funnel.ts';
import { AREA_LABELS, WORK_MODE_LABELS } from './labels.ts';
import {
  EarlierSavedOpenings,
  MatchedOpenings,
  type Shortlist,
} from './matched-openings.tsx';
import {
  type BuiltJobSearch,
  buildJobSearch,
  type JobSearchPreferences,
  MATCH_SECTIONS,
  type MatchSection,
  matchableSections,
  suggestedRole,
} from './request.ts';

type Search =
  | { state: 'idle' }
  | { state: 'searching'; request: JobSearchRequest }
  | { state: 'failed'; request: JobSearchRequest; failure: JobSearchFailure }
  | { state: 'done'; request: JobSearchRequest; response: JobSearchResponse };

const panelClass = 'rounded-xl border border-slate-200 bg-white p-6';
const legendClass = 'block text-sm font-medium text-gray-700';
const controlClass =
  'mt-1 block w-full rounded-md border border-slate-300 bg-white px-3 py-2 text-base text-slate-900 shadow-xs';

function searchGuidance(built: BuiltJobSearch) {
  if (built.ok) return undefined;
  return built.overLimit
    ? `Your ${SECTION_LABELS[built.overLimit]} is too long to search with. Shorten it, or turn it off here.`
    : 'Select at least one Section to search.';
}

export function JobRail(handle: Handle<{ user: User }>) {
  let preferences: Omit<JobSearchPreferences, 'targetRole'> = {
    area: 'all-colorado',
    workMode: 'any',
  };
  let typedRole: string | undefined;
  let excluded: readonly MatchSection[] = [];
  let search: Search = { state: 'idle' };
  let sending: AbortController | undefined;
  let shortlist: Shortlist = new Map();

  function prefer({ targetRole, ...change }: Partial<JobSearchPreferences>) {
    preferences = { ...preferences, ...change };
    typedRole = targetRole ?? typedRole;
    void handle.update();
  }
  function toggle(section: MatchSection) {
    excluded = excluded.includes(section)
      ? excluded.filter((other) => other !== section)
      : [...excluded, section];
    void handle.update();
  }
  function toggleSaved(opening: MatchedOpening) {
    const next = new Map(shortlist);
    if (!next.delete(opening.id)) {
      const attributions =
        search.state === 'done' ? search.response.attributions : [];
      next.set(opening.id, {
        opening,
        attribution: attributions.find(
          ({ provider }) => provider === opening.provider,
        ),
      });
      countJobFunnel({
        event: 'shortlist_save',
        fitLevel: opening.match.fitLevel,
      });
    }
    shortlist = next;
    void handle.update();
  }
  const isIncluded = (section: MatchSection) => !excluded.includes(section);
  const includedSections = () =>
    matchableSections(handle.props.user).filter(isIncluded);
  const currentRole = () =>
    typedRole ?? suggestedRole(handle.props.user, includedSections());
  const build = () =>
    buildJobSearch(
      handle.props.user,
      { ...preferences, targetRole: currentRole() },
      includedSections(),
    );

  /** The failed search's preferences with the Sections selected now (#422). */
  const buildRetry = ({ area, workMode, targetRole = '' }: JobSearchRequest) =>
    buildJobSearch(
      handle.props.user,
      { area, workMode, targetRole },
      includedSections(),
    );

  const isSameSearch = (one: JobSearchRequest, other: JobSearchRequest) =>
    JSON.stringify(one) === JSON.stringify(other);
  const isInFlight = (request: JobSearchRequest) =>
    search.state === 'searching' && isSameSearch(request, search.request);

  function searchFromForm() {
    const built = build();
    if (built.ok) void runSearch(built.request);
  }
  async function runSearch(request: JobSearchRequest) {
    if (isInFlight(request)) return;
    sending?.abort();
    sending = new AbortController();
    const signal = AbortSignal.any([handle.signal, sending.signal]);
    search = { state: 'searching', request };
    void handle.update();
    const result = await searchJobs(request, signal);
    if (signal.aborted) return;
    search = result.ok
      ? { state: 'done', request, response: result.value }
      : { state: 'failed', request, failure: jobSearchFailure(result) };
    void handle.update();
  }
  function retrySearch() {
    if (search.state !== 'failed') return;
    const retry = buildRetry(search.request);
    if (retry.ok) void runSearch(retry.request);
  }
  function widenSearch() {
    prefer({ workMode: 'any', targetRole: '' });
    searchFromForm();
  }

  return () => {
    const { user } = handle.props;
    const available = matchableSections(user);
    const targetRole = currentRole();
    const built = build();
    const guidance = searchGuidance(built);
    const blocked = guidance !== undefined;
    const inFlight = built.ok && isInFlight(built.request);
    const failed = search.state === 'failed' ? search : undefined;
    const retry = failed && buildRetry(failed.request);
    const headingId = `${handle.id}-heading`;
    const areaId = `${handle.id}-area`;
    const roleId = `${handle.id}-role`;
    const roleHelpId = `${handle.id}-role-help`;
    const guidanceId = `${handle.id}-guidance`;
    return (
      <section aria-labelledby={headingId} className="space-y-4">
        <div className="flex min-h-7 items-center justify-between gap-3">
          <h2 id={headingId} className="text-lg font-semibold text-slate-900">
            Colorado job matching
          </h2>
          <span role="status">
            {shortlist.size ? <Chip>{shortlist.size} saved</Chip> : null}
          </span>
        </div>
        <form
          novalidate
          className="space-y-4 rounded-xl border border-slate-200 bg-slate-50 p-5"
          mix={on<HTMLFormElement>('submit', (event) => {
            event.preventDefault();
            searchFromForm();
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
                value={targetRole}
                placeholder="e.g. Office Assistant"
                aria-describedby={roleHelpId}
                className={controlClass}
                mix={on('input', (event) =>
                  prefer({ targetRole: event.currentTarget.value }),
                )}
              />
              <p id={roleHelpId} className="mt-1 text-sm text-slate-600">
                We send this to job boards as your search term. Leave it blank
                to search all jobs.
              </p>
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
              disabled={inFlight || blocked}
              aria-describedby={guidance ? guidanceId : undefined}
            >
              {inFlight ? 'Searching…' : 'Find matching jobs'}
            </Button>
            <p id={guidanceId} role="status" className="text-sm text-rose-700">
              {guidance}
            </p>
          </div>
        </form>
        {search.state === 'searching' ? (
          <div className={panelClass}>
            <Spinner label="Matching Colorado jobs to your Resume…" />
          </div>
        ) : null}
        {failed && retry ? (
          <FailedSearch
            failure={failed.failure}
            retry={retry.ok ? retry.request : undefined}
            unchanged={
              retry.ok &&
              built.ok &&
              isSameSearch(retry.request, failed.request) &&
              isSameSearch(retry.request, built.request)
            }
            guidance={searchGuidance(retry)}
            onRetry={retrySearch}
          />
        ) : null}
        {search.state === 'done' ? (
          <MatchedOpenings
            response={search.response}
            shortlist={shortlist}
            onSave={toggleSaved}
            emptyState={
              <EmptyMatches
                request={search.request}
                disabled={blocked}
                onWiden={widenSearch}
              />
            }
          />
        ) : null}
        <EarlierSavedOpenings
          results={search.state === 'done' ? search.response.results : []}
          shortlist={shortlist}
          onSave={toggleSaved}
        />
        <FairChanceBoards />
      </section>
    );
  };
}
