import type { JobFunnel } from '../shared/job-funnel.ts';

export const emptyFunnel: JobFunnel = {
  visits: 0,
  searchesWithResults: 0,
  shortlistSaves: { strong: 0, good: 0, stretch: 0 },
  applyClicks: { strong: 0, good: 0, stretch: 0 },
  fairChanceClicks: { 'honest-jobs': 0, 'connecting-colorado': 0 },
};
