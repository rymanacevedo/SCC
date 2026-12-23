import { describe, expect, test } from 'bun:test';
import type { EvalCredentialNeed } from './env.ts';
import { runCli } from './run.eval.ts';

function captureIo() {
  let out = '';
  let err = '';
  return {
    stdout: (text: string) => {
      out += text;
    },
    stderr: (text: string) => {
      err += text;
    },
    get out() {
      return out;
    },
    get err() {
      return err;
    },
  };
}

const STOP_AFTER_CREDENTIALS = new Error('stopped-at-credentials');

function spyCredentials() {
  const calls: EvalCredentialNeed[] = [];
  return {
    calls,
    loadCredentials: async (_repoDir: string, need: EvalCredentialNeed) => {
      calls.push(need);
      throw STOP_AFTER_CREDENTIALS;
    },
  };
}

describe('runCli', () => {
  test('prints usage on missing or unknown subcommand', async () => {
    const io = captureIo();
    const code = await runCli([], io);
    expect(code).toBe(2);
    expect(io.err).toContain('Usage:');
    expect(io.err).toContain('job-match');
    expect(io.err).toContain('role-ideas');
    expect(io.err).toContain('summaries');
    expect(io.err).toContain('skills');
  });

  test('prints pre-flight estimate and aborts on --max-cost before loading credentials', async () => {
    for (const args of [
      ['job-match', '--judge', 'gemini-3.5-flash-lite', '--max-cost', '0.01'],
      ['role-ideas', '--judge', 'gemini-3.5-flash-lite', '--max-cost', '0.01'],
      ['summaries', '--max-cost', '0.01'],
      ['skills', '--judge', 'gemini-3.5-flash-lite', '--max-cost', '0.01'],
    ]) {
      const io = captureIo();
      const creds = spyCredentials();
      const code = await runCli(args, {
        ...io,
        loadCredentials: creds.loadCredentials,
        now: () => new Date('2026-12-23T00:00:00Z'),
      });
      expect(code).toBe(2);
      expect(io.out).toContain('Pre-flight cost estimate');
      expect(io.out).toContain('total worst-case:');
      expect(io.err).toContain('exceeds --max-cost');
      expect(creds.calls).toHaveLength(0);
    }
  });

  test('aborts on paid judge without --allow-paid-judge before loading credentials', async () => {
    for (const args of [
      ['job-match', '--judge', 'gemini-2.5-flash-lite', '--max-cost', '5'],
      ['role-ideas', '--judge', 'gemini-2.5-flash-lite', '--max-cost', '5'],
      ['skills', '--judge', 'gemini-2.5-flash-lite', '--max-cost', '5'],
    ]) {
      const io = captureIo();
      const creds = spyCredentials();
      const code = await runCli(args, {
        ...io,
        loadCredentials: creds.loadCredentials,
        now: () => new Date('2026-12-23T00:00:00Z'),
      });
      expect(code).toBe(2);
      expect(io.err).toContain('--allow-paid-judge');
      expect(creds.calls).toHaveLength(0);
    }
  });

  test('rejects alias self-judging before loading credentials', async () => {
    for (const args of [
      [
        'job-match',
        '--model',
        'gemini-3.5-flash-lite',
        '--judge',
        'gemini-2.5-flash',
      ],
      [
        'skills',
        '--model',
        'gemini-3.5-flash-lite',
        '--judge',
        'gemini-2.5-flash',
      ],
    ]) {
      const io = captureIo();
      const creds = spyCredentials();
      const code = await runCli(args, {
        ...io,
        loadCredentials: creds.loadCredentials,
        now: () => new Date('2026-12-23T00:00:00Z'),
      });
      expect(code).toBe(2);
      expect(io.err).toContain('must differ');
      expect(creds.calls).toHaveLength(0);
    }
  });

  test('rejects non-Gemini --judge even with --allow-paid-judge before loading credentials', async () => {
    for (const args of [
      [
        'job-match',
        '--model',
        'gemini-3.5-flash-lite',
        '--judge',
        'gpt-6-luna',
        '--allow-paid-judge',
        '--max-cost',
        '5',
      ],
      [
        'skills',
        '--model',
        'gemini-3.5-flash-lite',
        '--judge',
        'gpt-6-luna',
        '--allow-paid-judge',
        '--max-cost',
        '5',
      ],
    ]) {
      const io = captureIo();
      const creds = spyCredentials();
      const code = await runCli(args, {
        ...io,
        loadCredentials: creds.loadCredentials,
        now: () => new Date('2026-12-23T00:00:00Z'),
      });
      expect(code).toBe(2);
      expect(io.err).toContain('Gemini');
      expect(creds.calls).toHaveLength(0);
    }
  });

  test('requests only required credentials per suite and smoke mode', async () => {
    const cases: { args: string[]; expected: EvalCredentialNeed }[] = [
      {
        args: ['summaries', '--smoke'],
        expected: { openai: true, gemini: false },
      },
      {
        args: ['skills', '--smoke'],
        expected: { openai: true, gemini: false },
      },
      {
        args: ['job-match', '--smoke'],
        expected: { openai: true, gemini: false },
      },
      {
        args: ['role-ideas', '--smoke'],
        expected: { openai: true, gemini: false },
      },
      {
        args: ['role-ideas', '--judge', 'gemini-3.5-flash-lite'],
        expected: { openai: true, gemini: true },
      },
      {
        args: ['skills', '--judge', 'gemini-3.5-flash-lite'],
        expected: { openai: true, gemini: true },
      },
      {
        args: ['job-match', '--judge', 'gemini-3.5-flash-lite'],
        expected: { openai: true, gemini: true },
      },
      {
        args: ['summaries', '--model', 'gemini-3.5-flash-lite', '--smoke'],
        expected: { openai: false, gemini: true },
      },
    ];

    for (const { args, expected } of cases) {
      const io = captureIo();
      const creds = spyCredentials();
      const code = await runCli(args, {
        ...io,
        loadCredentials: creds.loadCredentials,
        resolveCacheRoot: async () => '/tmp/unused-cache-root',
        now: () => new Date('2026-12-23T00:00:00Z'),
      });
      expect(code).toBe(2);
      expect(io.err).toContain('stopped-at-credentials');
      expect(creds.calls).toEqual([expected]);
    }
  });

  test('resolves shared eval cache root before running suites', async () => {
    let cacheCalls = 0;
    const io = captureIo();
    const creds = spyCredentials();
    await runCli(['summaries', '--smoke'], {
      ...io,
      loadCredentials: creds.loadCredentials,
      resolveCacheRoot: async () => {
        cacheCalls += 1;
        return '/tmp/shared-eval-cache';
      },
      now: () => new Date('2026-12-23T00:00:00Z'),
    });
    expect(cacheCalls).toBe(1);
    expect(creds.calls).toEqual([{ openai: true, gemini: false }]);
  });
});
