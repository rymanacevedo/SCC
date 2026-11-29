import { describe, expect, test } from 'bun:test';
import { buildEvalName, modelRoster } from './roster.ts';

describe('modelRoster', () => {
  test('each bake-off entry builds the provider model it names', () => {
    const models = modelRoster.map((entry) => {
      const model = entry.createModel({
        OPENAI_API_KEY: 'openai-test',
        GEMINI_API_KEY: 'gemini-test',
      });
      if (typeof model === 'string') throw new Error('expected a model');
      return [model.provider, model.modelId];
    });

    expect(models).toEqual([
      ['openai.responses', 'gpt-5-nano'],
      ['google.generative-ai', 'gemini-2.5-flash-lite'],
      ['google.generative-ai', 'gemini-2.5-flash'],
    ]);
  });

  test('builds eval row names as section plus model', () => {
    expect(buildEvalName('Summaries', 'gemini-2.5-flash-lite')).toBe(
      'Summaries — gemini-2.5-flash-lite',
    );
  });
});
