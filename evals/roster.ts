import { createGoogleGenerativeAI } from '@ai-sdk/google';
import { createOpenAI } from '@ai-sdk/openai';
import type { LanguageModel } from 'ai';
import type { EvalEnvironment } from './env.ts';

type OpenAiBakeOffModelId = 'gpt-6-luna';

type GeminiBakeOffModelId =
  | 'gemini-3.5-flash-lite'
  | 'gemini-3.8-flash'
  | 'gemini-2.5-flash-lite';

export type BakeOffModelId = OpenAiBakeOffModelId | GeminiBakeOffModelId;

export type ModelProvider = 'openai' | 'gemini';

type ModelFactory = (environment: EvalEnvironment) => LanguageModel;

/** Published USD rates per 1M tokens, before any prompt-cache discount. */
export type ModelPricing = {
  input: number;
  output: number;
  cachedInput?: number;
};

export type ModelRosterEntry = {
  modelId: BakeOffModelId;
  provider: ModelProvider;
  /** Whether the model is eligible for free-tier API judging on synthetic fixtures. */
  freeTierEligible?: boolean;
  /** Absent until someone has checked the published rates. */
  pricing?: ModelPricing;
  createModel: ModelFactory;
};

/** Deprecated or aliased model IDs mapped to their canonical routing target. */
export const MODEL_ALIASES = {
  'gemini-2.5-flash': 'gemini-3.5-flash-lite',
} as const;

export function resolveModelId(id: string): string {
  return Object.hasOwn(MODEL_ALIASES, id)
    ? MODEL_ALIASES[id as keyof typeof MODEL_ALIASES]
    : id;
}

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

export function assertGeminiJudgeModel(id: string): string {
  const canonicalId = resolveModelId(id);
  const entry = findModelEntry(canonicalId);
  if (entry && entry.provider !== 'gemini') {
    throw new Error(
      `Unsupported judge model "${canonicalId}" (provider "${entry.provider}"). Only Gemini models are supported as judges.`,
    );
  }
  return canonicalId;
}

export const createJudgeModel = (modelId: string): ModelFactory =>
  createGeminiModel(assertGeminiJudgeModel(modelId));

export const modelRoster: ModelRosterEntry[] = [
  {
    modelId: 'gpt-6-luna',
    provider: 'openai',
    pricing: { input: 0.1, output: 0.5, cachedInput: 0.01 },
    createModel: createOpenAiModel('gpt-6-luna'),
  },
  {
    modelId: 'gemini-3.5-flash-lite',
    provider: 'gemini',
    freeTierEligible: true,
    pricing: { input: 0.3, output: 2.5, cachedInput: 0.03 },
    createModel: createGeminiModel('gemini-3.5-flash-lite'),
  },
  {
    modelId: 'gemini-3.8-flash',
    provider: 'gemini',
    freeTierEligible: true,
    // Pricing absent until published paid rates are verified.
    createModel: createGeminiModel('gemini-3.8-flash'),
  },
  {
    modelId: 'gemini-2.5-flash-lite',
    provider: 'gemini',
    pricing: { input: 0.1, output: 0.4, cachedInput: 0.01 },
    createModel: createGeminiModel('gemini-2.5-flash-lite'),
  },
];

export function findModelEntry(id: string): ModelRosterEntry | undefined {
  const canonicalId = resolveModelId(id);
  return modelRoster.find(({ modelId }) => modelId === canonicalId);
}

export function buildEvalName(section: string, modelId: BakeOffModelId) {
  return `${section} — ${modelId}`;
}
