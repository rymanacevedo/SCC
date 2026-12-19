import {
  reportAcknowledgementSchema,
  type SanitizedErrorTelemetry,
  type SanitizedUserIssueReport,
} from '../shared/errorReporting.ts';
import type { FailureCode, Result } from '../shared/result.ts';
import {
  ExperienceSchema,
  type GenerationRequest,
  SkillsSchema,
  type SummaryRequest,
  SummarySchema,
} from '../shared/schemas/generation.ts';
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
    if (!response.ok)
      return {
        ok: false,
        error: failureCodeByStatus[response.status] ?? 'server',
        status: response.status,
      };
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
