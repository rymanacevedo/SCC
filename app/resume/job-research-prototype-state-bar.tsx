// Prototype-only state inspection strip (rule #5: always surface relevant state on every action/switch).

import { type Handle, on } from 'remix/component';
import {
  type JobSearchPreferences,
  type ResearchOutcomeMode,
  type ResearchPhase,
  type SharedResumeFields,
  workModeLabel,
} from './job-research-prototype-data.ts';

export interface PrototypeStateBarProps {
  variantLabel: string;
  usingSampleUser: boolean;
  phase: ResearchPhase;
  outcomeMode: ResearchOutcomeMode;
  preferences: JobSearchPreferences;
  shared: SharedResumeFields;
  consented: boolean;
  resultCount: number;
  shortlistedCount: number;
  onOutcomeMode: (mode: ResearchOutcomeMode) => void;
  onQuickReset: () => void;
}

const outcomeOptions: { mode: ResearchOutcomeMode; label: string }[] = [
  { mode: 'matches', label: 'Matches' },
  { mode: 'no-results', label: 'No results' },
  { mode: 'source-unavailable', label: 'Source unavailable' },
];

export function PrototypeStateBar(handle: Handle<PrototypeStateBarProps>) {
  return () => {
    const {
      variantLabel,
      usingSampleUser,
      phase,
      outcomeMode,
      preferences,
      shared,
      consented,
      resultCount,
      shortlistedCount,
      onOutcomeMode,
      onQuickReset,
    } = handle.props;

    const sharedList = (
      Object.entries(shared) as [keyof SharedResumeFields, boolean][]
    )
      .filter(([, enabled]) => enabled)
      .map(([field]) => field);

    return (
      <aside
        aria-label="Prototype state inspector"
        className="mb-6 rounded-lg border border-amber-300 bg-amber-50/90 px-4 py-3 text-xs text-amber-950"
      >
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex flex-wrap items-center gap-x-4 gap-y-1">
            <span className="inline-flex items-center gap-1.5 font-semibold tracking-wide text-amber-900 uppercase">
              <span className="inline-block h-2 w-2 rounded-full bg-amber-500" />
              Issue #273 Prototype · {variantLabel}
            </span>
            <span>
              <strong>Resume:</strong>{' '}
              {usingSampleUser ? 'Sample (empty session)' : 'Live session'}
            </span>
            <span>
              <strong>Phase:</strong> {phase}
            </span>
            <span>
              <strong>Consent:</strong> {consented ? 'Confirmed' : 'Pending'}
            </span>
            <span>
              <strong>Shared:</strong>{' '}
              {sharedList.length ? sharedList.join(', ') : 'none'}
            </span>
            <span>
              <strong>Prefs:</strong> {preferences.location || 'Any'} ·{' '}
              {workModeLabel(preferences.workMode)}
              {preferences.targetRole ? ` · "${preferences.targetRole}"` : ''}
            </span>
            <span>
              <strong>Matches:</strong> {resultCount}
              {shortlistedCount > 0 ? ` (${shortlistedCount} saved)` : ''}
            </span>
          </div>

          <div className="flex flex-wrap items-center gap-1.5">
            <span className="font-medium text-amber-900">Simulate:</span>
            {outcomeOptions.map((option) => {
              const active = outcomeMode === option.mode;
              return (
                <button
                  key={option.mode}
                  type="button"
                  className={
                    active
                      ? 'cursor-pointer rounded bg-amber-900 px-2 py-1 font-medium text-white'
                      : 'cursor-pointer rounded border border-amber-400 bg-white px-2 py-1 text-amber-900 hover:bg-amber-100'
                  }
                  mix={on('click', () => onOutcomeMode(option.mode))}
                >
                  {option.label}
                </button>
              );
            })}
            <button
              type="button"
              className="cursor-pointer rounded border border-amber-400 bg-white px-2 py-1 text-amber-900 hover:bg-amber-100"
              mix={on('click', onQuickReset)}
            >
              Reset
            </button>
          </div>
        </div>
      </aside>
    );
  };
}
