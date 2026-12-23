import { describe, expect, test } from 'bun:test';
import {
  actualCostUsd,
  assertCostGuardrails,
  estimateMaxRunCost,
  extractUsage,
  tokenUsageSchema,
  worstCaseCostUsd,
} from './cost.ts';

describe('extractUsage', () => {
  test('extracts input, output, cached input, and zero reasoning tokens', () => {
    expect(
      extractUsage({
        inputTokens: 1000,
        outputTokens: 200,
        totalTokens: 1200,
        inputTokenDetails: {
          noCacheTokens: 400,
          cacheReadTokens: 600,
          cacheWriteTokens: 0,
        },
        outputTokenDetails: {
          textTokens: 200,
          reasoningTokens: 0,
        },
      }),
    ).toEqual({
      inputTokens: 1000,
      outputTokens: 200,
      cachedInputTokens: 600,
      reasoningTokens: 0,
    });
  });

  test('preserves positive reasoningTokens and omits it when undefined', () => {
    expect(
      extractUsage({
        inputTokens: 1000,
        outputTokens: 1558,
        totalTokens: 2558,
        inputTokenDetails: {
          noCacheTokens: 1000,
          cacheReadTokens: undefined,
          cacheWriteTokens: undefined,
        },
        outputTokenDetails: {
          textTokens: 544,
          reasoningTokens: 1014,
        },
      }),
    ).toEqual({
      inputTokens: 1000,
      outputTokens: 1558,
      reasoningTokens: 1014,
    });

    const withoutReasoning = extractUsage({
      inputTokens: 100,
      outputTokens: 45,
      totalTokens: 145,
      inputTokenDetails: {
        noCacheTokens: 100,
        cacheReadTokens: undefined,
        cacheWriteTokens: undefined,
      },
      outputTokenDetails: {
        textTokens: 45,
        reasoningTokens: undefined,
      },
    });
    expect(withoutReasoning).toEqual({
      inputTokens: 100,
      outputTokens: 45,
    });
    expect(withoutReasoning).toBeDefined();
    expect('reasoningTokens' in (withoutReasoning ?? {})).toBe(false);
  });

  test('returns undefined when input or output tokens are missing', () => {
    expect(
      extractUsage({
        inputTokens: undefined,
        outputTokens: 10,
        totalTokens: undefined,
        inputTokenDetails: {
          noCacheTokens: undefined,
          cacheReadTokens: undefined,
          cacheWriteTokens: undefined,
        },
        outputTokenDetails: {
          textTokens: undefined,
          reasoningTokens: undefined,
        },
      }),
    ).toBeUndefined();
  });
});

describe('tokenUsageSchema', () => {
  test('parses legacy and reasoning-token usage objects', () => {
    expect(
      tokenUsageSchema.parse({ inputTokens: 1000, outputTokens: 200 }),
    ).toEqual({
      inputTokens: 1000,
      outputTokens: 200,
    });
    expect(
      tokenUsageSchema.parse({
        inputTokens: 100,
        outputTokens: 45,
        reasoningTokens: 0,
      }),
    ).toEqual({ inputTokens: 100, outputTokens: 45, reasoningTokens: 0 });
    expect(
      tokenUsageSchema.parse({
        inputTokens: 1000,
        outputTokens: 1558,
        reasoningTokens: 1014,
      }),
    ).toEqual({ inputTokens: 1000, outputTokens: 1558, reasoningTokens: 1014 });
  });
});

describe('cost calculations', () => {
  const luna = { input: 0.1, output: 0.5, cachedInput: 0.01 };

  test('worstCaseCostUsd charges full uncached rates', () => {
    expect(
      worstCaseCostUsd(
        { inputTokens: 10_000, outputTokens: 2000, cachedInputTokens: 8000 },
        luna,
      ),
    ).toBeCloseTo(0.002, 10);
  });

  test('actualCostUsd applies cached discounts, clamps bounds, and returns 0 for free tier', () => {
    expect(
      actualCostUsd(
        { inputTokens: 10_000, outputTokens: 2000, cachedInputTokens: 8000 },
        luna,
      ),
    ).toBeCloseTo(0.00128, 10);

    expect(
      actualCostUsd(
        { inputTokens: 10_000, outputTokens: 2000, cachedInputTokens: 20_000 },
        luna,
      ),
    ).toBeCloseTo(0.0011, 10);

    expect(
      actualCostUsd(
        { inputTokens: 10_000, outputTokens: 2000, cachedInputTokens: -500 },
        luna,
      ),
    ).toBeCloseTo(0.002, 10);

    expect(
      actualCostUsd(
        { inputTokens: 10_000, outputTokens: 2000 },
        { input: 0.3, output: 2.5, cachedInput: 0.03 },
        { freeTier: true },
      ),
    ).toBe(0);
  });
});

describe('estimateMaxRunCost', () => {
  test('computes generation and judge worst-case budgets and respects freeTier', () => {
    const freeJudge = estimateMaxRunCost({
      generationCalls: 30,
      maxInputTokensPerGen: 10_000,
      maxOutputTokensPerGen: 6000,
      generatorPricing: { input: 0.1, output: 0.5 },
      judgeCalls: 30,
      maxInputTokensPerJudge: 10_000,
      maxOutputTokensPerJudge: 4000,
      judgePricing: { input: 0.3, output: 2.5 },
      judgeFreeTier: true,
    });
    expect(freeJudge.generationUsd).toBeCloseTo(0.12, 10);
    expect(freeJudge.judgeUsd).toBe(0);
    expect(freeJudge.totalUsd).toBeCloseTo(0.12, 10);

    const paidJudge = estimateMaxRunCost({
      generationCalls: 10,
      maxInputTokensPerGen: 10_000,
      maxOutputTokensPerGen: 1000,
      generatorPricing: { input: 0.1, output: 0.5 },
      judgeCalls: 10,
      maxInputTokensPerJudge: 10_000,
      maxOutputTokensPerJudge: 2000,
      judgePricing: { input: 0.3, output: 2.5 },
      judgeFreeTier: false,
    });
    expect(paidJudge.generationUsd).toBeCloseTo(0.015, 10);
    expect(paidJudge.judgeUsd).toBeCloseTo(0.08, 10);
    expect(paidJudge.totalUsd).toBeCloseTo(0.095, 10);
  });

  test('throws when a paid model lacks pricing', () => {
    expect(() =>
      estimateMaxRunCost({
        generationCalls: 1,
        maxInputTokensPerGen: 1000,
        maxOutputTokensPerGen: 1000,
        judgeCalls: 0,
        maxInputTokensPerJudge: 0,
        maxOutputTokensPerJudge: 0,
      }),
    ).toThrow('generator');

    expect(() =>
      estimateMaxRunCost({
        generationCalls: 0,
        maxInputTokensPerGen: 0,
        maxOutputTokensPerGen: 0,
        judgeCalls: 1,
        maxInputTokensPerJudge: 1000,
        maxOutputTokensPerJudge: 1000,
        judgeFreeTier: false,
      }),
    ).toThrow('judge');
  });
});

describe('assertCostGuardrails', () => {
  test('allows runs within budget on a free-tier judge or with explicit paid opt-in', () => {
    expect(() =>
      assertCostGuardrails({
        estimatedUsd: 0.2,
        maxCostUsd: 0.25,
        judgeCalls: 30,
        judgeFreeTier: true,
        allowPaidJudge: false,
      }),
    ).not.toThrow();

    expect(() =>
      assertCostGuardrails({
        estimatedUsd: 0.2,
        maxCostUsd: 0.25,
        judgeCalls: 30,
        judgeFreeTier: false,
        allowPaidJudge: true,
      }),
    ).not.toThrow();
  });

  test('rejects paid judge calls without opt-in and runs exceeding maxCostUsd', () => {
    expect(() =>
      assertCostGuardrails({
        estimatedUsd: 0.1,
        maxCostUsd: 0.25,
        judgeCalls: 1,
        judgeFreeTier: false,
        allowPaidJudge: false,
      }),
    ).toThrow('--allow-paid-judge');

    expect(() =>
      assertCostGuardrails({
        estimatedUsd: 0.3,
        maxCostUsd: 0.25,
        judgeCalls: 1,
        judgeFreeTier: true,
        allowPaidJudge: false,
      }),
    ).toThrow('--max-cost');
  });
});
