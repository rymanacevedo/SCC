import { on } from 'remix/component';
import type { JobFunnelEvent } from '../../shared/job-funnel.ts';
import { JOB_FUNNEL_PATH } from '../../shared/routes.ts';
import { sendReport } from '../report.ts';

export function countJobFunnel(event: JobFunnelEvent) {
  void sendReport(JOB_FUNNEL_PATH, JSON.stringify(event)).catch(() => {});
}

export const countLinkOpened = (event: JobFunnelEvent) => [
  on<HTMLAnchorElement, 'click'>('click', () => countJobFunnel(event)),
  on<HTMLAnchorElement, 'auxclick'>('auxclick', ({ button }) => {
    if (button === 1) countJobFunnel(event);
  }),
];
