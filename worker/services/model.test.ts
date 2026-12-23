import { afterEach, describe, expect, test } from 'bun:test';
import { generateText } from 'ai';
import { requestBodyText, requestUrl } from '../../test/request-text.ts';
import { validateOpenAiEnvironment } from '../lib/environment.ts';
import { type ModelUse, resolveModel } from './model.ts';

const originalFetch = globalThis.fetch;
afterEach(() => {
  globalThis.fetch = originalFetch;
});

async function providerRequest(env: Record<string, string>, use?: ModelUse) {
  const requests: { url: string; model: unknown }[] = [];
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    requests.push({
      url: requestUrl(input),
      model: JSON.parse(requestBodyText(init?.body)).model,
    });
    return Response.json({ error: { message: 'stub' } }, { status: 400 });
  }) as unknown as typeof fetch;
  await generateText({
    model: resolveModel(validateOpenAiEnvironment(env), use),
    prompt: 'hello',
    maxRetries: 0,
  }).catch(() => {});
  return requests;
}

describe('resolveModel', () => {
  test('asks OpenAI for gpt-6-luna when OPENAI_MODEL is unset', async () => {
    expect(await providerRequest({ OPENAI_API_KEY: 'openai-123' })).toEqual([
      { url: 'https://api.openai.com/v1/responses', model: 'gpt-6-luna' },
    ]);
  });

  test('uses the configured model id and base URL when provided', async () => {
    expect(
      await providerRequest({
        OPENAI_API_KEY: 'openai-123',
        OPENAI_BASE_URL: 'http://localhost:11434/v1',
        OPENAI_MODEL: 'llama3.1',
      }),
    ).toEqual([
      { url: 'http://localhost:11434/v1/responses', model: 'llama3.1' },
    ]);
  });

  test.each([
    [
      'JOBS_OPENAI_MODEL first',
      { JOBS_OPENAI_MODEL: 'jobs-model', OPENAI_MODEL: 'section-model' },
      'jobs-model',
    ],
    ['OPENAI_MODEL next', { OPENAI_MODEL: 'section-model' }, 'section-model'],
    ['gpt-6-luna last', {}, 'gpt-6-luna'],
  ])('a job match asks for %s', async (_order, models, expected) => {
    const [request] = await providerRequest(
      { OPENAI_API_KEY: 'openai-123', ...models },
      'job-match',
    );
    expect(request.model).toBe(expected);
  });

  test('Section generation ignores JOBS_OPENAI_MODEL', async () => {
    const [request] = await providerRequest({
      OPENAI_API_KEY: 'openai-123',
      JOBS_OPENAI_MODEL: 'jobs-model',
    });
    expect(request.model).toBe('gpt-6-luna');
  });
});
