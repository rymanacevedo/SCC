import { describe, expect, test } from 'bun:test';
import {
  buildEvalName,
  createJudgeModel,
  findModelEntry,
  MODEL_ALIASES,
  modelRoster,
  resolveModelId,
} from './roster.ts';

describe('modelRoster', () => {
  test('each bake-off entry builds the provider model it names', () => {
    const models = modelRoster.map((entry) => {
      const model = entry.createModel({
        OPENAI_API_KEY: 'openai-test',
        GEMINI_API_KEY: 'gemini-test',
      });
      if (typeof model === 'string') throw new Error('expected a model');
      return [entry.provider, model.provider, model.modelId];
    });

    expect(models).toEqual([
      ['openai', 'openai.responses', 'gpt-6-luna'],
      ['gemini', 'google.generative-ai', 'gemini-3.5-flash-lite'],
      ['gemini', 'google.generative-ai', 'gemini-3.8-flash'],
      ['gemini', 'google.generative-ai', 'gemini-2.5-flash-lite'],
    ]);
  });

  test('retires gemini-2.5-flash from the roster and aliases it to gemini-3.5-flash-lite', () => {
    expect(
      modelRoster.some(({ modelId }) => String(modelId) === 'gemini-2.5-flash'),
    ).toBe(false);
    expect(MODEL_ALIASES['gemini-2.5-flash']).toBe('gemini-3.5-flash-lite');
    expect(resolveModelId('gemini-2.5-flash')).toBe('gemini-3.5-flash-lite');
    expect(resolveModelId('gpt-6-luna')).toBe('gpt-6-luna');
    expect(findModelEntry('gemini-2.5-flash')?.modelId).toBe(
      'gemini-3.5-flash-lite',
    );
    expect(findModelEntry('missing-model')).toBeUndefined();
  });

  test('marks free-tier eligibility and cached pricing rates', () => {
    expect(findModelEntry('gpt-6-luna')?.pricing).toEqual({
      input: 0.1,
      output: 0.5,
      cachedInput: 0.01,
    });
    expect(findModelEntry('gemini-3.5-flash-lite')).toMatchObject({
      provider: 'gemini',
      freeTierEligible: true,
      pricing: { input: 0.3, output: 2.5, cachedInput: 0.03 },
    });
    expect(findModelEntry('gemini-3.8-flash')).toMatchObject({
      provider: 'gemini',
      freeTierEligible: true,
    });
    expect(findModelEntry('gemini-3.8-flash')?.pricing).toBeUndefined();
    expect(findModelEntry('gemini-2.5-flash-lite')).toMatchObject({
      provider: 'gemini',
      pricing: { input: 0.1, output: 0.4, cachedInput: 0.01 },
    });
  });

  test('createJudgeModel resolves aliases to the canonical Gemini model ID', () => {
    const model = createJudgeModel('gemini-2.5-flash')({
      OPENAI_API_KEY: 'openai-test',
      GEMINI_API_KEY: 'gemini-test',
    });
    if (typeof model === 'string') throw new Error('expected a model');
    expect([model.provider, model.modelId]).toEqual([
      'google.generative-ai',
      'gemini-3.5-flash-lite',
    ]);
  });

  test('createJudgeModel rejects non-Gemini roster models cleanly', () => {
    expect(() => createJudgeModel('gpt-6-luna')).toThrow(/Gemini/i);
  });

  test('builds eval row names as section plus model', () => {
    expect(buildEvalName('Summaries', 'gemini-3.5-flash-lite')).toBe(
      'Summaries — gemini-3.5-flash-lite',
    );
  });
});
