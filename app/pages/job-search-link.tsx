import type { Handle } from 'remix/component';
import { jobSearchEnabled } from '../flags.ts';
import { ButtonLink } from '../ui/button.tsx';

export function JobSearchLink(handle: Handle) {
  let visible = false;
  handle.queueTask(async () => {
    visible = await jobSearchEnabled();
    if (visible && !handle.signal.aborted) void handle.update();
  });
  return () =>
    visible ? (
      <ButtonLink href="/jobs" variant="outline">
        Find jobs (demo)
      </ButtonLink>
    ) : null;
}
