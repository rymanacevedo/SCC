import { type Handle, on } from 'remix/component';
import type {
  FitLevel,
  JobSearchResponse,
  MatchedOpening,
} from '../../shared/schemas/jobs.ts';
import { buttonClass } from '../ui/button.tsx';
import { Chip } from '../ui/chip.tsx';
import { classes } from '../ui/classes.ts';
import { TextLink } from '../ui/link.tsx';
import {
  FIT_LABELS,
  formatOpeningDate,
  outboundLabel,
  WORK_MODE_LABELS,
} from './labels.ts';

const fitClasses: Record<FitLevel, string> = {
  strong: 'bg-emerald-50 text-emerald-800 ring-emerald-200',
  good: 'bg-blue-50 text-blue-800 ring-blue-200',
  stretch: 'bg-amber-50 text-amber-900 ring-amber-200',
};
const detailHeadingClass = 'text-sm font-semibold text-slate-900';

function MatchDetail(handle: Handle<{ opening: MatchedOpening }>) {
  return () => {
    const { opening } = handle.props;
    const { whyItFits, matchedSkills, qualificationGaps } = opening.match;
    return (
      <div className="space-y-4 border-t border-slate-100 bg-slate-50 p-4 text-sm text-slate-700">
        <div>
          <h4 className={detailHeadingClass}>Why it fits</h4>
          <p className="mt-1">{whyItFits}</p>
          {matchedSkills.length ? (
            <ul
              aria-label="Matched skills"
              className="mt-2 flex flex-wrap gap-1.5"
            >
              {matchedSkills.map((skill) => (
                <li key={skill}>
                  <Chip>{skill}</Chip>
                </li>
              ))}
            </ul>
          ) : null}
        </div>
        {qualificationGaps.length ? (
          <div className="rounded-md border border-amber-200 bg-amber-50 p-3 text-amber-950">
            <h4 className={detailHeadingClass}>Gaps to keep in mind</h4>
            <ul className="mt-1 list-disc space-y-1 pl-4">
              {qualificationGaps.map((gap) => (
                <li key={gap}>{gap}</li>
              ))}
            </ul>
          </div>
        ) : null}
        <a
          href={opening.sourceUrl}
          target="_blank"
          rel="noopener noreferrer"
          className={buttonClass('dark')}
        >
          {outboundLabel(opening)}
        </a>
      </div>
    );
  };
}

interface MatchedOpeningCardProps {
  opening: MatchedOpening;
  expanded: boolean;
  onToggle: () => void;
}

function MatchedOpeningCard(handle: Handle<MatchedOpeningCardProps>) {
  return () => {
    const { opening, expanded, onToggle } = handle.props;
    const { workMode, compensation, postedAt, closesAt, match } = opening;
    const facts = [
      compensation,
      opening.source,
      postedAt && `Posted ${formatOpeningDate(postedAt)}`,
      closesAt && `Closes ${formatOpeningDate(closesAt)}`,
    ].filter(Boolean);
    const detailId = `${handle.id}-detail`;
    return (
      <>
        <h3>
          <button
            type="button"
            aria-expanded={expanded}
            aria-controls={detailId}
            className="flex w-full cursor-pointer items-start justify-between gap-3 p-4 text-left transition-colors hover:bg-slate-50"
            mix={on('click', () => onToggle())}
          >
            <span className="min-w-0 flex-1 space-y-1">
              <span className="flex flex-wrap items-center gap-2">
                <span className="font-semibold text-slate-900">
                  {opening.title}
                </span>
                <span
                  className={classes(
                    'rounded-full px-2 py-0.5 text-xs font-medium ring-1',
                    fitClasses[match.fitLevel],
                  )}
                >
                  {FIT_LABELS[match.fitLevel]}
                </span>
                {workMode === 'unknown' ? null : (
                  <span className="rounded-full bg-slate-100 px-2 py-0.5 text-xs font-medium text-slate-800">
                    {WORK_MODE_LABELS[workMode]}
                  </span>
                )}
              </span>
              <span className="block text-sm text-slate-700">
                {[opening.employer, opening.location]
                  .filter(Boolean)
                  .join(' · ')}
              </span>
              <span className="block text-sm text-slate-600">
                {facts.join(' · ')}
              </span>
            </span>
            <span aria-hidden="true" className="text-xs text-slate-500">
              {expanded ? '▲' : '▼'}
            </span>
          </button>
        </h3>
        <div id={detailId} hidden={!expanded}>
          {expanded ? <MatchDetail opening={opening} /> : null}
        </div>
      </>
    );
  };
}

export function MatchedOpenings(
  handle: Handle<{ response: JobSearchResponse }>,
) {
  let shown: JobSearchResponse | undefined;
  let expandedId: string | undefined;
  return () => {
    const { response } = handle.props;
    const { results, attributions } = response;
    if (shown !== response) {
      shown = response;
      expandedId = results[0]?.id;
    }
    return (
      <div className="overflow-hidden rounded-xl border border-slate-200 bg-white">
        <h2 className="border-b border-slate-200 bg-slate-50 px-4 py-3 text-sm font-semibold text-slate-900">
          <span role="status">
            {results.length === 1
              ? '1 matching opening'
              : `${results.length} matching openings`}
          </span>
        </h2>
        <ol className="divide-y divide-slate-200">
          {results.map((opening) => (
            <li key={opening.id}>
              <MatchedOpeningCard
                opening={opening}
                expanded={expandedId === opening.id}
                onToggle={() => {
                  expandedId =
                    expandedId === opening.id ? undefined : opening.id;
                  void handle.update();
                }}
              />
            </li>
          ))}
        </ol>
        {attributions.length ? (
          <p
            data-attributions
            className="flex flex-wrap gap-x-3 border-t border-slate-200 px-4 py-3 text-sm text-slate-600"
          >
            Listings from
            {attributions.map(({ provider, label, url }) => (
              <TextLink
                key={provider}
                href={url}
                target="_blank"
                rel="noopener noreferrer"
              >
                {label}
              </TextLink>
            ))}
          </p>
        ) : null}
      </div>
    );
  };
}
