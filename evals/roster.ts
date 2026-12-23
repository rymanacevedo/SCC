import { createGoogleGenerativeAI } from '@ai-sdk/google';
import { createOpenAI } from '@ai-sdk/openai';
import type { LanguageModel } from 'ai';
import type { EvalEnvironment } from './env.ts';

type OpenAiBakeOffModelId = 'gpt-6-luna';

type GeminiBakeOffModelId = 'gemini-2.5-flash-lite' | 'gemini-2.5-flash';

export type BakeOffModelId = OpenAiBakeOffModelId | GeminiBakeOffModelId;

type ModelFactory = (environment: EvalEnvironment) => LanguageModel;

/** Published USD rates per 1M tokens, before any prompt-cache discount. */
export type ModelPricing = { input: number; output: number };

export type ModelRosterEntry = {
  modelId: BakeOffModelId;
  /** Absent until someone has checked the published rates. */
  pricing?: ModelPricing;
  createModel: ModelFactory;
};

const createOpenAiModel = (modelId: OpenAiBakeOffModelId): ModelFactory => {
  return (environment) =>
    createOpenAI({
      apiKey: environment.OPENAI_API_KEY,
    })(modelId);
};

export const createGeminiModel = (modelId: string): ModelFactory => {
  return (environment) =>
    createGoogleGenerativeAI({
      apiKey: environment.GEMINI_API_KEY,
    })(modelId);
};

export const modelRoster: ModelRosterEntry[] = [
  {
    modelId: 'gpt-6-luna',
    pricing: { input: 0.1, output: 0.5 },
    createModel: createOpenAiModel('gpt-6-luna'),
  },
  {
    modelId: 'gemini-2.5-flash-lite',
    createModel: createGeminiModel('gemini-2.5-flash-lite'),
  },
  {
    modelId: 'gemini-2.5-flash',
    createModel: createGeminiModel('gemini-2.5-flash'),
  },
];

export function buildEvalName(section: string, modelId: BakeOffModelId) {
  return `${section} — ${modelId}`;
}
