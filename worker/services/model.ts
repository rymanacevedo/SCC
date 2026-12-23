import { createOpenAI } from '@ai-sdk/openai';
import type { LanguageModel } from 'ai';
import type { OpenAiEnvSchema } from '../lib/environment.ts';

export const DEFAULT_MODEL = 'gpt-6-luna' as const;

export type ModelUse = 'section' | 'job-match';

export function resolveModel(
  {
    OPENAI_API_KEY,
    OPENAI_BASE_URL,
    OPENAI_MODEL,
    JOBS_OPENAI_MODEL,
  }: OpenAiEnvSchema,
  use: ModelUse = 'section',
): LanguageModel {
  const openai = createOpenAI({
    apiKey: OPENAI_API_KEY,
    baseURL: OPENAI_BASE_URL,
  });

  const override = use === 'job-match' ? JOBS_OPENAI_MODEL : undefined;
  return openai(override ?? OPENAI_MODEL ?? DEFAULT_MODEL);
}
