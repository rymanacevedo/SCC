import { afterEach, describe, expect, test } from 'bun:test';
import { generateText } from 'ai';
import { requestBodyText, requestUrl } from '../../test/request-text.ts';
import { validateOpenAiEnvironment } from '../lib/environment.ts';
import { resolveModel } from './model.ts';

const originalFetch = globalThis.fetch;
afterEach(() => {
  globalThis.fetch = originalFetch;
});

async function providerRequest(env: Record<string, string>) {
  const requests: { url: string; model: unknown }[] = [];
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    requests.push({
      url: requestUrl(input),
      model: JSON.parse(requestBodyText(init?.body)).model,
    });
    return Response.json({ error: { message: 'stub' } }, { status: 400 });
  }) as unknown as typeof fetch;
  await generateText({
    model: resolveModel(validateOpenAiEnvironment(env)),
    prompt: 'hello',
    maxRetries: 0,
  }).catch(() => {});
  return requests;
}

describe('resolveModel', () => {
  test('asks OpenAI for gpt-5-nano when OPENAI_MODEL is unset', async () => {
    expect(await providerRequest({ OPENAI_API_KEY: 'openai-123' })).toEqual([
      { url: 'https://api.openai.com/v1/responses', model: 'gpt-5-nano' },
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
});
