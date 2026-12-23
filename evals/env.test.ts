import { afterEach, describe, expect, test } from 'bun:test';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  loadEvalCredentials,
  loadEvalEnvironment,
  readEvalEnvironment,
} from './env.ts';

const tempDirs: string[] = [];

afterEach(async () => {
  await Promise.all(
    tempDirs.splice(0).map((dir) => rm(dir, { recursive: true })),
  );
});

describe('loadEvalEnvironment', () => {
  test('loads OpenAI and Gemini keys from the backend local secrets file', async () => {
    const tempDir = await mkdtemp(join(tmpdir(), 'scc-eval-env-'));
    tempDirs.push(tempDir);

    await writeFile(
      join(tempDir, '.dev.vars'),
      ['OPENAI_API_KEY=openai-test', 'GEMINI_API_KEY=gemini-test'].join('\n'),
    );

    const env = await loadEvalEnvironment(tempDir);

    expect(env).toEqual({
      OPENAI_API_KEY: 'openai-test',
      GEMINI_API_KEY: 'gemini-test',
    });
  });

  test('reads the eval environment from process-style variables', () => {
    const env = readEvalEnvironment({
      OPENAI_API_KEY: 'openai-test',
      GEMINI_API_KEY: 'gemini-test',
      UNUSED_KEY: 'ignored',
    });

    expect(env).toEqual({
      OPENAI_API_KEY: 'openai-test',
      GEMINI_API_KEY: 'gemini-test',
    });
  });
});

describe('loadEvalCredentials', () => {
  test('validates only the requested OpenAI key for no-judge runs', async () => {
    const tempDir = await mkdtemp(join(tmpdir(), 'scc-eval-env-'));
    tempDirs.push(tempDir);

    await writeFile(join(tempDir, '.dev.vars'), 'OPENAI_API_KEY=openai-only\n');

    expect(await loadEvalCredentials(tempDir, { openai: true })).toEqual({
      OPENAI_API_KEY: 'openai-only',
    });
    await expect(
      loadEvalCredentials(tempDir, { openai: true, gemini: true }),
    ).rejects.toThrow('GEMINI_API_KEY');
  });

  test('validates only the requested Gemini key when OpenAI is not needed', async () => {
    const tempDir = await mkdtemp(join(tmpdir(), 'scc-eval-env-'));
    tempDirs.push(tempDir);

    await writeFile(join(tempDir, '.dev.vars'), 'GEMINI_API_KEY=gemini-only\n');

    expect(await loadEvalCredentials(tempDir, { gemini: true })).toEqual({
      GEMINI_API_KEY: 'gemini-only',
    });
  });
});
