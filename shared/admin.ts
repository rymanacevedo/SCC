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
  monthly?: { month?: string };
  days: (typeof ADMIN_DAYS)[number];
  filter: ActivityFilter;
  before?: number;
  visitor?: string;
};
export type Dashboard = {
  history?: { months: Month[]; now: number };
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
  jobFunnel?: JobFunnel;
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

export const MONTH_PATTERN = /^\d{4}-(0[1-9]|1[0-2])$/;
export const HISTORY_MONTHS = 24;

export function monthStart(time: number, offset = 0) {
  const date = new Date(time);
  return Date.UTC(date.getUTCFullYear(), date.getUTCMonth() + offset, 1);
}

export const monthId = (time: number) =>
  new Date(time).toISOString().slice(0, 7);

export type Month = Pick<Dashboard, 'totals' | 'completion'> & {
  start: number;
  /** Exclusive UTC boundary */
  end: number;
  trackedFrom: number | null;
  gap: boolean;
  logFrom: number | null;
};
