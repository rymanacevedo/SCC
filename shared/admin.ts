export const ADMIN_SESSION_SECONDS = 3600;
export const ADMIN_DAYS = [1, 7, 30] as const;
export type Activity = 'Submission' | 'Summary' | 'Skills' | 'Experience';
export type ActivityFilter = 'All' | 'Submissions' | 'Failures';
export type AdminEvent = {
  activity: Activity;
  status: number;
  input: number | null;
  output: number | null;
  sections: string | null;
};
export type DashboardQuery = {
  days: (typeof ADMIN_DAYS)[number];
  filter: ActivityFilter;
  before?: number;
};
export type Dashboard = {
  totals: {
    activity: Activity;
    events: number;
    failures: number;
    input: number;
    output: number;
    missing: number;
  }[];
  events: (AdminEvent & { id: number; hour: number })[];
  next?: number;
  expires: number;
};
