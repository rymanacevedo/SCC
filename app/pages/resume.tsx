import type { Handle } from 'remix/component';
import { flags, watchFlags } from '../flags.ts';
import { JOBS_PAGE } from '../jobs/paths.ts';
import { ExportControls } from '../resume/export-controls.tsx';
import type { Outline } from '../resume/outline.ts';
import { Preview } from '../resume/preview.tsx';
import { editingPath } from '../steps.ts';
import { SaveDock } from '../timeline/save-dock.tsx';
import { ActionIcon } from '../ui/action-icon.tsx';
import { Alert } from '../ui/alert.tsx';
import { ButtonLink } from '../ui/button.tsx';
import { cardClass } from '../ui/card.tsx';
import { PageHeading } from '../ui/heading.tsx';
import type { User } from '../user.ts';

export interface ResumeProps {
  outline: Outline;
  user?: User;
  error?: string;
}

export function ResumePage(handle: Handle<ResumeProps>) {
  handle.queueTask(() => {
    watchFlags(handle);
  });
  return () => {
    const { outline, user, error } = handle.props;
    return (
      <div className="mx-auto max-w-4xl">
        <PageHeading
          title="Preview"
          subtitle="Check your Resume, then export it as a PDF or Word document."
        />
        <ExportControls
          outline={outline}
          leading={
            user ? (
              <ButtonLink href={editingPath(user)} variant="secondary">
                Back to editing
              </ButtonLink>
            ) : null
          }
          trailing={
            user && flags.current().jobSearchDemo ? (
              <ButtonLink href={JOBS_PAGE} variant="add" className="w-full">
                <ActionIcon name="search" />
                Find matching jobs
              </ButtonLink>
            ) : null
          }
        />
        {error ? (
          <div className="mb-4">
            <Alert tone="error">{error}</Alert>
          </div>
        ) : null}
        <div className={cardClass('outlined', 'p-8')}>
          <Preview outline={outline} />
        </div>
        {user ? <SaveDock user={user} /> : null}
      </div>
    );
  };
}
