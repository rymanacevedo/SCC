import { FLAGS_PATH } from './flags.ts';

export const APP_ROUTE_PATTERNS = [
  '/',
  '/admin',
  '/education',
  '/education-entry',
  '/education-level',
  '/education-summary',
  '/experience',
  '/experience-entry',
  '/experience-summary',
  '/finish-up',
  '/info',
  '/jobs',
  '/privacy',
  '/resume',
  '/skills',
  '/summary',
  '/timeline',
] as const;

export const JOB_SEARCH_PATH = '/api/jobs/search';
export const ROLE_IDEAS_PATH = '/api/jobs/role-ideas';
export const JOB_FUNNEL_PATH = '/api/jobs/funnel';
export const EXPORT_PATH = '/api/exports';

export const ADMIN_PATHS = {
  link: '/api/admin/link',
  redeem: '/api/admin/redeem',
  dashboard: '/api/admin/dashboard',
  logout: '/api/admin/logout',
} as const;

export const AUTH_PATHS = {
  requestCode: '/api/auth/request-code',
  verifyCode: '/api/auth/verify-code',
  cancelCode: '/api/auth/cancel-code',
  signOut: '/api/auth/sign-out',
} as const;
export const RESEND_WEBHOOK_PATH = '/api/webhooks/resend';
export const TIMELINE_PATH = '/api/timeline';
export const TIMELINE_VERSIONS_PATH = '/api/timeline/versions';
export const TIMELINE_VERSION_PATTERN = `${TIMELINE_VERSIONS_PATH}/:versionId`;
export const timelineVersionPath = (versionId: string) =>
  `${TIMELINE_VERSIONS_PATH}/${encodeURIComponent(versionId)}`;

export const API_ROUTE_PATTERNS = [
  EXPORT_PATH,
  ...Object.values(ADMIN_PATHS),
  AUTH_PATHS.cancelCode,
  AUTH_PATHS.requestCode,
  AUTH_PATHS.signOut,
  AUTH_PATHS.verifyCode,
  '/api/csp-report',
  '/api/errors',
  '/api/experience',
  FLAGS_PATH,
  JOB_FUNNEL_PATH,
  JOB_SEARCH_PATH,
  ROLE_IDEAS_PATH,
  '/api/report-issue',
  '/api/skills',
  '/api/summaries',
  TIMELINE_PATH,
  TIMELINE_VERSIONS_PATH,
  TIMELINE_VERSION_PATTERN,
  RESEND_WEBHOOK_PATH,
] as const;

export const UNKNOWN_ROUTE = '/[unknown-route]';

export function matchRoute(
  pathname: string,
  patterns: readonly string[],
): string {
  const path = pathname.length > 1 ? pathname.replace(/\/$/, '') : pathname;
  const segments = path.split('/');
  return (
    patterns.find((pattern) => pattern === path) ??
    patterns.find((pattern) => {
      if (!pattern.includes('/:')) return false;
      const expected = pattern.split('/');
      return (
        expected.length === segments.length &&
        expected.every((segment, index) =>
          segment.startsWith(':')
            ? segments[index] !== ''
            : segment === segments[index],
        )
      );
    }) ??
    UNKNOWN_ROUTE
  );
}

export function routeOf(value: string, patterns: readonly string[]): string {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return UNKNOWN_ROUTE;
  }
  return url.protocol === 'http:' || url.protocol === 'https:'
    ? matchRoute(url.pathname, patterns)
    : UNKNOWN_ROUTE;
}
