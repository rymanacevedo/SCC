import type { JobSearchResume } from '../../shared/schemas/jobs.ts';

type Job = NonNullable<JobSearchResume['experience']>[number];

/** One invented Colorado job for a synthetic Resume; no end date means it is current. */
export const job = (
  jobTitle: string,
  employer: string,
  city: string,
  startDate: string,
  details: string[] = [],
  endDate?: string,
): Job => ({
  jobTitle,
  employer,
  city,
  state: 'CO',
  startDate,
  ...(endDate ? { endDate } : {}),
  currentlyEmployed: !endDate,
  details,
});
