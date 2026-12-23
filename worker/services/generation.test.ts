import { afterEach, beforeEach, expect, mock, spyOn, test } from 'bun:test';
import { Output } from 'ai';
import { MockLanguageModelV4 } from 'ai/test';
import { z } from 'zod';
import { createMockJsonModel } from '../../test/mock-model.ts';
import { generateStructured } from './generation.ts';

let logSpy: ReturnType<typeof spyOn<typeof console, 'log'>>;

beforeEach(() => {
  logSpy = spyOn(console, 'log').mockImplementation(() => {});
});

afterEach(() => {
  mock.restore();
});

const schema = z.object({ ok: z.boolean() });

const modelWithUsage = (
  inputTokens: number,
  outputTokens: number,
  reasoningTokens: number | undefined,
) =>
  new MockLanguageModelV4({
    doGenerate: async () => ({
      content: [{ type: 'text', text: JSON.stringify({ ok: true }) }],
      finishReason: { unified: 'stop', raw: 'stop' },
      usage: {
        inputTokens: {
          total: inputTokens,
          noCache: inputTokens,
          cacheRead: undefined,
          cacheWrite: undefined,
        },
        outputTokens: {
          total: outputTokens,
          text:
            reasoningTokens !== undefined
              ? outputTokens - reasoningTokens
              : outputTokens,
          reasoning: reasoningTokens,
        },
      },
      warnings: [],
    }),
  });

const baseOptions = {
  prompt: 'test',
  instructions: 'Return ok.',
  output: Output.object({ schema }),
  maxOutputTokens: 1000,
  deadlineMs: 5000,
  maxRetries: 0,
};

test('forwards reasoning to generateText when provided and omits it otherwise', async () => {
  const withReasoning = createMockJsonModel({ ok: true });
  await generateStructured({
    ...baseOptions,
    model: withReasoning,
    reasoning: 'low',
  });
  expect(withReasoning.doGenerateCalls[0]?.reasoning).toBe('low');

  const withoutReasoning = createMockJsonModel({ ok: true });
  await generateStructured({
    ...baseOptions,
    model: withoutReasoning,
  });
  expect(withoutReasoning.doGenerateCalls[0]?.reasoning).toBeUndefined();
});

test.each([
  ['positive reasoningTokens', 100, 1558, 1014],
  ['zero reasoningTokens', 100, 45, 0],
  ['undefined reasoningTokens', 10, 20, undefined],
])(
  'logs reasoningTokens in generation_usage for %s',
  async (_label, inputTokens, outputTokens, reasoningTokens) => {
    const model = modelWithUsage(inputTokens, outputTokens, reasoningTokens);
    await generateStructured({ ...baseOptions, model });
    expect(logSpy).toHaveBeenCalledWith({
      category: 'generation_usage',
      inputTokens,
      outputTokens,
      reasoningTokens,
    });
  },
);
