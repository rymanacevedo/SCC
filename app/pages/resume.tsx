import type { Handle } from 'remix/component';
import { flags, watchFlags } from '../flags.ts';
import { NextStepCallout } from '../jobs/next-step-callout.tsx';
import { JOBS_PAGE } from '../jobs/paths.ts';
import { matchableSections } from '../jobs/request.ts';
import { ExportControls } from '../resume/export-controls.tsx';
import type { Outline } from '../resume/outline.ts';
import { Preview } from '../resume/preview.tsx';
import { editingPath } from '../steps.ts';
import { SaveDock, SAVE_DOCK_CLEARANCE_CLASS } from '../timeline/save-dock.tsx';
import { Alert } from '../ui/alert.tsx';
import { ButtonLink } from '../ui/button.tsx';
import { cardClass } from '../ui/card.tsx';
import { classes } from '../ui/classes.ts';
import { PageHeading } from '../ui/heading.tsx';
import type { User } from '../user.ts';

export interface ResumeProps {
  outline: Outline;
  user?: User;
  error?: string;
}

export function ResumePage(handle: Handle<ResumeProps>) {
  let callout: 'waiting' | 'shown' | 'dismissed' = 'waiting';
  function offersJobs() {
    const { user } = handle.props;
    return (
      user !== undefined &&
      flags.current().jobSearchDemo &&
      matchableSections(user).length > 0
    );
  }
  function revealCallout() {
    if (callout !== 'waiting' || handle.signal.aborted || !offersJobs()) return;
    callout = 'shown';
    void handle.update();
  }
  function dismissCallout() {
    callout = 'dismissed';
    void handle.update();
  }
  handle.queueTask(() => {
    watchFlags(handle);
  });
  return () => {
    const { outline, user, error } = handle.props;
    const jobsOffered = offersJobs();
    return (
      <div
        className={classes(
          'mx-auto max-w-4xl',
          user && SAVE_DOCK_CLEARANCE_CLASS,
        )}
      >
        <PageHeading
          title="Preview"
          subtitle="Check your Resume, then export it as a PDF or Word document."
        />
        <ExportControls
          outline={outline}
          onExported={revealCallout}
          leading={
            user ? (
              <ButtonLink href={editingPath(user)} variant="secondary">
                Back to editing
              </ButtonLink>
            ) : null
          }
          trailing={
            jobsOffered ? (
              <ButtonLink href={JOBS_PAGE} variant="add">
                Find matching jobs
              </ButtonLink>
            ) : null
          }
        />
        <div aria-live="polite">
          {jobsOffered && callout === 'shown' ? (
            <NextStepCallout onDismiss={dismissCallout} />
          ) : null}
        </div>
        {error ? (
          <div className="mb-4">
            <Alert tone="error">{error}</Alert>
          </div>
        ) : null}
        <div className={cardClass('outlined', 'p-8')}>
          <Preview outline={outline} />
        </div>
        {user ? <SaveDock user={user} onSaved={revealCallout} /> : null}
      </div>
    );
  };
}
