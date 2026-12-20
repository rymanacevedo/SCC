import { type Handle, on } from 'remix/component';
import { readVersion } from '../api.ts';
import { Alert } from '../ui/alert.tsx';
import { Button } from '../ui/button.tsx';
import { TextLink } from '../ui/link.tsx';
import { adoptVersion, reloadPage } from './adopt.ts';
import { TIMELINE_PAGE } from './paths.ts';
import { SavedAt } from './saved-at.tsx';
import { syncRunner } from './sync-runner.ts';

const CHANGED_AGAIN =
  'Your saved resume changed again on another device. Choose again.';
const LOAD_FAILED =
  "We couldn't load the newer version right now. Please try again.";

export interface SaveConflictProps {
  // Shows the page again once the local User has been replaced.
  reload?: () => Promise<void> | void;
  // Leaves out the link to the Resume timeline, for the timeline itself.
  onTimeline?: boolean;
}

// The owner's choice after a save was refused because another tab or device
// saved first. Neither copy changes until they choose, and the two are never
// merged: the local copy becomes Latest on top of the version shown here, or
// that version replaces the local copy.
export function SaveConflict(handle: Handle<SaveConflictProps>) {
  let confirming = false;
  let pending = false;
  let error = '';

  const render = () => (handle.signal.aborted ? undefined : handle.update());

  function confirm(wanted: boolean) {
    if (pending) return;
    confirming = wanted;
    error = '';
    void render();
  }

  async function switchToNewer(versionId: string) {
    if (pending) return;
    pending = true;
    error = '';
    await render();
    const snapshot = await readVersion(versionId, handle.signal);
    if (handle.signal.aborted) return;
    pending = false;
    if (!snapshot.ok || !adoptVersion(versionId, snapshot.value.resume)) {
      error = LOAD_FAILED;
      await render();
      return;
    }
    await (handle.props.reload ?? reloadPage)();
  }

  return () => {
    const conflict = syncRunner.conflict();
    if (!conflict) return null;
    const { latest } = conflict;
    const message = error || (conflict.again ? CHANGED_AGAIN : '');
    return (
      <div
        data-save-conflict
        role="group"
        aria-label="Choose which resume to keep"
        aria-busy={pending}
        className="mt-3 space-y-3 border-t border-slate-200 pt-3"
      >
        <p className="text-sm font-semibold text-slate-900">
          Your resume was saved from another tab or device
        </p>
        {latest ? (
          <p className="text-sm text-slate-700">
            Newer version: <SavedAt createdAt={latest.createdAt} /> ·{' '}
            {latest.description}
          </p>
        ) : null}
        <p className="text-sm text-slate-700">
          {confirming
            ? 'This replaces the resume in this tab with the newer version. Your unsaved changes here will be lost.'
            : 'Your changes here are not saved yet, and they are still on this device. Nothing has been overwritten.'}
        </p>
        {message ? <Alert tone="error">{message}</Alert> : null}
        {confirming && latest ? (
          <div className="flex flex-wrap gap-3">
            <Button
              variant="outline"
              disabled={pending}
              mix={on('click', () => confirm(false))}
            >
              Back
            </Button>
            <Button
              variant="dark"
              disabled={pending}
              mix={on('click', () => void switchToNewer(latest.id))}
            >
              Discard my changes and switch
            </Button>
          </div>
        ) : (
          <div className="flex flex-wrap items-center gap-3">
            <Button
              variant="dark"
              mix={on('click', () => syncRunner.saveOver(latest))}
            >
              Save my local copy as Latest
            </Button>
            {latest ? (
              <Button variant="outline" mix={on('click', () => confirm(true))}>
                Switch to the newer version
              </Button>
            ) : null}
            {handle.props.onTimeline ? null : (
              <TextLink href={TIMELINE_PAGE}>View timeline</TextLink>
            )}
          </div>
        )}
      </div>
    );
  };
}
