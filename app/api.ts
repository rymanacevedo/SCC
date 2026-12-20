import {
  reportAcknowledgementSchema,
  type SanitizedErrorTelemetry,
  type SanitizedUserIssueReport,
} from '../shared/errorReporting.ts';
import type { FailureCode, Result } from '../shared/result.ts';
import {
  AUTH_PATHS,
  TIMELINE_PATH,
  TIMELINE_VERSIONS_PATH,
  timelineVersionPath,
} from '../shared/routes.ts';
import {
  ExperienceSchema,
  type GenerationRequest,
  SkillsSchema,
  type SummaryRequest,
  SummarySchema,
} from '../shared/schemas/generation.ts';
import {
  cancelCodeResponseSchema,
  requestCodeResponseSchema,
  resumeSnapshotResponseSchema,
  type SaveVersionRequest,
  saveVersionResponseSchema,
  timelineResponseSchema,
  verifyCodeResponseSchema,
} from '../shared/schemas/timeline.ts';
import type { z } from '../shared/zod.ts';
import { emailCodeFetch, fetchSuggestions } from './visitor.ts';

const failureCodeByStatus: Record<number, FailureCode> = {
  400: 'validation',
  403: 'forbidden',
  404: 'not-found',
  405: 'method',
  415: 'media-type',
  429: 'rate-limited',
};
async function call<T>(
  path: string,
  init: RequestInit,
  schema: z.ZodMiniType<T>,
  signal?: AbortSignal,
  send: typeof fetchSuggestions = fetch,
): Promise<Result<T>> {
  try {
    const response = await send(path, { ...init, signal });
    if (!response.ok) {
      const retryAfter = response.headers.get('Retry-After');
      const code = await response.json().then(
        (body: { code?: unknown } | null) => body?.code,
        () => undefined,
      );
      return {
        ok: false,
        error: failureCodeByStatus[response.status] ?? 'server',
        status: response.status,
        ...(retryAfter === null ? {} : { retryAfter }),
        ...(typeof code === 'string' ? { code } : {}),
      };
    }
    let output: unknown;
    try {
      output = await response.json();
    } catch {
      return { ok: false, error: signal?.aborted ? 'aborted' : 'validation' };
    }
    const parsed = schema.safeParse(output);
    return parsed.success
      ? { ok: true, value: parsed.data }
      : { ok: false, error: 'validation' };
  } catch {
    return { ok: false, error: signal?.aborted ? 'aborted' : 'network' };
  }
}
const post = <T>(
  path: string,
  body: unknown,
  schema: z.ZodMiniType<T>,
  signal?: AbortSignal,
  send?: typeof fetchSuggestions,
) =>
  call(
    path,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    },
    schema,
    signal,
    send,
  );
const get = <T>(path: string, schema: z.ZodMiniType<T>, signal?: AbortSignal) =>
  call(path, { method: 'GET' }, schema, signal);
export const createSummaries = (input: SummaryRequest, signal?: AbortSignal) =>
  post('/api/summaries', input, SummarySchema, signal, fetchSuggestions);
export const createSkills = (input: GenerationRequest, signal?: AbortSignal) =>
  post('/api/skills', input, SkillsSchema, signal, fetchSuggestions);
export const createExperience = (
  input: GenerationRequest,
  signal?: AbortSignal,
) => post('/api/experience', input, ExperienceSchema, signal, fetchSuggestions);
export const reportError = (
  input: SanitizedErrorTelemetry,
  signal?: AbortSignal,
) => post('/api/errors', input, reportAcknowledgementSchema, signal);
export const reportIssue = (
  input: SanitizedUserIssueReport,
  signal?: AbortSignal,
) => post('/api/report-issue', input, reportAcknowledgementSchema, signal);
// `slot` is where the inline Turnstile widget renders if the Worker asks.
export const requestCode = (
  input: { email: string },
  signal?: AbortSignal,
  slot: () => HTMLElement | undefined = () => undefined,
) =>
  post(
    AUTH_PATHS.requestCode,
    input,
    requestCodeResponseSchema,
    signal,
    emailCodeFetch(slot),
  );
export const verifyCode = (
  input: { email: string; challengeId: string; code: string },
  signal?: AbortSignal,
) => post(AUTH_PATHS.verifyCode, input, verifyCodeResponseSchema, signal);
export const cancelCode = (
  input: { email: string; challengeId: string },
  signal?: AbortSignal,
) => post(AUTH_PATHS.cancelCode, input, cancelCodeResponseSchema, signal);
export const saveVersion = (input: SaveVersionRequest, signal?: AbortSignal) =>
  post(TIMELINE_VERSIONS_PATH, input, saveVersionResponseSchema, signal);
// A background read is a clean tab checking for a newer Latest; the Worker does
// not count it as the owner being active.
export const readTimeline = (
  { background = false }: { background?: boolean } = {},
  signal?: AbortSignal,
) =>
  get(
    background ? `${TIMELINE_PATH}?background=1` : TIMELINE_PATH,
    timelineResponseSchema,
    signal,
  );
export const readVersion = (versionId: string, signal?: AbortSignal) =>
  get(timelineVersionPath(versionId), resumeSnapshotResponseSchema, signal);
