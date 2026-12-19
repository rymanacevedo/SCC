// Three variants of resume-based job research, switchable via ?variant=, on the existing /resume route.
// THROWAWAY PROTOTYPE CODE FOR ISSUE #273 — stubbed search results, in-memory state only.

import { type Handle, on } from 'remix/component';
import { hrefWithReturn, stepPath } from '../steps.ts';
import { Alert } from '../ui/alert.tsx';
import { Button } from '../ui/button.tsx';
import { cardClass } from '../ui/card.tsx';
import { Chip } from '../ui/chip.tsx';
import { PageHeading } from '../ui/heading.tsx';
import { TextLink } from '../ui/link.tsx';
import { Spinner } from '../ui/spinner.tsx';
import type { User } from '../user.ts';
import {
  buildResumeResearchProfile,
  COLORADO_AREAS,
  defaultPreferences,
  defaultSharedFields,
  describeSharedPayload,
  generateStubJobMatches,
  type JobMatch,
  type JobSearchPreferences,
  type ResearchOutcomeMode,
  type ResearchPhase,
  type SharedResumeFields,
  type WorkModePreference,
  workModeLabel,
} from './job-research-prototype-data.ts';
import { PrototypeStateBar } from './job-research-prototype-state-bar.tsx';
import type { Outline } from './outline.ts';
import { Preview } from './preview.tsx';

export interface ResumeVariantProps {
  outline: Outline;
  user: User;
  usingSampleUser: boolean;
  exportPending: boolean;
  exportError: string;
  pageError?: string;
  onExport: (format: 'pdf' | 'docx') => void;
}

const sectionEditPaths = {
  experience: stepPath('experience-summary'),
  education: stepPath('education-summary'),
  skills: stepPath('skills'),
  summary: stepPath('summary'),
} as const;

const workModeOptions: { value: WorkModePreference; label: string }[] = [
  { value: 'any', label: 'Any' },
  { value: 'remote', label: 'Remote' },
  { value: 'hybrid', label: 'Hybrid' },
  { value: 'onsite', label: 'On-site' },
];

function fitBadgeClass(fit: JobMatch['fitLevel']): string {
  switch (fit) {
    case 'Strong fit':
      return 'bg-emerald-50 text-emerald-800 ring-1 ring-emerald-200';
    case 'Good fit':
      return 'bg-blue-50 text-blue-800 ring-1 ring-blue-200';
    case 'Stretch fit':
      return 'bg-amber-50 text-amber-900 ring-1 ring-amber-200';
  }
}

function workModeBadgeClass(mode: JobMatch['workMode']): string {
  switch (mode) {
    case 'Remote':
      return 'bg-indigo-50 text-indigo-800';
    case 'Hybrid':
      return 'bg-slate-100 text-slate-800';
    case 'On-site':
      return 'bg-stone-100 text-stone-800';
  }
}

function createResearchController(
  handle: Handle<ResumeVariantProps>,
  onPhaseChange?: (phase: ResearchPhase, results: JobMatch[]) => void,
) {
  let profile = buildResumeResearchProfile(handle.props.user);
  let preferences: JobSearchPreferences = defaultPreferences(profile);
  let shared: SharedResumeFields = defaultSharedFields();
  let consented = false;
  let outcomeMode: ResearchOutcomeMode = 'matches';
  let phase: ResearchPhase = 'idle';
  let results: JobMatch[] = [];
  const shortlisted = new Set<string>();
  let timer: ReturnType<typeof setTimeout> | undefined;

  handle.signal.addEventListener('abort', () => {
    if (timer !== undefined) clearTimeout(timer);
  });

  function cancelPending() {
    if (timer !== undefined) {
      clearTimeout(timer);
      timer = undefined;
    }
  }

  function runSearch(delayMs = 550) {
    cancelPending();
    profile = buildResumeResearchProfile(handle.props.user);
    consented = true;
    phase = 'searching';
    onPhaseChange?.(phase, results);
    void handle.update();

    timer = setTimeout(() => {
      timer = undefined;
      if (handle.signal.aborted) return;
      if (outcomeMode === 'source-unavailable') {
        results = [];
        phase = 'error';
      } else if (outcomeMode === 'no-results') {
        results = [];
        phase = 'empty';
      } else {
        const next = generateStubJobMatches(profile, preferences);
        results = next;
        phase = next.length ? 'results' : 'empty';
      }
      onPhaseChange?.(phase, results);
      void handle.update();
    }, delayMs);
  }

  function setOutcomeMode(mode: ResearchOutcomeMode) {
    outcomeMode = mode;
    if (phase === 'results' || phase === 'empty' || phase === 'error') {
      runSearch(220);
    } else {
      void handle.update();
    }
  }

  function resetAll() {
    cancelPending();
    profile = buildResumeResearchProfile(handle.props.user);
    preferences = defaultPreferences(profile);
    shared = defaultSharedFields();
    consented = false;
    outcomeMode = 'matches';
    phase = 'idle';
    results = [];
    shortlisted.clear();
    onPhaseChange?.(phase, results);
    void handle.update();
  }

  function toggleShortlist(id: string) {
    if (shortlisted.has(id)) shortlisted.delete(id);
    else shortlisted.add(id);
    void handle.update();
  }

  function widenPreferencesAndRetry() {
    preferences = {
      ...preferences,
      workMode: 'any',
      targetRole: '',
      radiusMiles: 'any',
    };
    if (outcomeMode === 'no-results') outcomeMode = 'matches';
    runSearch(350);
  }

  function hasAnySharedField(): boolean {
    return Object.values(shared).some(Boolean);
  }

  return {
    get profile() {
      profile = buildResumeResearchProfile(handle.props.user);
      return profile;
    },
    get preferences() {
      return preferences;
    },
    setPreferences(patch: Partial<JobSearchPreferences>) {
      preferences = { ...preferences, ...patch };
      void handle.update();
    },
    get shared() {
      return shared;
    },
    toggleShared(key: keyof SharedResumeFields) {
      shared = { ...shared, [key]: !shared[key] };
      void handle.update();
    },
    get consented() {
      return consented;
    },
    setConsented(value: boolean) {
      consented = value;
      void handle.update();
    },
    get outcomeMode() {
      return outcomeMode;
    },
    get phase() {
      return phase;
    },
    setPhase(next: ResearchPhase) {
      cancelPending();
      phase = next;
      onPhaseChange?.(phase, results);
      void handle.update();
    },
    get results() {
      return results;
    },
    get shortlisted() {
      return shortlisted;
    },
    runSearch,
    setOutcomeMode,
    resetAll,
    toggleShortlist,
    widenPreferencesAndRetry,
    hasAnySharedField,
  };
}

// ---------------------------------------------------------------------------
// VARIANT A — Split Workbench
// Persistent side-by-side layout: live Resume Preview on the left, compact
// Colorado Job Research rail with expandable match rows on the right.
// ---------------------------------------------------------------------------

export function VariantA(handle: Handle<ResumeVariantProps>) {
  let expandedId: string | null = null;

  const research = createResearchController(handle, (phase, results) => {
    if (phase === 'results') {
      expandedId = results[0]?.id ?? null;
    } else if (phase !== 'searching') {
      expandedId = null;
    }
  });

  return () => {
    const {
      outline,
      usingSampleUser,
      exportPending,
      exportError,
      pageError,
      onExport,
    } = handle.props;
    const disabled = exportPending || !outline.length;
    const profile = research.profile;

    return (
      <div className="mx-auto max-w-7xl pb-16">
        <PrototypeStateBar
          variantLabel="A — Split Workbench (Colorado)"
          usingSampleUser={usingSampleUser}
          phase={research.phase}
          outcomeMode={research.outcomeMode}
          preferences={research.preferences}
          shared={research.shared}
          consented={research.consented}
          resultCount={research.results.length}
          shortlistedCount={research.shortlisted.size}
          onOutcomeMode={(mode) => research.setOutcomeMode(mode)}
          onQuickReset={() => {
            expandedId = null;
            research.resetAll();
          }}
        />

        <div className="mb-6 flex flex-col gap-4 border-b border-slate-200 pb-5 sm:flex-row sm:items-end sm:justify-between">
          <div>
            <h1 className="text-2xl font-bold text-gray-900">
              Preview &amp; Matching Colorado Jobs
            </h1>
            <p className="mt-1 text-sm text-gray-600">
              Review your Resume on the left while exploring grounded Colorado
              job openings alongside it.
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-3">
            <Button
              disabled={disabled}
              mix={on('click', () => onExport('pdf'))}
            >
              Export PDF
            </Button>
            <Button
              disabled={disabled}
              mix={on('click', () => onExport('docx'))}
            >
              Export DOCX
            </Button>
          </div>
        </div>

        {exportPending ? (
          <p role="status" aria-live="polite" className="mb-4 text-sm">
            Creating Export…
          </p>
        ) : null}
        {exportError || pageError ? (
          <div className="mb-4">
            <Alert tone="error">{exportError || pageError}</Alert>
          </div>
        ) : null}

        <div className="grid grid-cols-1 items-start gap-8 lg:grid-cols-[minmax(0,1fr)_minmax(0,1.05fr)]">
          {/* Left column: Read-only Resume Preview */}
          <section aria-label="Resume column">
            <div className="mb-2 flex items-center justify-between text-xs font-medium tracking-wide text-slate-500 uppercase">
              <span>Your Resume</span>
              <span>
                {usingSampleUser
                  ? 'Sample Resume loaded for prototype'
                  : 'Live from your builder answers'}
              </span>
            </div>
            <div className={cardClass('outlined', 'bg-white p-6 sm:p-8')}>
              <Preview outline={outline} />
            </div>
          </section>

          {/* Right column: Persistent Colorado Job Research Workbench */}
          <section
            aria-label="Colorado job research workbench"
            className="space-y-4 lg:sticky lg:top-6"
          >
            <div className="rounded-xl border border-slate-200 bg-slate-50/80 p-5">
              <div className="flex items-start justify-between gap-3">
                <div>
                  <div className="flex items-center gap-2">
                    <h2 className="text-lg font-semibold text-slate-900">
                      Colorado Job Research
                    </h2>
                    <span className="rounded-full bg-slate-200 px-2 py-0.5 text-[11px] font-semibold text-slate-700">
                      Colorado only
                    </span>
                  </div>
                  <p className="mt-0.5 text-sm text-slate-600">
                    Matches your completed resume against current Colorado
                    openings without re-typing.
                  </p>
                </div>
                {research.shortlisted.size > 0 ? (
                  <span className="rounded-full bg-blue-100 px-2.5 py-1 text-xs font-semibold text-blue-800">
                    {research.shortlisted.size} saved
                  </span>
                ) : null}
              </div>

              {/* Compact inline Colorado preferences */}
              <div className="mt-4 grid grid-cols-1 gap-3 sm:grid-cols-2">
                <div>
                  <label
                    htmlFor="va-location"
                    className="block text-xs font-medium text-slate-700"
                  >
                    Colorado area
                  </label>
                  <select
                    id="va-location"
                    className="mt-1 block w-full rounded-md border border-slate-300 bg-white px-3 py-2 text-sm text-slate-900 shadow-xs focus:border-blue-500 focus:outline-none"
                    mix={on('change', (event) =>
                      research.setPreferences({
                        location: (event.currentTarget as HTMLSelectElement)
                          .value,
                      }),
                    )}
                  >
                    {COLORADO_AREAS.map((area) => (
                      <option
                        key={area}
                        value={area}
                        selected={research.preferences.location === area}
                      >
                        {area}
                      </option>
                    ))}
                  </select>
                </div>
                <div>
                  <label
                    htmlFor="va-role"
                    className="block text-xs font-medium text-slate-700"
                  >
                    Optional role focus
                  </label>
                  <input
                    id="va-role"
                    type="text"
                    value={research.preferences.targetRole}
                    placeholder={`e.g. ${profile.primaryRole}`}
                    className="mt-1 block w-full rounded-md border border-slate-300 bg-white px-3 py-2 text-sm text-slate-900 shadow-xs focus:border-blue-500 focus:outline-none"
                    mix={on('input', (event) =>
                      research.setPreferences({
                        targetRole: (event.currentTarget as HTMLInputElement)
                          .value,
                      }),
                    )}
                  />
                </div>
              </div>

              {/* Work mode segmented toggle */}
              <div className="mt-3">
                <span className="block text-xs font-medium text-slate-700">
                  Work arrangement
                </span>
                <div className="mt-1 grid grid-cols-4 gap-1 rounded-lg bg-slate-200/80 p-1">
                  {workModeOptions.map((option) => {
                    const active =
                      research.preferences.workMode === option.value;
                    return (
                      <button
                        key={option.value}
                        type="button"
                        className={
                          active
                            ? 'cursor-pointer rounded-md bg-white px-2 py-1.5 text-xs font-semibold text-slate-900 shadow-xs'
                            : 'cursor-pointer rounded-md px-2 py-1.5 text-xs font-medium text-slate-600 hover:text-slate-900'
                        }
                        mix={on('click', () =>
                          research.setPreferences({ workMode: option.value }),
                        )}
                      >
                        {option.label}
                      </button>
                    );
                  })}
                </div>
              </div>

              {/* Compact resume sections used for matching */}
              <div className="mt-4">
                <span className="block text-xs font-medium text-slate-700">
                  Match using
                </span>
                <div className="mt-1.5 flex flex-wrap gap-2">
                  {(
                    [
                      ['experience', 'Experience'],
                      ['skills', 'Skills'],
                      ['education', 'Education'],
                      ['summary', 'Summary'],
                    ] as const
                  ).map(([key, label]) => {
                    const enabled = research.shared[key];
                    return (
                      <button
                        key={key}
                        type="button"
                        className={
                          enabled
                            ? 'cursor-pointer rounded-full border border-blue-200 bg-blue-50 px-2.5 py-1 text-xs font-medium text-blue-800'
                            : 'cursor-pointer rounded-full border border-slate-200 bg-white px-2.5 py-1 text-xs text-slate-500 line-through'
                        }
                        mix={on('click', () => research.toggleShared(key))}
                      >
                        {enabled ? '✓ ' : '+ '}
                        {label}
                      </button>
                    );
                  })}
                </div>
              </div>

              <div className="mt-4 flex items-center justify-between gap-3">
                <Button
                  disabled={
                    research.phase === 'searching' ||
                    !research.hasAnySharedField()
                  }
                  mix={on('click', () => research.runSearch())}
                >
                  {research.phase === 'searching'
                    ? 'Researching Colorado openings…'
                    : research.phase === 'results'
                      ? 'Refresh matches'
                      : 'Find matching Colorado jobs'}
                </Button>
                {!research.hasAnySharedField() ? (
                  <span className="text-xs text-rose-700">
                    Select at least one resume section to search.
                  </span>
                ) : (
                  <span className="text-xs text-slate-500">
                    Grounded Colorado sources · stubbed data
                  </span>
                )}
              </div>
            </div>

            {/* Results / States area */}
            {research.phase === 'idle' ? (
              <div className="rounded-xl border border-dashed border-slate-300 bg-white p-6 text-sm text-slate-600">
                <p className="font-medium text-slate-900">
                  Ready to search Colorado roles against your resume
                </p>
                <p className="mt-1">
                  Pick a Colorado area and work preference above, then click{' '}
                  <strong>Find matching Colorado jobs</strong>. Each result will
                  explain which parts of your resume match and flag any
                  qualification gaps so you can edit your resume right next
                  door.
                </p>
              </div>
            ) : null}

            {research.phase === 'searching' ? (
              <div className="rounded-xl border border-slate-200 bg-white p-6">
                <Spinner label="Checking live job sources against your resume…" />
              </div>
            ) : null}

            {research.phase === 'empty' ? (
              <div className="rounded-xl border border-slate-200 bg-white p-6">
                <h3 className="text-base font-semibold text-slate-900">
                  No grounded openings matched those filters
                </h3>
                <p className="mt-1 text-sm text-slate-600">
                  We didn’t find active listings matching{' '}
                  <strong>
                    {research.preferences.location || 'your area'}
                  </strong>{' '}
                  with{' '}
                  <strong>
                    {workModeLabel(research.preferences.workMode)}
                  </strong>
                  {research.preferences.targetRole
                    ? ` for "${research.preferences.targetRole}"`
                    : ''}
                  . We won’t invent listings when none are verified.
                </p>
                <div className="mt-4 flex flex-wrap gap-2">
                  <Button
                    variant="outline"
                    mix={on('click', () => research.widenPreferencesAndRetry())}
                  >
                    Include remote, hybrid, and on-site
                  </Button>
                </div>
              </div>
            ) : null}

            {research.phase === 'error' ? (
              <div className="space-y-3 rounded-xl border border-rose-200 bg-white p-5">
                <Alert tone="error" title="Job sources temporarily unavailable">
                  We couldn’t reach external job sources right now. Your resume
                  and PDF/DOCX exports are unaffected.
                </Alert>
                <div className="flex gap-2">
                  <Button
                    variant="outline"
                    mix={on('click', () => {
                      research.setOutcomeMode('matches');
                    })}
                  >
                    Retry search
                  </Button>
                </div>
              </div>
            ) : null}

            {research.phase === 'results' ? (
              <div className="overflow-hidden rounded-xl border border-slate-200 bg-white">
                <div className="flex items-center justify-between border-b border-slate-200 bg-slate-50 px-4 py-2.5 text-xs text-slate-600">
                  <span>
                    <strong className="text-slate-900">
                      {research.results.length} matching openings
                    </strong>{' '}
                    · Click a row to compare against your resume
                  </span>
                </div>
                <div className="divide-y divide-slate-200">
                  {research.results.map((job) => {
                    const isOpen = expandedId === job.id;
                    const saved = research.shortlisted.has(job.id);
                    return (
                      <div key={job.id} className="bg-white">
                        <button
                          type="button"
                          aria-expanded={isOpen}
                          className="flex w-full cursor-pointer items-start justify-between gap-3 px-4 py-3.5 text-left transition-colors hover:bg-slate-50"
                          mix={on('click', () => {
                            expandedId = isOpen ? null : job.id;
                            void handle.update();
                          })}
                        >
                          <div className="min-w-0 flex-1">
                            <div className="flex flex-wrap items-center gap-2">
                              <span className="font-semibold text-slate-900">
                                {job.title}
                              </span>
                              <span
                                className={`rounded-full px-2 py-0.5 text-xs font-medium ${fitBadgeClass(job.fitLevel)}`}
                              >
                                {job.fitLevel}
                              </span>
                            </div>
                            <p className="mt-0.5 text-sm text-slate-600">
                              {job.employer} · {job.location}
                            </p>
                            <div className="mt-1.5 flex flex-wrap items-center gap-2 text-xs text-slate-500">
                              <span
                                className={`rounded px-1.5 py-0.5 font-medium ${workModeBadgeClass(job.workMode)}`}
                              >
                                {job.workMode}
                              </span>
                              <span>{job.source}</span>
                              <span>·</span>
                              <span>{job.checkedAt}</span>
                              {job.qualificationGaps.length > 0 ? (
                                <span className="font-medium text-amber-800">
                                  · {job.qualificationGaps.length} gap
                                  {job.qualificationGaps.length > 1
                                    ? 's'
                                    : ''}{' '}
                                  noted
                                </span>
                              ) : (
                                <span className="font-medium text-emerald-700">
                                  · No major gaps
                                </span>
                              )}
                            </div>
                          </div>
                          <span className="mt-1 text-xs font-medium text-slate-400">
                            {isOpen ? '▲' : '▼'}
                          </span>
                        </button>

                        {isOpen ? (
                          <div className="space-y-3 border-t border-slate-100 bg-slate-50/70 px-4 py-4 text-sm">
                            <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-slate-600">
                              <span className="font-medium text-slate-800">
                                {job.compensation}
                              </span>
                              <span>{job.sourceNote}</span>
                            </div>

                            <div>
                              <h3 className="text-xs font-semibold tracking-wide text-slate-700 uppercase">
                                Why this fits your resume
                              </h3>
                              <p className="mt-1 text-slate-700">
                                {job.whyItFits}
                              </p>
                              <div className="mt-2 flex flex-wrap gap-1.5">
                                {job.matchedSkills.map((skill) => (
                                  <Chip key={skill}>{skill}</Chip>
                                ))}
                              </div>
                            </div>

                            {job.qualificationGaps.length > 0 ? (
                              <div className="rounded-md border border-amber-200 bg-amber-50/80 p-3">
                                <div className="flex items-center justify-between gap-2">
                                  <h3 className="text-xs font-semibold tracking-wide text-amber-900 uppercase">
                                    Qualification gaps to keep in mind
                                  </h3>
                                  {job.gapActionSection ? (
                                    <TextLink
                                      href={hrefWithReturn(
                                        sectionEditPaths[job.gapActionSection],
                                        stepPath('resume'),
                                      )}
                                      className="text-xs font-medium"
                                    >
                                      Edit {job.gapActionSection} on Resume →
                                    </TextLink>
                                  ) : null}
                                </div>
                                <ul className="mt-1.5 list-disc space-y-1 pl-4 text-xs text-amber-950">
                                  {job.qualificationGaps.map((gap) => (
                                    <li key={gap}>{gap}</li>
                                  ))}
                                </ul>
                              </div>
                            ) : (
                              <p className="text-xs font-medium text-emerald-800">
                                No obvious qualification gaps detected against
                                your resume.
                              </p>
                            )}

                            <div className="flex flex-wrap items-center justify-between gap-3 pt-1">
                              <a
                                href={job.sourceUrl}
                                target="_blank"
                                rel="noreferrer"
                                className="inline-flex items-center rounded-md bg-blue-600 px-3.5 py-2 text-xs font-semibold text-white hover:bg-blue-700"
                              >
                                Open listing on {job.source} ↗
                              </a>
                              <button
                                type="button"
                                className={
                                  saved
                                    ? 'cursor-pointer rounded-md border border-blue-300 bg-blue-50 px-3 py-1.5 text-xs font-medium text-blue-800'
                                    : 'cursor-pointer rounded-md border border-slate-300 bg-white px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50'
                                }
                                mix={on('click', () =>
                                  research.toggleShortlist(job.id),
                                )}
                              >
                                {saved ? '★ Saved' : '☆ Save job'}
                              </button>
                            </div>
                          </div>
                        ) : null}
                      </div>
                    );
                  })}
                </div>
              </div>
            ) : null}
          </section>
        </div>
      </div>
    );
  };
}
VariantA.displayName = 'Split Workbench';

// ---------------------------------------------------------------------------
// VARIANT B — Guided Stepper
// Keeps /resume as a calm single-column Preview with a prominent next-step CTA
// that opens a focused 3-step SCC-style guided flow (Preferences & Privacy ->
// Researching -> One-at-a-time Job Spotlight).
// ---------------------------------------------------------------------------

export function VariantB(handle: Handle<ResumeVariantProps>) {
  let mode: 'preview' | 'guided' = 'preview';
  let activeIndex = 0;

  const research = createResearchController(handle, (phase) => {
    if (phase === 'results') {
      activeIndex = 0;
    }
  });

  function currentStep(): 1 | 2 | 3 {
    if (research.phase === 'searching') return 2;
    if (
      research.phase === 'results' ||
      research.phase === 'empty' ||
      research.phase === 'error'
    ) {
      return 3;
    }
    return 1;
  }

  return () => {
    const {
      outline,
      usingSampleUser,
      exportPending,
      exportError,
      pageError,
      onExport,
    } = handle.props;
    const disabled = exportPending || !outline.length;
    const profile = research.profile;
    const payload = describeSharedPayload(
      profile,
      research.shared,
      research.preferences,
    );
    const step = currentStep();
    const activeJob = research.results[activeIndex] ?? research.results[0];

    return (
      <div className="mx-auto max-w-4xl pb-16">
        <PrototypeStateBar
          variantLabel={`B — Guided Stepper (${mode === 'preview' ? 'Preview' : `Step ${step}/3`})`}
          usingSampleUser={usingSampleUser}
          phase={research.phase}
          outcomeMode={research.outcomeMode}
          preferences={research.preferences}
          shared={research.shared}
          consented={research.consented}
          resultCount={research.results.length}
          shortlistedCount={research.shortlisted.size}
          onOutcomeMode={(nextMode) => {
            if (mode === 'preview') mode = 'guided';
            research.setOutcomeMode(nextMode);
          }}
          onQuickReset={() => {
            mode = 'preview';
            activeIndex = 0;
            research.resetAll();
          }}
        />

        {mode === 'preview' ? (
          <div>
            <PageHeading
              title="Preview"
              subtitle="Check your Resume, export it as a PDF or Word document, or search for matching job openings."
            />
            <div className="flex flex-wrap gap-4">
              <Button
                disabled={disabled}
                mix={on('click', () => onExport('pdf'))}
              >
                Export PDF
              </Button>
              <Button
                disabled={disabled}
                mix={on('click', () => onExport('docx'))}
              >
                Export DOCX
              </Button>
            </div>
            <p role="status" aria-live="polite" className="mt-2 mb-4 text-sm">
              {exportPending ? 'Creating Export…' : ''}
            </p>
            {exportError || pageError ? (
              <div className="mb-4">
                <Alert tone="error">{exportError || pageError}</Alert>
              </div>
            ) : null}

            {/* Prominent next-step callout card */}
            <div className="mb-6 flex flex-col gap-4 rounded-xl border border-blue-200 bg-blue-50/70 p-5 sm:flex-row sm:items-center sm:justify-between">
              <div>
                <p className="text-xs font-semibold tracking-wide text-blue-700 uppercase">
                  Optional next step
                </p>
                <h2 className="mt-0.5 text-lg font-semibold text-slate-900">
                  Find jobs that match this resume
                </h2>
                <p className="mt-1 text-sm text-slate-700">
                  Answer two quick questions about location and remote work.
                  We’ll check what information gets shared before searching.
                </p>
              </div>
              <Button
                variant="dark"
                className="shrink-0"
                mix={on('click', () => {
                  mode = 'guided';
                  void handle.update();
                })}
              >
                {research.results.length > 0
                  ? `View ${research.results.length} matches →`
                  : 'Find matching jobs →'}
              </Button>
            </div>

            <div className={cardClass('outlined', 'bg-white p-8')}>
              <Preview outline={outline} />
            </div>
          </div>
        ) : (
          <div>
            {/* Guided header + back link */}
            <div className="mb-6 flex flex-wrap items-center justify-between gap-3">
              <button
                type="button"
                className="cursor-pointer text-sm font-medium text-blue-600 hover:text-blue-800"
                mix={on('click', () => {
                  mode = 'preview';
                  void handle.update();
                })}
              >
                ← Back to Resume Preview
              </button>
              <div className="flex items-center gap-2">
                <Button
                  variant="outline"
                  disabled={disabled}
                  mix={on('click', () => onExport('pdf'))}
                >
                  Export PDF
                </Button>
              </div>
            </div>

            {/* 3-step progress bar */}
            <ol
              aria-label="Job search progress"
              className="mb-8 grid grid-cols-3 gap-3"
            >
              {(
                [
                  [1, 'Preferences & privacy'],
                  [2, 'Researching openings'],
                  [3, 'Review matches'],
                ] as const
              ).map(([num, label]) => {
                const done = step > num;
                const current = step === num;
                return (
                  <li
                    key={num}
                    className={
                      current
                        ? 'rounded-lg border-2 border-blue-600 bg-blue-50/50 px-3.5 py-2.5'
                        : done
                          ? 'rounded-lg border border-emerald-200 bg-emerald-50/60 px-3.5 py-2.5'
                          : 'rounded-lg border border-slate-200 bg-white px-3.5 py-2.5 text-slate-400'
                    }
                  >
                    <div className="text-xs font-semibold">
                      {done ? '✓ ' : ''}Step {num}
                    </div>
                    <div
                      className={
                        current
                          ? 'text-sm font-semibold text-slate-900'
                          : done
                            ? 'text-sm font-medium text-emerald-900'
                            : 'text-sm'
                      }
                    >
                      {label}
                    </div>
                  </li>
                );
              })}
            </ol>

            {/* STEP 1: Preferences & Explicit Privacy Consent */}
            {step === 1 ? (
              <div className="space-y-6 rounded-xl border border-slate-200 bg-white p-6 shadow-xs sm:p-8">
                <div>
                  <h1 className="text-2xl font-bold text-slate-900">
                    Where would you like to look for work?
                  </h1>
                  <p className="mt-1 text-sm text-slate-600">
                    We pre-filled your city from your resume. Adjust anything
                    below before we search.
                  </p>
                </div>

                <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
                  <div>
                    <label
                      htmlFor="vb-location"
                      className="block text-sm font-medium text-slate-700"
                    >
                      Colorado area
                    </label>
                    <select
                      id="vb-location"
                      className="mt-1 block w-full rounded-md border border-slate-300 bg-white px-3 py-2.5 text-base shadow-xs"
                      mix={on('change', (event) =>
                        research.setPreferences({
                          location: (event.currentTarget as HTMLSelectElement)
                            .value,
                        }),
                      )}
                    >
                      {COLORADO_AREAS.map((area) => (
                        <option
                          key={area}
                          value={area}
                          selected={research.preferences.location === area}
                        >
                          {area}
                        </option>
                      ))}
                    </select>
                  </div>
                  <div>
                    <label
                      htmlFor="vb-role"
                      className="block text-sm font-medium text-slate-700"
                    >
                      Target job title (optional)
                    </label>
                    <input
                      id="vb-role"
                      type="text"
                      value={research.preferences.targetRole}
                      placeholder={`Leave blank to match "${profile.primaryRole}"`}
                      className="mt-1 block w-full rounded-md border border-slate-300 px-3 py-2.5 text-base shadow-xs"
                      mix={on('input', (event) =>
                        research.setPreferences({
                          targetRole: (event.currentTarget as HTMLInputElement)
                            .value,
                        }),
                      )}
                    />
                  </div>
                </div>

                <fieldset>
                  <legend className="text-sm font-medium text-slate-700">
                    Are you open to remote or hybrid work?
                  </legend>
                  <div className="mt-2 grid grid-cols-1 gap-2 sm:grid-cols-2">
                    {(
                      [
                        ['any', 'Open to any (Remote, hybrid, or on-site)'],
                        ['remote', 'Remote only'],
                        ['hybrid', 'Hybrid only'],
                        ['onsite', 'On-site only'],
                      ] as const
                    ).map(([value, label]) => {
                      const selected = research.preferences.workMode === value;
                      return (
                        <label
                          key={value}
                          className={
                            selected
                              ? 'flex cursor-pointer items-center gap-2.5 rounded-lg border-2 border-blue-600 bg-blue-50/50 px-3.5 py-2.5 text-sm font-medium text-slate-900'
                              : 'flex cursor-pointer items-center gap-2.5 rounded-lg border border-slate-200 px-3.5 py-2.5 text-sm text-slate-700 hover:bg-slate-50'
                          }
                        >
                          <input
                            type="radio"
                            name="vb-work-mode"
                            value={value}
                            checked={selected}
                            mix={on('change', () =>
                              research.setPreferences({ workMode: value }),
                            )}
                          />
                          <span>{label}</span>
                        </label>
                      );
                    })}
                  </div>
                </fieldset>

                {/* Plain-language disclosure comparison */}
                <div className="rounded-xl border border-slate-200 bg-slate-50 p-5">
                  <h2 className="text-sm font-semibold text-slate-900">
                    Before we search: what leaves SCC
                  </h2>
                  <p className="mt-1 text-xs text-slate-600">
                    Job research sends selected resume sections to an external
                    research service to match real openings. Uncheck any section
                    you prefer not to share.
                  </p>

                  <div className="mt-4 grid grid-cols-1 gap-4 sm:grid-cols-2">
                    <div className="rounded-lg border border-slate-200 bg-white p-3.5">
                      <p className="text-xs font-semibold tracking-wide text-slate-800 uppercase">
                        Used for matching
                      </p>
                      <div className="mt-2 space-y-2 text-sm text-slate-700">
                        {(
                          [
                            ['experience', 'Job titles & work descriptions'],
                            ['skills', `Skills (${profile.skills.length})`],
                            ['education', 'Education level & school'],
                            ['summary', 'Professional summary'],
                          ] as const
                        ).map(([key, label]) => (
                          <label
                            key={key}
                            className="flex cursor-pointer items-center gap-2"
                          >
                            <input
                              type="checkbox"
                              checked={research.shared[key]}
                              className="h-4 w-4 rounded border-slate-300 text-blue-600"
                              mix={on('change', () =>
                                research.toggleShared(key),
                              )}
                            />
                            <span>{label}</span>
                          </label>
                        ))}
                      </div>
                    </div>

                    <div className="rounded-lg border border-emerald-200 bg-emerald-50/60 p-3.5">
                      <p className="text-xs font-semibold tracking-wide text-emerald-900 uppercase">
                        Never sent (stays private)
                      </p>
                      <ul className="mt-2 list-disc space-y-1 pl-4 text-sm text-emerald-950">
                        {payload.withheld.map((item) => (
                          <li key={item}>{item}</li>
                        ))}
                      </ul>
                    </div>
                  </div>

                  <label className="mt-4 flex cursor-pointer items-start gap-2.5 rounded-lg border border-slate-200 bg-white p-3 text-sm text-slate-800">
                    <input
                      type="checkbox"
                      checked={research.consented}
                      className="mt-0.5 h-4 w-4 rounded border-slate-300 text-blue-600"
                      mix={on('change', (event) =>
                        research.setConsented(
                          (event.currentTarget as HTMLInputElement).checked,
                        ),
                      )}
                    />
                    <span>
                      I understand that the selected resume sections and my
                      search preferences will be sent to find matching job
                      openings.
                    </span>
                  </label>
                </div>

                <div className="flex flex-wrap items-center justify-between gap-3 pt-2">
                  <Button
                    variant="outline"
                    mix={on('click', () => {
                      mode = 'preview';
                      void handle.update();
                    })}
                  >
                    Cancel
                  </Button>
                  <Button
                    disabled={
                      !research.consented || !research.hasAnySharedField()
                    }
                    mix={on('click', () => research.runSearch(800))}
                  >
                    Search matching jobs →
                  </Button>
                </div>
              </div>
            ) : null}

            {/* STEP 2: Calm live progress */}
            {step === 2 ? (
              <div className="space-y-6 rounded-xl border border-slate-200 bg-white p-8 text-center shadow-xs">
                <Spinner label="Researching current openings for your resume…" />
                <ol className="mx-auto max-w-md space-y-2 text-left text-sm text-slate-700">
                  <li>✓ Prepared selected resume sections (no contact info)</li>
                  <li>
                    ⏳ Searching active Colorado listings for{' '}
                    <strong>
                      {research.preferences.location || 'Colorado'}
                    </strong>{' '}
                    ({workModeLabel(research.preferences.workMode)})
                  </li>
                  <li className="text-slate-400">
                    ○ Matching skills and flagging any qualification gaps
                  </li>
                </ol>
                <Button
                  variant="outline"
                  mix={on('click', () => research.setPhase('idle'))}
                >
                  Cancel search
                </Button>
              </div>
            ) : null}

            {/* STEP 3: Focused Spotlight Review (or Empty / Error) */}
            {step === 3 && research.phase === 'empty' ? (
              <div className="space-y-4 rounded-xl border border-slate-200 bg-white p-8">
                <h1 className="text-xl font-bold text-slate-900">
                  No matching openings found right now
                </h1>
                <p className="text-sm text-slate-600">
                  No verified listings matched{' '}
                  <strong>{research.preferences.location}</strong> (
                  {workModeLabel(research.preferences.workMode)})
                  {research.preferences.targetRole
                    ? ` for "${research.preferences.targetRole}"`
                    : ''}
                  . Try widening your work arrangement or removing the optional
                  title filter.
                </p>
                <div className="flex flex-wrap gap-3">
                  <Button
                    mix={on('click', () => research.widenPreferencesAndRetry())}
                  >
                    Widen to any work mode &amp; retry
                  </Button>
                  <Button
                    variant="outline"
                    mix={on('click', () => research.setPhase('idle'))}
                  >
                    Edit search preferences
                  </Button>
                </div>
              </div>
            ) : null}

            {step === 3 && research.phase === 'error' ? (
              <div className="space-y-4 rounded-xl border border-rose-200 bg-white p-8">
                <Alert tone="error" title="Job research service unavailable">
                  One or more external job sources could not be reached. Please
                  try again in a moment, or return to your Resume Preview to
                  export your PDF or DOCX.
                </Alert>
                <div className="flex flex-wrap gap-3">
                  <Button
                    mix={on('click', () => research.setOutcomeMode('matches'))}
                  >
                    Try again
                  </Button>
                  <Button
                    variant="outline"
                    mix={on('click', () => research.setPhase('idle'))}
                  >
                    Change preferences
                  </Button>
                </div>
              </div>
            ) : null}

            {step === 3 && research.phase === 'results' && activeJob ? (
              <div className="space-y-5">
                <div className="flex flex-wrap items-center justify-between gap-3">
                  <div>
                    <h1 className="text-xl font-bold text-slate-900">
                      Found {research.results.length} matching openings
                    </h1>
                    <p className="text-sm text-slate-600">
                      Reviewing job {activeIndex + 1} of{' '}
                      {research.results.length} ·{' '}
                      {research.preferences.location} (
                      {workModeLabel(research.preferences.workMode)})
                    </p>
                  </div>
                  <Button
                    variant="outline"
                    mix={on('click', () => research.setPhase('idle'))}
                  >
                    Adjust preferences
                  </Button>
                </div>

                <div className="grid grid-cols-1 gap-6 md:grid-cols-[240px_minmax(0,1fr)]">
                  {/* Compact queue rail */}
                  <div className="space-y-2">
                    <p className="text-xs font-semibold tracking-wide text-slate-500 uppercase">
                      Match queue
                    </p>
                    <ul className="space-y-1.5">
                      {research.results.map((job, idx) => {
                        const isCurrent = idx === activeIndex;
                        const saved = research.shortlisted.has(job.id);
                        return (
                          <li key={job.id}>
                            <button
                              type="button"
                              className={
                                isCurrent
                                  ? 'w-full cursor-pointer rounded-lg border-2 border-blue-600 bg-blue-50/70 p-3 text-left'
                                  : 'w-full cursor-pointer rounded-lg border border-slate-200 bg-white p-3 text-left hover:bg-slate-50'
                              }
                              mix={on('click', () => {
                                activeIndex = idx;
                                void handle.update();
                              })}
                            >
                              <div className="flex items-center justify-between gap-1 text-xs">
                                <span className="font-semibold text-slate-500">
                                  #{idx + 1} · {job.fitLevel}
                                </span>
                                {saved ? (
                                  <span className="text-blue-700">★</span>
                                ) : null}
                              </div>
                              <p className="mt-0.5 text-sm font-semibold text-slate-900">
                                {job.title}
                              </p>
                              <p className="text-xs text-slate-600">
                                {job.employer}
                              </p>
                            </button>
                          </li>
                        );
                      })}
                    </ul>
                  </div>

                  {/* Large focused spotlight card */}
                  <article className="space-y-5 rounded-xl border border-slate-200 bg-white p-6 shadow-xs">
                    <div className="flex flex-wrap items-start justify-between gap-3 border-b border-slate-100 pb-4">
                      <div>
                        <div className="flex flex-wrap items-center gap-2">
                          <span
                            className={`rounded-full px-2.5 py-0.5 text-xs font-semibold ${fitBadgeClass(activeJob.fitLevel)}`}
                          >
                            {activeJob.fitLevel}
                          </span>
                          <span
                            className={`rounded px-2 py-0.5 text-xs font-medium ${workModeBadgeClass(activeJob.workMode)}`}
                          >
                            {activeJob.workMode}
                          </span>
                        </div>
                        <h2 className="mt-2 text-xl font-bold text-slate-900">
                          {activeJob.title}
                        </h2>
                        <p className="mt-0.5 text-sm text-slate-700">
                          {activeJob.employer} · {activeJob.location}
                        </p>
                        <p className="mt-1 text-sm font-medium text-slate-800">
                          {activeJob.compensation}
                        </p>
                      </div>

                      <button
                        type="button"
                        className={
                          research.shortlisted.has(activeJob.id)
                            ? 'cursor-pointer rounded-md border border-blue-300 bg-blue-50 px-3 py-2 text-sm font-medium text-blue-800'
                            : 'cursor-pointer rounded-md border border-slate-300 bg-white px-3 py-2 text-sm font-medium text-slate-700 hover:bg-slate-50'
                        }
                        mix={on('click', () =>
                          research.toggleShortlist(activeJob.id),
                        )}
                      >
                        {research.shortlisted.has(activeJob.id)
                          ? '★ Saved'
                          : '☆ Save'}
                      </button>
                    </div>

                    <div>
                      <h3 className="text-sm font-semibold text-slate-900">
                        Why this role matches your resume
                      </h3>
                      <p className="mt-1 text-sm leading-relaxed text-slate-700">
                        {activeJob.whyItFits}
                      </p>
                      <div className="mt-3 flex flex-wrap gap-2">
                        {activeJob.matchedSkills.map((skill) => (
                          <Chip key={skill}>{skill}</Chip>
                        ))}
                      </div>
                    </div>

                    {activeJob.qualificationGaps.length > 0 ? (
                      <div className="rounded-lg border border-amber-200 bg-amber-50 p-4">
                        <h3 className="text-sm font-semibold text-amber-950">
                          Qualification gaps to be aware of
                        </h3>
                        <ul className="mt-2 list-disc space-y-1.5 pl-5 text-sm text-amber-900">
                          {activeJob.qualificationGaps.map((gap) => (
                            <li key={gap}>{gap}</li>
                          ))}
                        </ul>
                        {activeJob.gapActionSection ? (
                          <div className="mt-3">
                            <TextLink
                              href={hrefWithReturn(
                                sectionEditPaths[activeJob.gapActionSection],
                                stepPath('resume'),
                              )}
                            >
                              Update your {activeJob.gapActionSection} section →
                            </TextLink>
                          </div>
                        ) : null}
                      </div>
                    ) : (
                      <div className="rounded-lg border border-emerald-200 bg-emerald-50 p-4 text-sm text-emerald-900">
                        <strong>Strong alignment:</strong> No major
                        qualification gaps stood out against your resume.
                      </div>
                    )}

                    <div className="rounded-lg bg-slate-50 px-4 py-3 text-xs text-slate-600">
                      <strong>Source verification:</strong> {activeJob.source} ·{' '}
                      {activeJob.checkedAt} · {activeJob.sourceNote}
                    </div>

                    <div className="flex flex-wrap items-center justify-between gap-3 border-t border-slate-100 pt-4">
                      <div className="flex gap-2">
                        <Button
                          variant="outline"
                          disabled={activeIndex <= 0}
                          mix={on('click', () => {
                            activeIndex = Math.max(0, activeIndex - 1);
                            void handle.update();
                          })}
                        >
                          ← Previous
                        </Button>
                        <Button
                          variant="outline"
                          disabled={activeIndex >= research.results.length - 1}
                          mix={on('click', () => {
                            activeIndex = Math.min(
                              research.results.length - 1,
                              activeIndex + 1,
                            );
                            void handle.update();
                          })}
                        >
                          Next →
                        </Button>
                      </div>
                      <a
                        href={activeJob.sourceUrl}
                        target="_blank"
                        rel="noreferrer"
                        className="inline-flex items-center rounded-md bg-blue-600 px-4 py-2 text-sm font-semibold text-white shadow-sm hover:bg-blue-700"
                      >
                        Open listing on {activeJob.source} ↗
                      </a>
                    </div>
                  </article>
                </div>
              </div>
            ) : null}
          </div>
        )}
      </div>
    );
  };
}
VariantB.displayName = 'Guided Stepper';

// ---------------------------------------------------------------------------
// VARIANT C — Comparison Table & Inspector
// Full-width tabbed workspace (Resume Preview | Matching Jobs) featuring a
// scannable multi-column comparison table, filter chips, payload audit receipt,
// and an inline Match Breakdown Inspector.
// ---------------------------------------------------------------------------

type TableFilter = 'all' | 'remote' | 'strong' | 'no-gaps' | 'saved';
type TableSort = 'fit' | 'gaps' | 'source';

const fitRank: Record<JobMatch['fitLevel'], number> = {
  'Strong fit': 0,
  'Good fit': 1,
  'Stretch fit': 2,
};

export function VariantC(handle: Handle<ResumeVariantProps>) {
  let activeTab: 'preview' | 'jobs' = 'jobs';
  let inspectReceipt = false;
  let selectedJobId: string | null = null;
  let filter: TableFilter = 'all';
  let sortBy: TableSort = 'fit';

  const research = createResearchController(handle, (phase, results) => {
    if (phase === 'results') {
      selectedJobId = results[0]?.id ?? null;
    } else if (phase !== 'searching') {
      selectedJobId = null;
    }
  });

  function visibleRows(): JobMatch[] {
    const filtered = research.results.filter((job) => {
      if (filter === 'remote') return job.workMode === 'Remote';
      if (filter === 'strong') return job.fitLevel === 'Strong fit';
      if (filter === 'no-gaps') return job.qualificationGaps.length === 0;
      if (filter === 'saved') return research.shortlisted.has(job.id);
      return true;
    });
    return [...filtered].sort((a, b) => {
      if (sortBy === 'gaps')
        return a.qualificationGaps.length - b.qualificationGaps.length;
      if (sortBy === 'source') return a.source.localeCompare(b.source);
      return fitRank[a.fitLevel] - fitRank[b.fitLevel];
    });
  }

  return () => {
    const {
      outline,
      usingSampleUser,
      exportPending,
      exportError,
      pageError,
      onExport,
    } = handle.props;
    const disabled = exportPending || !outline.length;
    const profile = research.profile;
    const payload = describeSharedPayload(
      profile,
      research.shared,
      research.preferences,
    );
    const rows = visibleRows();
    const inspected =
      rows.find((job) => job.id === selectedJobId) ?? rows[0] ?? null;

    return (
      <div className="mx-auto max-w-6xl pb-16">
        <PrototypeStateBar
          variantLabel={`C — Comparison Table (${activeTab === 'preview' ? 'Preview tab' : 'Jobs tab'})`}
          usingSampleUser={usingSampleUser}
          phase={research.phase}
          outcomeMode={research.outcomeMode}
          preferences={research.preferences}
          shared={research.shared}
          consented={research.consented}
          resultCount={research.results.length}
          shortlistedCount={research.shortlisted.size}
          onOutcomeMode={(mode) => {
            activeTab = 'jobs';
            research.setOutcomeMode(mode);
          }}
          onQuickReset={() => {
            activeTab = 'jobs';
            inspectReceipt = false;
            selectedJobId = null;
            filter = 'all';
            sortBy = 'fit';
            research.resetAll();
          }}
        />

        {/* Top tabbed header bar */}
        <div className="mb-6 flex flex-col gap-4 border-b border-slate-200 pb-4 sm:flex-row sm:items-center sm:justify-between">
          <div className="flex items-center gap-1" role="tablist">
            <button
              type="button"
              role="tab"
              aria-selected={activeTab === 'preview'}
              className={
                activeTab === 'preview'
                  ? 'cursor-pointer rounded-lg bg-slate-900 px-4 py-2 text-sm font-semibold text-white'
                  : 'cursor-pointer rounded-lg px-4 py-2 text-sm font-medium text-slate-600 hover:bg-slate-100 hover:text-slate-900'
              }
              mix={on('click', () => {
                activeTab = 'preview';
                void handle.update();
              })}
            >
              Resume Preview
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={activeTab === 'jobs'}
              className={
                activeTab === 'jobs'
                  ? 'inline-flex cursor-pointer items-center gap-2 rounded-lg bg-slate-900 px-4 py-2 text-sm font-semibold text-white'
                  : 'inline-flex cursor-pointer items-center gap-2 rounded-lg px-4 py-2 text-sm font-medium text-slate-600 hover:bg-slate-100 hover:text-slate-900'
              }
              mix={on('click', () => {
                activeTab = 'jobs';
                void handle.update();
              })}
            >
              <span>Matching Jobs</span>
              {research.results.length > 0 ? (
                <span className="rounded-full bg-blue-500 px-2 py-0.5 text-xs font-semibold text-white">
                  {research.results.length}
                </span>
              ) : null}
            </button>
          </div>

          <div className="flex flex-wrap items-center gap-2.5">
            <Button
              disabled={disabled}
              mix={on('click', () => onExport('pdf'))}
            >
              Export PDF
            </Button>
            <Button
              disabled={disabled}
              mix={on('click', () => onExport('docx'))}
            >
              Export DOCX
            </Button>
          </div>
        </div>

        {exportPending ? (
          <p role="status" aria-live="polite" className="mb-4 text-sm">
            Creating Export…
          </p>
        ) : null}
        {exportError || pageError ? (
          <div className="mb-4">
            <Alert tone="error">{exportError || pageError}</Alert>
          </div>
        ) : null}

        {activeTab === 'preview' ? (
          <div className="mx-auto max-w-4xl">
            <div className={cardClass('outlined', 'bg-white p-8')}>
              <Preview outline={outline} />
            </div>
          </div>
        ) : (
          <div className="space-y-5">
            {/* Horizontal Search & Consent Command Strip */}
            <div className="rounded-xl border border-slate-200 bg-white p-4 shadow-xs">
              <div className="grid grid-cols-1 gap-3 md:grid-cols-[1.2fr_1fr_1.2fr_auto]">
                <div>
                  <label
                    htmlFor="vc-location"
                    className="block text-xs font-medium text-slate-600"
                  >
                    Colorado area
                  </label>
                  <select
                    id="vc-location"
                    className="mt-1 block w-full rounded-md border border-slate-300 bg-white px-3 py-2 text-sm"
                    mix={on('change', (event) =>
                      research.setPreferences({
                        location: (event.currentTarget as HTMLSelectElement)
                          .value,
                      }),
                    )}
                  >
                    {COLORADO_AREAS.map((area) => (
                      <option
                        key={area}
                        value={area}
                        selected={research.preferences.location === area}
                      >
                        {area}
                      </option>
                    ))}
                  </select>
                </div>
                <div>
                  <label
                    htmlFor="vc-mode"
                    className="block text-xs font-medium text-slate-600"
                  >
                    Work arrangement
                  </label>
                  <select
                    id="vc-mode"
                    className="mt-1 block w-full rounded-md border border-slate-300 bg-white px-3 py-2 text-sm"
                    mix={on('change', (event) =>
                      research.setPreferences({
                        workMode: (event.currentTarget as HTMLSelectElement)
                          .value as WorkModePreference,
                      }),
                    )}
                  >
                    {workModeOptions.map((option) => (
                      <option
                        key={option.value}
                        value={option.value}
                        selected={
                          research.preferences.workMode === option.value
                        }
                      >
                        {option.label}
                      </option>
                    ))}
                  </select>
                </div>
                <div>
                  <label
                    htmlFor="vc-role"
                    className="block text-xs font-medium text-slate-600"
                  >
                    Role keyword (optional)
                  </label>
                  <input
                    id="vc-role"
                    type="text"
                    value={research.preferences.targetRole}
                    placeholder={profile.primaryRole}
                    className="mt-1 block w-full rounded-md border border-slate-300 px-3 py-2 text-sm"
                    mix={on('input', (event) =>
                      research.setPreferences({
                        targetRole: (event.currentTarget as HTMLInputElement)
                          .value,
                      }),
                    )}
                  />
                </div>
                <div className="flex items-end">
                  <Button
                    className="w-full md:w-auto"
                    disabled={
                      research.phase === 'searching' ||
                      !research.hasAnySharedField()
                    }
                    mix={on('click', () => research.runSearch())}
                  >
                    {research.phase === 'searching'
                      ? 'Searching…'
                      : 'Run job search'}
                  </Button>
                </div>
              </div>

              {/* Expandable Data Disclosure Receipt */}
              <div className="mt-3 flex flex-wrap items-center justify-between gap-2 border-t border-slate-100 pt-3 text-xs text-slate-600">
                <span>
                  Resume data used:{' '}
                  <strong className="text-slate-900">
                    {Object.values(research.shared).filter(Boolean).length} of 4
                    sections
                  </strong>{' '}
                  · Contact details ({profile.excludedPrivateFields.join(', ')})
                  never leave SCC.
                </span>
                <button
                  type="button"
                  className="cursor-pointer font-medium text-blue-600 hover:text-blue-800"
                  mix={on('click', () => {
                    inspectReceipt = !inspectReceipt;
                    void handle.update();
                  })}
                >
                  {inspectReceipt
                    ? 'Hide data receipt ▲'
                    : 'Inspect exact data sent ▼'}
                </button>
              </div>

              {inspectReceipt ? (
                <div className="mt-3 grid grid-cols-1 gap-4 rounded-lg border border-slate-200 bg-slate-50 p-4 text-xs sm:grid-cols-2">
                  <div>
                    <p className="font-semibold text-slate-900">
                      Included in outbound search payload
                    </p>
                    <div className="mt-2 space-y-1.5">
                      {(
                        [
                          ['experience', 'Experience'],
                          ['skills', 'Skills'],
                          ['education', 'Education'],
                          ['summary', 'Summary'],
                        ] as const
                      ).map(([key, label]) => (
                        <label
                          key={key}
                          className="flex cursor-pointer items-center gap-2 text-slate-700"
                        >
                          <input
                            type="checkbox"
                            checked={research.shared[key]}
                            mix={on('change', () => research.toggleShared(key))}
                          />
                          <span>{label}</span>
                        </label>
                      ))}
                    </div>
                    <p className="mt-2 text-slate-500">
                      {payload.sent.join(' • ')}
                    </p>
                  </div>
                  <div>
                    <p className="font-semibold text-emerald-900">
                      Withheld from external search
                    </p>
                    <ul className="mt-2 list-disc space-y-1 pl-4 text-emerald-900">
                      {payload.withheld.map((item) => (
                        <li key={item}>{item}</li>
                      ))}
                    </ul>
                  </div>
                </div>
              ) : null}
            </div>

            {/* Idle / Loading / Empty / Error */}
            {research.phase === 'idle' ? (
              <div className="rounded-xl border border-dashed border-slate-300 bg-white p-8 text-center">
                <h2 className="text-lg font-semibold text-slate-900">
                  Compare grounded job openings side by side
                </h2>
                <p className="mx-auto mt-1 max-w-xl text-sm text-slate-600">
                  Click <strong>Run job search</strong> above to populate a
                  comparison table showing fit level, matched skills,
                  qualification gaps, and source freshness for{' '}
                  <strong>{profile.candidateName}</strong>.
                </p>
              </div>
            ) : null}

            {research.phase === 'searching' ? (
              <div className="rounded-xl border border-slate-200 bg-white p-8">
                <Spinner label="Gathering and checking live listings…" />
              </div>
            ) : null}

            {research.phase === 'empty' ? (
              <div className="flex flex-col items-start justify-between gap-4 rounded-xl border border-slate-200 bg-white p-6 sm:flex-row sm:items-center">
                <div>
                  <h2 className="text-base font-semibold text-slate-900">
                    0 verified openings match your current filters
                  </h2>
                  <p className="mt-1 text-sm text-slate-600">
                    Try widening the work arrangement or clearing the keyword
                    filter. Unverified openings are never shown.
                  </p>
                </div>
                <Button
                  variant="outline"
                  mix={on('click', () => research.widenPreferencesAndRetry())}
                >
                  Widen search &amp; retry
                </Button>
              </div>
            ) : null}

            {research.phase === 'error' ? (
              <div className="space-y-3 rounded-xl border border-rose-200 bg-white p-6">
                <Alert tone="error" title="Unable to reach job listing sources">
                  The external research service returned an error. Retry in a
                  moment or switch back to the Resume Preview tab to download
                  your resume.
                </Alert>
                <Button
                  variant="outline"
                  mix={on('click', () => research.setOutcomeMode('matches'))}
                >
                  Retry job search
                </Button>
              </div>
            ) : null}

            {/* Results Table + Bottom Match Breakdown Inspector */}
            {research.phase === 'results' ? (
              <div className="space-y-4">
                {/* Filter chips & sort */}
                <div className="flex flex-wrap items-center justify-between gap-3">
                  <div className="flex flex-wrap items-center gap-1.5">
                    {(
                      [
                        ['all', `All (${research.results.length})`],
                        ['remote', 'Remote'],
                        ['strong', 'Strong fit'],
                        ['no-gaps', 'No gaps'],
                        ['saved', `Saved (${research.shortlisted.size})`],
                      ] as const
                    ).map(([key, label]) => {
                      const active = filter === key;
                      return (
                        <button
                          key={key}
                          type="button"
                          className={
                            active
                              ? 'cursor-pointer rounded-full bg-blue-600 px-3 py-1 text-xs font-semibold text-white'
                              : 'cursor-pointer rounded-full border border-slate-300 bg-white px-3 py-1 text-xs font-medium text-slate-700 hover:bg-slate-50'
                          }
                          mix={on('click', () => {
                            filter = key;
                            void handle.update();
                          })}
                        >
                          {label}
                        </button>
                      );
                    })}
                  </div>

                  <div className="flex items-center gap-2 text-xs text-slate-600">
                    <label htmlFor="vc-sort">Sort by:</label>
                    <select
                      id="vc-sort"
                      className="rounded-md border border-slate-300 bg-white px-2.5 py-1 text-xs text-slate-800"
                      mix={on('change', (event) => {
                        sortBy = (event.currentTarget as HTMLSelectElement)
                          .value as TableSort;
                        void handle.update();
                      })}
                    >
                      <option value="fit" selected={sortBy === 'fit'}>
                        Best resume fit
                      </option>
                      <option value="gaps" selected={sortBy === 'gaps'}>
                        Fewest qualification gaps
                      </option>
                      <option value="source" selected={sortBy === 'source'}>
                        Source name
                      </option>
                    </select>
                  </div>
                </div>

                {/* Comparison Table */}
                <div className="overflow-x-auto rounded-xl border border-slate-200 bg-white shadow-xs">
                  <table className="min-w-full divide-y divide-slate-200 text-left text-sm">
                    <thead className="bg-slate-50 text-xs font-semibold tracking-wide text-slate-600 uppercase">
                      <tr>
                        <th className="px-4 py-3">Role &amp; Employer</th>
                        <th className="px-4 py-3">Location / Mode</th>
                        <th className="px-4 py-3">Resume Fit</th>
                        <th className="px-4 py-3">Qualification Gaps</th>
                        <th className="px-4 py-3">Source &amp; Checked</th>
                        <th className="px-4 py-3 text-right">Actions</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-200">
                      {rows.length === 0 ? (
                        <tr>
                          <td
                            colSpan={6}
                            className="px-4 py-6 text-center text-sm text-slate-500"
                          >
                            No rows match this quick filter.{' '}
                            <button
                              type="button"
                              className="cursor-pointer font-medium text-blue-600 underline"
                              mix={on('click', () => {
                                filter = 'all';
                                void handle.update();
                              })}
                            >
                              Show all {research.results.length} matches
                            </button>
                          </td>
                        </tr>
                      ) : (
                        rows.map((job) => {
                          const isSelected = inspected?.id === job.id;
                          const saved = research.shortlisted.has(job.id);
                          return (
                            <tr
                              key={job.id}
                              className={
                                isSelected
                                  ? 'bg-blue-50/60'
                                  : 'hover:bg-slate-50'
                              }
                            >
                              <td className="px-4 py-3.5 align-top">
                                <button
                                  type="button"
                                  className="cursor-pointer text-left"
                                  mix={on('click', () => {
                                    selectedJobId = job.id;
                                    void handle.update();
                                  })}
                                >
                                  <div className="font-semibold text-slate-900 hover:text-blue-700">
                                    {job.title}
                                  </div>
                                  <div className="text-xs text-slate-600">
                                    {job.employer} · {job.compensation}
                                  </div>
                                </button>
                              </td>
                              <td className="px-4 py-3.5 align-top">
                                <span
                                  className={`inline-block rounded px-2 py-0.5 text-xs font-medium ${workModeBadgeClass(job.workMode)}`}
                                >
                                  {job.workMode}
                                </span>
                                <div className="mt-1 text-xs text-slate-600">
                                  {job.location}
                                </div>
                              </td>
                              <td className="px-4 py-3.5 align-top">
                                <span
                                  className={`inline-block rounded-full px-2.5 py-0.5 text-xs font-semibold ${fitBadgeClass(job.fitLevel)}`}
                                >
                                  {job.fitLevel}
                                </span>
                                <div className="mt-1 text-xs text-slate-600">
                                  {job.matchedSkills.slice(0, 2).join(', ')}
                                  {job.matchedSkills.length > 2
                                    ? ` +${job.matchedSkills.length - 2}`
                                    : ''}
                                </div>
                              </td>
                              <td className="px-4 py-3.5 align-top text-xs">
                                {job.qualificationGaps.length === 0 ? (
                                  <span className="font-medium text-emerald-700">
                                    None apparent
                                  </span>
                                ) : (
                                  <span className="text-amber-900">
                                    {job.qualificationGaps.length} noted —{' '}
                                    {(job.qualificationGaps[0] ?? '').slice(
                                      0,
                                      48,
                                    )}
                                    …
                                  </span>
                                )}
                              </td>
                              <td className="px-4 py-3.5 align-top text-xs text-slate-600">
                                <div className="font-medium text-slate-800">
                                  {job.source}
                                </div>
                                <div>{job.checkedAt}</div>
                              </td>
                              <td className="px-4 py-3.5 text-right align-top whitespace-nowrap">
                                <div className="inline-flex items-center gap-2">
                                  <button
                                    type="button"
                                    aria-label={
                                      saved ? 'Remove from saved' : 'Save job'
                                    }
                                    className="cursor-pointer rounded border border-slate-200 px-2 py-1 text-xs text-slate-700 hover:bg-slate-100"
                                    mix={on('click', () =>
                                      research.toggleShortlist(job.id),
                                    )}
                                  >
                                    {saved ? '★' : '☆'}
                                  </button>
                                  <button
                                    type="button"
                                    className="cursor-pointer rounded border border-slate-300 bg-white px-2.5 py-1 text-xs font-medium text-slate-700 hover:bg-slate-50"
                                    mix={on('click', () => {
                                      selectedJobId = job.id;
                                      void handle.update();
                                    })}
                                  >
                                    Inspect
                                  </button>
                                  <a
                                    href={job.sourceUrl}
                                    target="_blank"
                                    rel="noreferrer"
                                    className="rounded bg-blue-600 px-2.5 py-1 text-xs font-semibold text-white hover:bg-blue-700"
                                  >
                                    Open ↗
                                  </a>
                                </div>
                              </td>
                            </tr>
                          );
                        })
                      )}
                    </tbody>
                  </table>
                </div>

                {/* Inline Match Breakdown Inspector */}
                {inspected ? (
                  <section
                    aria-label="Selected job match breakdown"
                    className="rounded-xl border border-blue-200 bg-white p-5 shadow-xs"
                  >
                    <div className="flex flex-wrap items-start justify-between gap-3 border-b border-slate-100 pb-3">
                      <div>
                        <p className="text-xs font-semibold tracking-wide text-blue-700 uppercase">
                          Match Breakdown Inspector
                        </p>
                        <h3 className="mt-0.5 text-lg font-bold text-slate-900">
                          {inspected.title} — {inspected.employer}
                        </h3>
                        <p className="text-xs text-slate-600">
                          {inspected.location} · {inspected.compensation} ·{' '}
                          {inspected.source} ({inspected.checkedAt})
                        </p>
                      </div>
                      <a
                        href={inspected.sourceUrl}
                        target="_blank"
                        rel="noreferrer"
                        className="inline-flex items-center rounded-md bg-blue-600 px-4 py-2 text-sm font-semibold text-white hover:bg-blue-700"
                      >
                        Apply / View on {inspected.source} ↗
                      </a>
                    </div>

                    <div className="mt-4 grid grid-cols-1 gap-5 md:grid-cols-2">
                      <div>
                        <h4 className="text-xs font-semibold tracking-wide text-slate-700 uppercase">
                          Matched Resume Evidence
                        </h4>
                        <p className="mt-1.5 text-sm text-slate-700">
                          {inspected.whyItFits}
                        </p>
                        <p className="mt-2 text-xs text-slate-500">
                          Primary matched role:{' '}
                          <strong className="text-slate-800">
                            {inspected.matchedExperience}
                          </strong>
                        </p>
                        <div className="mt-2 flex flex-wrap gap-1.5">
                          {inspected.matchedSkills.map((skill) => (
                            <Chip key={skill}>{skill}</Chip>
                          ))}
                        </div>
                      </div>

                      <div>
                        <h4 className="text-xs font-semibold tracking-wide text-slate-700 uppercase">
                          Qualification Gaps &amp; Next Actions
                        </h4>
                        {inspected.qualificationGaps.length > 0 ? (
                          <div className="mt-1.5 space-y-2">
                            <ul className="list-disc space-y-1 pl-4 text-sm text-amber-950">
                              {inspected.qualificationGaps.map((gap) => (
                                <li key={gap}>{gap}</li>
                              ))}
                            </ul>
                            {inspected.gapActionSection ? (
                              <TextLink
                                href={hrefWithReturn(
                                  sectionEditPaths[inspected.gapActionSection],
                                  stepPath('resume'),
                                )}
                              >
                                Edit {inspected.gapActionSection} in builder →
                              </TextLink>
                            ) : null}
                          </div>
                        ) : (
                          <p className="mt-1.5 text-sm text-emerald-800">
                            No qualification gaps detected between this listing
                            and your current resume.
                          </p>
                        )}
                      </div>
                    </div>
                  </section>
                ) : null}
              </div>
            ) : null}
          </div>
        )}
      </div>
    );
  };
}
VariantC.displayName = 'Comparison Table';

export const jobResearchPrototypeVariants = [
  { key: 'A', name: VariantA.displayName },
  { key: 'B', name: VariantB.displayName },
  { key: 'C', name: VariantC.displayName },
] as const;
