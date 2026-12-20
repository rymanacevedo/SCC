import { FLAGS_PATH } from './flags.ts';

export const APP_ROUTE_PATTERNS = [
  '/',
  '/education',
  '/education-entry',
  '/education-level',
  '/education-summary',
  '/experience',
  '/experience-entry',
  '/experience-summary',
  '/finish-up',
  '/info',
  '/privacy',
  '/resume',
  '/skills',
  '/summary',
] as const;

export const AUTH_PATHS = {
  requestCode: '/api/auth/request-code',
  verifyCode: '/api/auth/verify-code',
  cancelCode: '/api/auth/cancel-code',
} as const;
export const TIMELINE_VERSIONS_PATH = '/api/timeline/versions';

export const API_ROUTE_PATTERNS = [
  AUTH_PATHS.cancelCode,
  AUTH_PATHS.requestCode,
  AUTH_PATHS.verifyCode,
  '/api/csp-report',
  '/api/errors',
  '/api/experience',
  FLAGS_PATH,
  '/api/report-issue',
  '/api/skills',
  '/api/summaries',
  TIMELINE_VERSIONS_PATH,
] as const;

export const UNKNOWN_ROUTE = '/[unknown-route]';

export function matchRoute(
  pathname: string,
  patterns: readonly string[],
): string {
  const path = pathname.length > 1 ? pathname.replace(/\/$/, '') : pathname;
  return patterns.find((pattern) => pattern === path) ?? UNKNOWN_ROUTE;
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
