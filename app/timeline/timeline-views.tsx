import { type Handle, on } from 'remix/component';
import type { RemixNode } from 'remix/component/jsx-runtime';
import type { ResumeVersion } from '../../shared/schemas/timeline.ts';
import { createOutline } from '../resume/outline.ts';
import { Preview } from '../resume/preview.tsx';
import { Alert } from '../ui/alert.tsx';
import { Button } from '../ui/button.tsx';
import { cardClass } from '../ui/card.tsx';
import { PageHeading } from '../ui/heading.tsx';
import type { User } from '../user.ts';
import { UNSAVED_ELSEWHERE, type UnsavedInBrowser } from './owner-session.ts';
import { SavedAt } from './saved-at.tsx';

const VERSION_FAILED =
  "We couldn't load this Resume version. Please try again.";
const DELETE_ALL_WARNING =
  'This permanently deletes your Resume timeline, every saved version and your sign-in email, signs you out on every device, and clears your resume from this browser. It cannot be undone.';
const UNSAVED_HERE =
  'This tab has work that is not saved yet, such as an unfinished entry or a field you have not submitted, and it is lost too.';

export type Deletion =
  | { kind: 'version'; version: ResumeVersion }
  | { kind: 'all'; only: boolean; unsaved?: UnsavedInBrowser };

function unsavedWarning(found: UnsavedInBrowser | undefined) {
  if (!found) return '';
  return [
    found.here ? UNSAVED_HERE : '',
    found.elsewhere === 'none' ? '' : UNSAVED_ELSEWHERE[found.elsewhere],
  ]
    .filter(Boolean)
    .map((line) => `${line} `)
    .join('');
}

export function TimelineStatusMessage(
  handle: Handle<{ text: string; action: RemixNode }>,
) {
  return () => {
    const { text, action } = handle.props;
    return (
      <section className="mx-auto max-w-xl py-16 text-center">
        <PageHeading title="Resume timeline" subtitle={text} />
        <div className="mt-6 flex justify-center">{action}</div>
      </section>
    );
  };
}

export function DeleteConfirmation(
  handle: Handle<{
    deletion: Deletion;
    latestId: string | undefined;
    only: boolean;
    pending: boolean;
    onDeleteVersion: (version: ResumeVersion) => void;
    onDeleteAll: () => void;
    onCancel: () => void;
  }>,
) {
  return () => {
    const {
      deletion,
      latestId,
      only,
      pending,
      onDeleteVersion,
      onDeleteAll,
      onCancel,
    } = handle.props;
    const all = deletion.kind === 'all';
    const version = deletion.kind === 'version' ? deletion.version : undefined;
    return (
      <div
        role="group"
        aria-label={all ? 'Delete all saved data' : 'Delete version'}
        data-confirm-delete={all ? 'all' : version?.id}
        className="mb-6 space-y-3 rounded-xl border border-rose-300 bg-rose-50 p-4"
      >
        <p className="text-sm text-slate-900">
          {deletion.kind === 'all' && deletion.only
            ? 'This is your only saved version, so it cannot be deleted on its own. You can delete all saved data instead. '
            : ''}
          {deletion.kind === 'all' ? unsavedWarning(deletion.unsaved) : ''}
          {all
            ? DELETE_ALL_WARNING
            : version?.id === latestId
              ? 'Delete your latest version? The version before it becomes Latest and this tab goes back to it, so changes made since are lost. It cannot be undone.'
              : 'Delete this version? Latest and what you are editing stay as they are. It cannot be undone.'}
        </p>
        <div className="flex flex-wrap gap-3">
          <Button
            variant="dark"
            disabled={pending}
            mix={on('click', () =>
              version ? onDeleteVersion(version) : onDeleteAll(),
            )}
          >
            {all ? 'Delete all saved data' : 'Delete version'}
          </Button>
          <Button
            variant="outline"
            disabled={pending}
            mix={on('click', onCancel)}
          >
            {only && all ? 'Keep my saved data' : 'Cancel'}
          </Button>
        </div>
      </div>
    );
  };
}

export function ContinueLatestConfirmation(
  handle: Handle<{
    onContinue: () => void;
    onCancel: () => void;
  }>,
) {
  return () => {
    const { onContinue, onCancel } = handle.props;
    return (
      <div
        data-confirm-continue
        className="mb-6 space-y-3 rounded-xl border border-amber-300 bg-amber-50 p-4"
      >
        <p className="text-sm text-slate-800">
          This tab has changes that are not saved. Continuing replaces them with
          your latest saved version.
        </p>
        <div className="flex flex-wrap gap-3">
          <Button variant="dark" mix={on('click', onContinue)}>
            Replace and continue
          </Button>
          <Button variant="outline" mix={on('click', onCancel)}>
            Keep my changes
          </Button>
        </div>
      </div>
    );
  };
}

export function TimelineVersionList(
  handle: Handle<{
    versions: ResumeVersion[];
    latestId: string;
    selectedId: string;
    pending: boolean;
    onSelect: (versionId: string) => void;
    onRequestDelete: (version: ResumeVersion, only: boolean) => void;
  }>,
) {
  return () => {
    const {
      versions,
      latestId,
      selectedId,
      pending,
      onSelect,
      onRequestDelete,
    } = handle.props;
    return (
      <ol aria-label="Resume versions" className="space-y-2">
        {versions.map((version) => {
          const isSelected = version.id === selectedId;
          return (
            <li key={version.id} className="relative">
              <button
                type="button"
                data-version={version.id}
                aria-pressed={isSelected ? 'true' : 'false'}
                className={`w-full cursor-pointer rounded-xl border p-3.5 text-left transition-colors focus-visible:ring-2 focus-visible:ring-blue-500 focus-visible:outline-none ${
                  isSelected
                    ? 'border-blue-600 bg-blue-50/70 shadow-sm'
                    : 'border-slate-200 bg-white hover:border-slate-300'
                }`}
                mix={on('click', () => onSelect(version.id))}
              >
                <span className="flex items-center justify-between gap-2">
                  <span className="text-sm font-semibold text-slate-900">
                    <SavedAt createdAt={version.createdAt} />
                  </span>
                  {version.id === latestId ? (
                    <span
                      data-latest
                      className="rounded bg-blue-600 px-2 py-0.5 text-xs font-bold text-white"
                    >
                      Latest
                    </span>
                  ) : null}
                </span>
                <span className="mt-1.5 block pr-14 text-xs text-slate-600">
                  {version.description}
                </span>
              </button>
              <button
                type="button"
                data-delete-version={version.id}
                disabled={pending}
                className="absolute right-3 bottom-3 cursor-pointer rounded text-xs font-medium text-rose-700 underline-offset-2 hover:underline focus-visible:ring-2 focus-visible:ring-rose-500 focus-visible:outline-none"
                mix={on('click', () =>
                  onRequestDelete(version, versions.length === 1),
                )}
              >
                Delete
                <span className="sr-only">
                  {' '}
                  version saved <SavedAt createdAt={version.createdAt} />
                </span>
              </button>
            </li>
          );
        })}
      </ol>
    );
  };
}

export function TimelineVersionPreview(
  handle: Handle<{
    selected: ResumeVersion;
    isLatest: boolean;
    failed: boolean;
    resume: User | undefined;
  }>,
) {
  return () => {
    const { selected, isLatest, failed, resume } = handle.props;
    return (
      <div className="space-y-3">
        <div className="flex items-center justify-between rounded-lg border border-slate-200 bg-slate-50 px-4 py-2 text-sm">
          <span className="font-medium text-slate-800">
            <SavedAt createdAt={selected.createdAt} />
          </span>
          <span
            data-viewing
            className="rounded bg-slate-200 px-2 py-0.5 text-xs font-medium text-slate-700"
          >
            {isLatest ? 'Latest' : 'Earlier version'}
          </span>
        </div>
        {failed ? (
          <Alert tone="error">{VERSION_FAILED}</Alert>
        ) : resume ? (
          <div className={cardClass('outlined', 'bg-white p-8')}>
            <Preview outline={createOutline(resume)} readOnly />
          </div>
        ) : (
          <p role="status" className="text-sm text-slate-600">
            Loading this Resume version…
          </p>
        )}
      </div>
    );
  };
}
