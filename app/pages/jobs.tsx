import type { Handle } from 'remix/component';
import { EnrichmentHint } from '../jobs/enrichment-hint.tsx';
import { countJobFunnel } from '../jobs/funnel.ts';
import { JobRail } from '../jobs/job-rail.tsx';
import { matchableSections } from '../jobs/request.ts';
import { jobSearchGeneration } from '../jobs/tab-storage.ts';
import { ExportControls } from '../resume/export-controls.tsx';
import { createOutline } from '../resume/outline.ts';
import { Preview } from '../resume/preview.tsx';
import { editingPath, stepPath } from '../steps.ts';
import { Alert } from '../ui/alert.tsx';
import { ButtonLink } from '../ui/button.tsx';
import { cardClass } from '../ui/card.tsx';
import { PageHeading } from '../ui/heading.tsx';
import { TextLink } from '../ui/link.tsx';
import type { User } from '../user.ts';

interface JobsProps {
  user: User;
  error?: string;
}

export function JobsPage(handle: Handle<JobsProps>) {
  handle.queueTask(() => countJobFunnel({ event: 'visit' }));
  return () => {
    const { user, error } = handle.props;
    if (error) return <Alert tone="error">{error}</Alert>;
    if (!matchableSections(user).length)
      return (
        <div className="mx-auto max-w-xl py-16 text-center">
          <PageHeading
            title="Find matching jobs"
            subtitle="Add your Experience, Education, Skills or Summary first. We match Colorado jobs to what your Resume says."
          />
          <ButtonLink href={editingPath(user)}>
            {Object.keys(user).length
              ? 'Continue my Resume'
              : 'Build my Resume'}
          </ButtonLink>
        </div>
      );
    const outline = createOutline(user);
    return (
      <div>
        <TextLink href={stepPath('resume')}>← Preview</TextLink>
        <div className="mt-4 mb-6 flex flex-col border-b border-slate-200 lg:flex-row lg:items-start lg:justify-between lg:gap-8">
          <PageHeading
            title="Find matching jobs"
            subtitle="Compare Colorado openings with what your Resume says."
          />
          <ExportControls outline={outline} />
        </div>
        <EnrichmentHint user={user} />
        <div className="grid grid-cols-1 items-start gap-8 lg:grid-cols-[minmax(0,1fr)_minmax(0,1.05fr)]">
          <section aria-label="Your Resume">
            <div className={cardClass('outlined', 'bg-white p-6 sm:p-8')}>
              <Preview outline={outline} />
            </div>
          </section>
          {/* A cleared tab gets a new rail, so nothing of the old one stays on screen. */}
          <JobRail key={jobSearchGeneration()} user={user} />
        </div>
      </div>
    );
  };
}
