import type { Handle } from 'remix/component';
import { jobSearchCurrent, watchFlags } from '../flags.ts';
import { ButtonLink } from '../ui/button.tsx';

export function JobSearchLink(handle: Handle) {
  handle.queueTask(() => {
    watchFlags(handle);
  });
  return () =>
    jobSearchCurrent() ? (
      <ButtonLink href="/jobs" variant="outline">
        Find jobs (demo)
      </ButtonLink>
    ) : null;
}
