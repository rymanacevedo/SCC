import {
  reportAcknowledgementSchema,
  type SanitizedErrorTelemetry,
  type SanitizedUserIssueReport,
} from '../shared/errorReporting.ts';
import type { FailureCode, Result } from '../shared/result.ts';
import {
  AUTH_PATHS,
  JOB_SEARCH_PATH,
  ROLE_IDEAS_PATH,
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
  type JobSearchRequest,
  jobSearchResponseSchema,
} from '../shared/schemas/jobs.ts';
import {
  BoundedRoleIdeasSchema,
  type RoleIdeasRequest,
} from '../shared/schemas/role-ideas.ts';
import {
  cancelCodeResponseSchema,
  deleteTimelineResponseSchema,
  OWNER_HEADER,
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
import { ownerTag } from './timeline/owner-tag.ts';
import {
  emailCodeFetch,
  fetchJobSearch,
  fetchRoleIdeas,
  fetchSuggestions,
} from './visitor.ts';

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
  options?: { keepalive?: boolean },
) =>
  call(
    path,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
      ...(options?.keepalive ? { keepalive: true } : {}),
    },
    schema,
    signal,
    send,
  );
type Send = typeof fetchSuggestions;
function asOwnerOf(owner: string | undefined): Send {
  return (path, init) => {
    const headers = new Headers(init?.headers);
    headers.set(OWNER_HEADER, owner ?? '');
    return fetch(path, { ...init, headers });
  };
}
const get = <T>(
  path: string,
  schema: z.ZodMiniType<T>,
  signal: AbortSignal | undefined,
  send: Send,
) => call(path, { method: 'GET' }, schema, signal, send);
export const createSummaries = (input: SummaryRequest, signal?: AbortSignal) =>
  post('/api/summaries', input, SummarySchema, signal, fetchSuggestions);
export const createSkills = (input: GenerationRequest, signal?: AbortSignal) =>
  post('/api/skills', input, SkillsSchema, signal, fetchSuggestions);
export const createExperience = (
  input: GenerationRequest,
  signal?: AbortSignal,
) => post('/api/experience', input, ExperienceSchema, signal, fetchSuggestions);
export const searchJobs = (input: JobSearchRequest, signal?: AbortSignal) =>
  post(JOB_SEARCH_PATH, input, jobSearchResponseSchema, signal, fetchJobSearch);
export const brainstormRoleIdeas = (
  input: RoleIdeasRequest,
  signal?: AbortSignal,
) =>
  post(ROLE_IDEAS_PATH, input, BoundedRoleIdeasSchema, signal, fetchRoleIdeas);
export const reportError = (
  input: SanitizedErrorTelemetry,
  signal?: AbortSignal,
) => post('/api/errors', input, reportAcknowledgementSchema, signal);
export const reportIssue = (
  input: SanitizedUserIssueReport,
  signal?: AbortSignal,
) => post('/api/report-issue', input, reportAcknowledgementSchema, signal);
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
export type SessionEndedListener = (code?: string, sentAt?: number) => void;
const sessionEndListeners = new Set<SessionEndedListener>();
export function onSessionEnded(listener: SessionEndedListener) {
  sessionEndListeners.add(listener);
  return () => {
    sessionEndListeners.delete(listener);
  };
}
async function asOwner<R extends Result<unknown>>(
  request: (send: Send) => Promise<R>,
) {
  const sentUnder = ownerTag.held();
  const sentAt = Date.now();
  const result = await request(asOwnerOf(sentUnder?.owner));
  if (
    !result.ok &&
    result.status === 401 &&
    ownerTag.held()?.generation === sentUnder?.generation
  )
    for (const listener of sessionEndListeners) listener(result.code, sentAt);
  return result;
}
type Activity = { background?: boolean };
const withActivity = (path: string, { background = false }: Activity) =>
  background ? `${path}?background=1` : path;

export type SaveVersionResult = Result<
  z.infer<typeof saveVersionResponseSchema>
> & { latest?: ResumeVersion | null };
async function sendSave(
  input: SaveVersionRequest,
  signal: AbortSignal | undefined,
  activity: Activity,
  send: Send,
): Promise<SaveVersionResult> {
  const refused: { latest: ResumeVersion | null } = { latest: null };
  const result = await post(
    withActivity(TIMELINE_VERSIONS_PATH, activity),
    input,
    saveVersionResponseSchema,
    signal,
    async (path, init) => {
      const response = await send(path, init);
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
) => asOwner((send) => sendSave(input, signal, activity, send));
export const readTimeline = (activity: Activity = {}, signal?: AbortSignal) =>
  asOwner((send) =>
    get(
      withActivity(TIMELINE_PATH, activity),
      timelineResponseSchema,
      signal,
      send,
    ),
  );
export const readVersion = (
  versionId: string,
  signal?: AbortSignal,
  activity: Activity = {},
) =>
  asOwner((send) =>
    get(
      withActivity(timelineVersionPath(versionId), activity),
      resumeSnapshotResponseSchema,
      signal,
      send,
    ),
  );
export const deleteVersion = (
  versionId: string,
  baseVersionId: string,
  signal?: AbortSignal,
) =>
  asOwner((send) =>
    call(
      `${timelineVersionPath(versionId)}?baseVersionId=${encodeURIComponent(baseVersionId)}`,
      { method: 'DELETE' },
      deleteVersionResponseSchema,
      signal,
      send,
    ),
  );
export const deleteTimeline = (signal?: AbortSignal) =>
  asOwner((send) =>
    call(
      TIMELINE_PATH,
      { method: 'DELETE' },
      deleteTimelineResponseSchema,
      signal,
      send,
    ),
  );
export const signOut = (
  owner: string | undefined = ownerTag.read(),
  signal?: AbortSignal,
) =>
  post(
    AUTH_PATHS.signOut,
    {},
    signOutResponseSchema,
    signal,
    asOwnerOf(owner),
    { keepalive: true },
  );
