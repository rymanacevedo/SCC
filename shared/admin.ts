import type { ExportReport } from './exports.ts';
import type { JobFunnel } from './job-funnel.ts';

export const ADMIN_SESSION_SECONDS = 3600;
export const ADMIN_DAYS = [1, 7, 30] as const;
export type Generation =
  | 'Summary'
  | 'Skills'
  | 'Experience'
  | 'JobSearch'
  | 'RoleIdeas';
export type Activity = 'Export' | Generation;
export type ActivityFilter = 'All' | 'Submissions' | 'Failures';
export type GenerationEvent = {
  activity: Generation;
  status: number;
  input: number | null;
  output: number | null;
};
export type DashboardQuery = {
  days: (typeof ADMIN_DAYS)[number];
  filter: ActivityFilter;
  before?: number;
  visitor?: string;
};
export type Dashboard = {
  totals: {
    activity: Activity;
    events: number;
    visitors: number;
    failures: number;
    input: number;
    output: number;
    missing: number;
  }[];
  completion: {
    medianMinutes: number | null;
    count: number;
  };
  jobFunnel: JobFunnel;
  events: {
    id: number;
    hour: number;
    activity: Activity;
    status: number;
    input: number | null;
    output: number | null;
    format: ExportReport['format'] | null;
    visitor: string | null;
    revision: number | null;
    changes: string | null;
    durationMinutes: number | null;
  }[];
  next?: number;
  expires: number;
};
