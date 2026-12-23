import type { LanguageModelUsage } from 'ai';
import { z } from 'zod';
import type { ModelPricing } from './roster.ts';

export const tokenUsageSchema = z.object({
  inputTokens: z.number(),
  outputTokens: z.number(),
  cachedInputTokens: z.number().optional(),
  reasoningTokens: z.number().optional(),
});

export type TokenUsage = z.infer<typeof tokenUsageSchema>;

export function extractUsage(
  usage: LanguageModelUsage,
): TokenUsage | undefined {
  if (usage.inputTokens === undefined || usage.outputTokens === undefined) {
    return undefined;
  }
  const cacheReadTokens = usage.inputTokenDetails?.cacheReadTokens;
  const reasoningTokens = usage.outputTokenDetails?.reasoningTokens;
  return {
    inputTokens: usage.inputTokens,
    outputTokens: usage.outputTokens,
    ...(cacheReadTokens !== undefined
      ? { cachedInputTokens: cacheReadTokens }
      : {}),
    ...(reasoningTokens !== undefined ? { reasoningTokens } : {}),
  };
}

/** Charges every input token at the full uncached published rate for production cost bars. */
export function worstCaseCostUsd(
  usage: TokenUsage,
  pricing: ModelPricing,
): number {
  return (
    (usage.inputTokens * pricing.input + usage.outputTokens * pricing.output) /
    1_000_000
  );
}

/** Applies prompt-cache discounts (clamped safely) and returns 0 on free-tier calls. */
export function actualCostUsd(
  usage: TokenUsage,
  pricing: ModelPricing,
  options: { freeTier?: boolean } = {},
): number {
  if (options.freeTier) return 0;
  const cached = Math.min(
    Math.max(usage.cachedInputTokens ?? 0, 0),
    Math.max(usage.inputTokens, 0),
  );
  const uncached = Math.max(usage.inputTokens - cached, 0);
  const cachedRate = pricing.cachedInput ?? pricing.input;
  return (
    (uncached * pricing.input +
      cached * cachedRate +
      usage.outputTokens * pricing.output) /
    1_000_000
  );
}

export function estimateMaxRunCost({
  generationCalls,
  maxInputTokensPerGen,
  maxOutputTokensPerGen,
  generatorPricing,
  judgeCalls,
  maxInputTokensPerJudge,
  maxOutputTokensPerJudge,
  judgePricing,
  judgeFreeTier = false,
}: {
  generationCalls: number;
  maxInputTokensPerGen: number;
  maxOutputTokensPerGen: number;
  generatorPricing?: ModelPricing;
  judgeCalls: number;
  maxInputTokensPerJudge: number;
  maxOutputTokensPerJudge: number;
  judgePricing?: ModelPricing;
  judgeFreeTier?: boolean;
}): { generationUsd: number; judgeUsd: number; totalUsd: number } {
  if (generationCalls > 0 && !generatorPricing) {
    throw new Error(
      'Cannot estimate run cost: generator model has no published pricing.',
    );
  }
  if (judgeCalls > 0 && !judgeFreeTier && !judgePricing) {
    throw new Error(
      'Cannot estimate run cost: paid judge model has no published pricing.',
    );
  }
  const generationUsd =
    generationCalls > 0 && generatorPricing
      ? generationCalls *
        worstCaseCostUsd(
          {
            inputTokens: maxInputTokensPerGen,
            outputTokens: maxOutputTokensPerGen,
          },
          generatorPricing,
        )
      : 0;
  const judgeUsd =
    judgeCalls > 0 && !judgeFreeTier && judgePricing
      ? judgeCalls *
        worstCaseCostUsd(
          {
            inputTokens: maxInputTokensPerJudge,
            outputTokens: maxOutputTokensPerJudge,
          },
          judgePricing,
        )
      : 0;
  return {
    generationUsd,
    judgeUsd,
    totalUsd: generationUsd + judgeUsd,
  };
}

export function assertCostGuardrails({
  estimatedUsd,
  maxCostUsd,
  judgeCalls,
  judgeFreeTier,
  allowPaidJudge,
}: {
  estimatedUsd: number;
  maxCostUsd: number;
  judgeCalls: number;
  judgeFreeTier: boolean;
  allowPaidJudge: boolean;
}): void {
  if (judgeCalls > 0 && !judgeFreeTier && !allowPaidJudge) {
    throw new Error(
      'Paid judge calls require --allow-paid-judge (use a free-tier Gemini judge on synthetic fixtures otherwise).',
    );
  }
  if (estimatedUsd > maxCostUsd) {
    throw new Error(
      `Estimated max run cost ($${estimatedUsd.toFixed(4)}) exceeds --max-cost ($${maxCostUsd.toFixed(4)}).`,
    );
  }
}
