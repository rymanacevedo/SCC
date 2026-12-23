import { expect, test } from 'bun:test';
import { type FlagsEnv, readFlags, workerFlags } from './flags.ts';

const defaults = { alpha: false, beta: false, gamma: true };

function stubBinding(values: Record<string, boolean | Error>) {
  const reads: Array<[string, boolean]> = [];
  const env: FlagsEnv = {
    FLAGS: {
      getBooleanValue: (key, defaultValue) => {
        reads.push([key, defaultValue]);
        const value = values[key];
        if (value instanceof Error) return Promise.reject(value);
        return Promise.resolve(value ?? defaultValue);
      },
    },
  };
  return { env, reads };
}

test('readFlags asks for every known flag with its schema default', async () => {
  const { env, reads } = stubBinding({ alpha: true });
  expect(await readFlags(env, defaults)).toEqual({
    alpha: true,
    beta: false,
    gamma: true,
  });
  expect(reads.toSorted(([a], [b]) => a.localeCompare(b))).toEqual([
    ['alpha', false],
    ['beta', false],
    ['gamma', true],
  ]);
});

test('a failing key keeps its default while the others still resolve', async () => {
  const { env } = stubBinding({
    alpha: true,
    beta: new Error('flagship down'),
    gamma: false,
  });
  expect(await readFlags(env, defaults)).toEqual({
    alpha: true,
    beta: false,
    gamma: false,
  });
});

test('only the complete Flow setup overrides an off personalHistory flag', async () => {
  const { env } = stubBinding({ personalHistory: false });
  const model = {
    ...env,
    OPENAI_BASE_URL: 'http://127.0.0.1:8788/v1',
    OPENAI_API_KEY: 'flow-stub',
  };
  const email = {
    RESEND_BASE_URL: 'http://127.0.0.1:8788',
    RESEND_API_KEY: 'flow-stub',
  };
  expect((await workerFlags(model)).personalHistory).toBe(false);
  expect((await workerFlags({ ...env, ...email })).personalHistory).toBe(false);
  expect((await workerFlags({ ...model, ...email })).personalHistory).toBe(
    true,
  );
});

test('only the complete Flow setup overrides an off jobSearchDemo flag', async () => {
  const { env, reads } = stubBinding({ jobSearchDemo: false });
  const stubbed = {
    ...env,
    OPENAI_BASE_URL: 'http://127.0.0.1:8788/v1',
    OPENAI_API_KEY: 'flow-stub',
    USAJOBS_BASE_URL: 'http://127.0.0.1:8788',
    USAJOBS_API_KEY: 'flow-stub',
    JSEARCH_BASE_URL: 'http://127.0.0.1:8788',
    JSEARCH_API_KEY: 'flow-stub',
    JOOBLE_BASE_URL: 'http://127.0.0.1:8788',
    JOOBLE_API_KEY: 'flow-stub',
  };
  const flags = await workerFlags(stubbed);
  expect(flags.jobSearchDemo).toBe(true);
  expect(flags.personalHistory).toBe(false);
  expect(reads).toContainEqual(['jobSearchDemo', false]);

  const incomplete = Object.keys(stubbed)
    .filter((key) => key !== 'FLAGS')
    .flatMap((key) => [
      { ...stubbed, [key]: undefined },
      {
        ...stubbed,
        [key]: key.endsWith('_KEY') ? 'live-key' : 'http://127.0.0.1:9999',
      },
    ]);
  expect(incomplete).toHaveLength(16);
  for (const values of incomplete)
    expect((await workerFlags(values)).jobSearchDemo).toBe(false);
});
