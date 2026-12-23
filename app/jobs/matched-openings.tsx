import { type Handle, on } from 'remix/component';
import type { RemixNode } from 'remix/component/jsx-runtime';
import { SECTION_LABELS } from '../../shared/resumeDiff.ts';
import type {
  Attribution,
  FitLevel,
  JobSearchResponse,
  MatchedOpening,
} from '../../shared/schemas/jobs.ts';
import { editPaths } from '../resume/preview.tsx';
import { hrefWithReturn } from '../steps.ts';
import { buttonClass } from '../ui/button.tsx';
import { Chip } from '../ui/chip.tsx';
import { classes } from '../ui/classes.ts';
import { TextLink } from '../ui/link.tsx';
import { countJobFunnel } from './funnel.ts';
import {
  FIT_LABELS,
  formatOpeningDate,
  outboundLabel,
  WORK_MODE_LABELS,
} from './labels.ts';
import { JOBS_PAGE } from './paths.ts';

export type Shortlist = ReadonlyMap<
  string,
  { opening: MatchedOpening; attribution?: Attribution }
>;

const fitClasses: Record<FitLevel, string> = {
  strong: 'bg-emerald-50 text-emerald-800 ring-emerald-200',
  good: 'bg-blue-50 text-blue-800 ring-blue-200',
  stretch: 'bg-amber-50 text-amber-900 ring-amber-200',
};
const listPanelClass =
  'overflow-hidden rounded-xl border border-slate-200 bg-white';
const listHeadingClass =
  'border-b border-slate-200 bg-slate-50 px-4 py-3 text-sm font-semibold text-slate-900';
const detailHeadingClass = 'text-sm font-semibold text-slate-900';

function MatchDetail(handle: Handle<{ opening: MatchedOpening }>) {
  return () => {
    const { opening } = handle.props;
    const { whyItFits, matchedSkills, qualificationGaps, gapActionSection } =
      opening.match;
    const applyHelpId = `${handle.id}-apply-help`;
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
            {gapActionSection ? (
              <TextLink
                href={hrefWithReturn(editPaths[gapActionSection], JOBS_PAGE)}
                className="mt-2 inline-block font-medium"
              >
                Edit {SECTION_LABELS[gapActionSection]} on Resume →
              </TextLink>
            ) : null}
          </div>
        ) : (
          <p className="rounded-md border border-emerald-200 bg-emerald-50 p-3 text-emerald-900">
            No gaps spotted between your Resume and what this opening states.
          </p>
        )}
        <div className="flex flex-wrap items-center gap-3">
          <a
            href={opening.sourceUrl}
            target="_blank"
            rel="noopener noreferrer"
            aria-describedby={applyHelpId}
            className={buttonClass('dark', 'shrink-0')}
            mix={on('click', () =>
              countJobFunnel({
                event: 'apply_click',
                fitLevel: handle.props.opening.match.fitLevel,
              }),
            )}
          >
            {outboundLabel(opening)}
          </a>
          <p id={applyHelpId} className="min-w-48 flex-1 text-slate-600">
            Opens an external site in a new tab. Export your Resume above if you
            need a file to upload.
          </p>
        </div>
      </div>
    );
  };
}

interface MatchedOpeningCardProps {
  opening: MatchedOpening;
  expanded: boolean;
  saved: boolean;
  onToggle: () => void;
  onSave: () => void;
}

function MatchedOpeningCard(handle: Handle<MatchedOpeningCardProps>) {
  return () => {
    const { opening, expanded, saved, onToggle, onSave } = handle.props;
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
        <div className="flex items-start">
          <h3 className="min-w-0 flex-1">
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
          <button
            type="button"
            aria-pressed={saved}
            className={classes(
              'mt-3 mr-3 shrink-0 cursor-pointer rounded-md border px-2 py-1 text-sm font-medium',
              saved
                ? 'border-amber-300 bg-amber-50 text-amber-900'
                : 'border-slate-300 bg-white text-slate-700 hover:border-slate-400',
            )}
            mix={on('click', () => onSave())}
          >
            <span aria-hidden="true">{saved ? '★ ' : '☆ '}</span>
            {saved ? 'Saved' : 'Save'}
            <span className="sr-only"> {opening.title}</span>
          </button>
        </div>
        <div id={detailId} hidden={!expanded}>
          {expanded ? <MatchDetail opening={opening} /> : null}
        </div>
      </>
    );
  };
}

interface OpeningCardsProps {
  openings: MatchedOpening[];
  startExpanded?: boolean;
  shortlist: Shortlist;
  onSave: (opening: MatchedOpening) => void;
}

function OpeningCards(handle: Handle<OpeningCardsProps>) {
  let shown: MatchedOpening[] | undefined;
  let expandedId: string | undefined;
  return () => {
    const { openings, startExpanded, shortlist, onSave } = handle.props;
    if (startExpanded && shown !== openings) {
      shown = openings;
      expandedId = openings[0]?.id;
    }
    return openings.map((opening) => (
      <li key={opening.id}>
        <MatchedOpeningCard
          opening={opening}
          expanded={expandedId === opening.id}
          saved={shortlist.has(opening.id)}
          onSave={() => onSave(opening)}
          onToggle={() => {
            expandedId = expandedId === opening.id ? undefined : opening.id;
            void handle.update();
          }}
        />
      </li>
    ));
  };
}

function Attributions(handle: Handle<{ attributions: Attribution[] }>) {
  return () => {
    const { attributions } = handle.props;
    return attributions.length ? (
      <p
        data-attributions
        className="flex flex-wrap gap-x-3 border-t border-slate-200 px-4 py-3 text-sm text-slate-600"
      >
        Openings from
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
    ) : null;
  };
}

interface MatchedOpeningsProps {
  response: JobSearchResponse;
  shortlist: Shortlist;
  onSave: (opening: MatchedOpening) => void;
  emptyState: RemixNode;
}

export function MatchedOpenings(handle: Handle<MatchedOpeningsProps>) {
  return () => {
    const { response, shortlist, onSave, emptyState } = handle.props;
    const { results, attributions, partialSources } = response;
    return (
      <div className={listPanelClass}>
        <h2 className={listHeadingClass}>
          <span role="status">
            {results.length === 1
              ? '1 matching opening'
              : `${results.length} matching openings`}
          </span>
        </h2>
        {partialSources ? (
          <p className="border-b border-slate-200 px-4 py-2 text-sm text-slate-600">
            Some job sources couldn't be searched, so this list may be missing
            openings.
          </p>
        ) : null}
        {results.length ? (
          <ol className="divide-y divide-slate-200">
            <OpeningCards
              openings={results}
              startExpanded
              shortlist={shortlist}
              onSave={onSave}
            />
          </ol>
        ) : (
          emptyState
        )}
        <Attributions attributions={attributions} />
      </div>
    );
  };
}

interface EarlierSavedOpeningsProps {
  results: MatchedOpening[];
  shortlist: Shortlist;
  onSave: (opening: MatchedOpening) => void;
}

export function EarlierSavedOpenings(
  handle: Handle<EarlierSavedOpeningsProps>,
) {
  return () => {
    const { results, shortlist, onSave } = handle.props;
    const earlier = [...shortlist.values()].filter(({ opening }) =>
      results.every(({ id }) => id !== opening.id),
    );
    if (!earlier.length) return null;
    const attributions = new Map(
      earlier.flatMap(({ attribution }) =>
        attribution ? [[attribution.provider, attribution] as const] : [],
      ),
    );
    const headingId = `${handle.id}-heading`;
    return (
      <section aria-labelledby={headingId} className={listPanelClass}>
        <h2 id={headingId} className={listHeadingClass}>
          Saved from earlier searches
        </h2>
        <ul className="divide-y divide-slate-200">
          <OpeningCards
            openings={earlier.map(({ opening }) => opening)}
            shortlist={shortlist}
            onSave={onSave}
          />
        </ul>
        <Attributions attributions={[...attributions.values()]} />
      </section>
    );
  };
}
