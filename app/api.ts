import {
  reportAcknowledgementSchema,
  type SanitizedErrorTelemetry,
  type SanitizedUserIssueReport,
} from '../shared/errorReporting.ts';
import type { FailureCode, Result } from '../shared/result.ts';
import { AUTH_PATHS, TIMELINE_VERSIONS_PATH } from '../shared/routes.ts';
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
  type SaveVersionRequest,
  saveVersionResponseSchema,
  verifyCodeResponseSchema,
} from '../shared/schemas/timeline.ts';
import type { z } from '../shared/zod.ts';
import { fetchSuggestions } from './visitor.ts';

const failureCodeByStatus: Record<number, FailureCode> = {
  400: 'validation',
  403: 'forbidden',
  404: 'not-found',
  405: 'method',
  415: 'media-type',
  429: 'rate-limited',
};
async function post<T>(
  path: string,
  body: unknown,
  schema: z.ZodMiniType<T>,
  signal?: AbortSignal,
  send: typeof fetchSuggestions = fetch,
): Promise<Result<T>> {
  try {
    const response = await send(path, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
      signal,
    });
    if (!response.ok) {
      const retryAfter = response.headers.get('Retry-After');
      return {
        ok: false,
        error: failureCodeByStatus[response.status] ?? 'server',
        status: response.status,
        ...(retryAfter === null ? {} : { retryAfter }),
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
export const requestCode = (input: { email: string }, signal?: AbortSignal) =>
  post(AUTH_PATHS.requestCode, input, requestCodeResponseSchema, signal);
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
