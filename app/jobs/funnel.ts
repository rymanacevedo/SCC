import { on } from 'remix/component';
import type { JobFunnelEvent } from '../../shared/job-funnel.ts';
import { JOB_FUNNEL_PATH } from '../../shared/routes.ts';
import { sendReport } from '../report.ts';

/** Fire and forget: a lost count must never hold up job search or a link. */
export function countJobFunnel(event: JobFunnelEvent) {
  void sendReport(JOB_FUNNEL_PATH, JSON.stringify(event)).catch(() => {});
}

/** A middle-click opens the link too, but fires `auxclick` and no `click`. */
export const countLinkOpened = (event: JobFunnelEvent) => [
  on<HTMLAnchorElement, 'click'>('click', () => countJobFunnel(event)),
  on<HTMLAnchorElement, 'auxclick'>('auxclick', ({ button }) => {
    if (button === 1) countJobFunnel(event);
  }),
];
