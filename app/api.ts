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
  deleteTimelineResponseSchema,
  deleteVersionResponseSchema,
  requestCodeResponseSchema,
  type ResumeVersion,
  resumeSnapshotResponseSchema,
  saveConflictResponseSchema,
  type SaveVersionRequest,
  saveVersionResponseSchema,
  signOutResponseSchema,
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
// Every request made as the signed-in owner goes through here, so a tab
// learns that its session ended (idle expiry, Delete all saved data on another
// device) from whichever request meets the 401 first.
const sessionEndListeners = new Set<() => void>();
export function onSessionEnded(listener: () => void) {
  sessionEndListeners.add(listener);
  return () => {
    sessionEndListeners.delete(listener);
  };
}
async function asOwner<R extends Result<unknown>>(request: Promise<R>) {
  const result = await request;
  if (!result.ok && result.status === 401)
    for (const listener of sessionEndListeners) listener();
  return result;
}
// A background request is a clean tab checking for a newer Latest or a save
// retried on a timer; the Worker does not count it as the owner being active.
type Activity = { background?: boolean };
const withActivity = (path: string, { background = false }: Activity) =>
  background ? `${path}?background=1` : path;

// A 412 also carries the Latest the save was refused against (`null` when the
// Worker named none), which is what the owner reviews before choosing a copy.
export type SaveVersionResult = Result<
  z.infer<typeof saveVersionResponseSchema>
> & { latest?: ResumeVersion | null };
async function sendSave(
  input: SaveVersionRequest,
  signal: AbortSignal | undefined,
  activity: Activity,
): Promise<SaveVersionResult> {
  const refused: { latest: ResumeVersion | null } = { latest: null };
  const result = await post(
    withActivity(TIMELINE_VERSIONS_PATH, activity),
    input,
    saveVersionResponseSchema,
    signal,
    async (path, init) => {
      const response = await fetch(path, init);
      if (response.status !== 412) return response;
      const body: unknown = await response
        .clone()
        .json()
        .catch(() => undefined);
      refused.latest =
        saveConflictResponseSchema.safeParse(body).data?.latest ?? null;
      return response;
    },
  );
  return !result.ok && result.status === 412
    ? { ...result, ...refused }
    : result;
}
export const saveVersion = (
  input: SaveVersionRequest,
  signal?: AbortSignal,
  activity: Activity = {},
) => asOwner(sendSave(input, signal, activity));
export const readTimeline = (activity: Activity = {}, signal?: AbortSignal) =>
  asOwner(
    get(withActivity(TIMELINE_PATH, activity), timelineResponseSchema, signal),
  );
export const readVersion = (
  versionId: string,
  signal?: AbortSignal,
  activity: Activity = {},
) =>
  asOwner(
    get(
      withActivity(timelineVersionPath(versionId), activity),
      resumeSnapshotResponseSchema,
      signal,
    ),
  );
// Deleting Latest names it as the base, so a Latest that moved on another
// device is not the one deleted.
export const deleteVersion = (
  versionId: string,
  baseVersionId: string,
  signal?: AbortSignal,
) =>
  asOwner(
    call(
      `${timelineVersionPath(versionId)}?baseVersionId=${encodeURIComponent(baseVersionId)}`,
      { method: 'DELETE' },
      deleteVersionResponseSchema,
      signal,
    ),
  );
export const deleteTimeline = (signal?: AbortSignal) =>
  asOwner(
    call(
      TIMELINE_PATH,
      { method: 'DELETE' },
      deleteTimelineResponseSchema,
      signal,
    ),
  );
export const signOut = (signal?: AbortSignal) =>
  post(AUTH_PATHS.signOut, {}, signOutResponseSchema, signal);
