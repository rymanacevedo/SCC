import { describe, expect, test } from 'bun:test';
import {
  existsSync,
  mkdirSync,
  readFileSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { join } from 'node:path';
import { checkEnvironment } from './environment-check.ts';
import {
  SPAWN_TIMEOUT,
  useEnvironmentProjects,
} from './environment-fixture.ts';
import {
  type CommandRequest,
  type CommandRunner,
  formatSyncPlan,
  mergeDotEnvFile,
  parseBwsSecretsJson,
  planCloudflareSync,
  pullLocalSecrets,
  readSecretsConfig,
  syncCloudflareSecrets,
  validateTargetSecrets,
} from './secrets.ts';

const project = useEnvironmentProjects();

const VALID_PEPPER = 'pepper-value-with-at-least-32-characters-12345';
const VALID_WEBHOOK_SECRET = 'whsec_MfKQ9r8GKYqrTwjUPD8ILPZIo2LaLaSw';
const JOB_PROVIDER_SECRETS = {
  JOOBLE_API_KEY: 'jooble-stub',
  JSEARCH_API_KEY: 'jsearch-stub',
  USAJOBS_API_KEY: 'usajobs-stub',
  USAJOBS_USER_AGENT: 'jobs@example.com',
};
const VALID_LOCAL_SECRETS = {
  EMAIL_HASH_PEPPER: VALID_PEPPER,
  GEMINI_API_KEY: 'gemini-secret-value-123',
  GH_TOKEN: 'gh-sandcastle-token-456',
  GITHUB_TOKEN: 'gh-worker-token-789',
  OPENAI_API_KEY: 'sk-openai-secret-value-abc',
  RESEND_API_KEY: 're-resend-secret-value-def',
  RESEND_WEBHOOK_SECRET: VALID_WEBHOOK_SECRET,
  TURNSTILE_SECRET_KEY: 'ts-turnstile-secret-ghi',
};
const VALID_PREVIEW_SECRETS = {
  EMAIL_HASH_PEPPER: VALID_PEPPER,
  OPENAI_API_KEY: 'sk-preview-openai-value-123',
  RESEND_API_KEY: 're-preview-resend-value-456',
  TURNSTILE_SECRET_KEY: 'ts-preview-turnstile-value-789',
};
const VALID_PRODUCTION_SECRETS = {
  EMAIL_HASH_PEPPER: VALID_PEPPER,
  GITHUB_TOKEN: 'gh-prod-worker-token-123',
  OPENAI_API_KEY: 'sk-prod-openai-value-456',
  RESEND_API_KEY: 're-prod-resend-value-789',
  RESEND_WEBHOOK_SECRET: VALID_WEBHOOK_SECRET,
  TURNSTILE_SECRET_KEY: 'ts-prod-turnstile-value-012',
};

function writeSecretsConfig(
  directory: string,
  projects: {
    local: string | null;
    preview: string | null;
    production: string | null;
  },
): void {
  mkdirSync(join(directory, 'build'), { recursive: true });
  writeFileSync(
    join(directory, 'build', 'secrets-config.json'),
    JSON.stringify({
      organizationId: '106d0faa-2725-44ba-9c50-b4fa0140325e',
      projects,
    }),
  );
}

function bwsJson(secrets: Record<string, string>): string {
  return JSON.stringify(
    Object.entries(secrets).map(([key, value]) => ({ key, value })),
  );
}

describe('parseBwsSecretsJson', () => {
  test('parses a valid array of secret entries', () => {
    expect(
      parseBwsSecretsJson(
        JSON.stringify([
          { key: 'OPENAI_API_KEY', value: 'sk-test-value' },
          { key: 'EMAIL_HASH_PEPPER', value: VALID_PEPPER },
        ]),
      ),
    ).toEqual({
      OPENAI_API_KEY: 'sk-test-value',
      EMAIL_HASH_PEPPER: VALID_PEPPER,
    });
  });

  test('rejects duplicate keys', () => {
    expect(() =>
      parseBwsSecretsJson(
        JSON.stringify([
          { key: 'OPENAI_API_KEY', value: 'first-value' },
          { key: 'OPENAI_API_KEY', value: 'second-value' },
        ]),
      ),
    ).toThrow(/Duplicate secret key "OPENAI_API_KEY"/);
  });

  test('rejects empty values', () => {
    expect(() =>
      parseBwsSecretsJson(
        JSON.stringify([{ key: 'OPENAI_API_KEY', value: '' }]),
      ),
    ).toThrow(/empty value/);
  });

  test('rejects control and newline characters in values', () => {
    expect(() =>
      parseBwsSecretsJson(
        JSON.stringify([{ key: 'OPENAI_API_KEY', value: 'abc\ndef' }]),
      ),
    ).toThrow(/control or newline/);
    expect(() =>
      parseBwsSecretsJson(
        JSON.stringify([{ key: 'OPENAI_API_KEY', value: 'abc\rdef' }]),
      ),
    ).toThrow(/control or newline/);
    expect(() =>
      parseBwsSecretsJson(
        JSON.stringify([{ key: 'OPENAI_API_KEY', value: 'abc\0def' }]),
      ),
    ).toThrow(/control or newline/);
  });

  test('rejects invalid key names', () => {
    expect(() =>
      parseBwsSecretsJson(
        JSON.stringify([{ key: 'openai_api_key', value: 'secret-value' }]),
      ),
    ).toThrow(/Invalid secret key name/);
  });

  test('rejects non-string values and malformed JSON', () => {
    expect(() =>
      parseBwsSecretsJson(
        JSON.stringify([{ key: 'OPENAI_API_KEY', value: 123 }]),
      ),
    ).toThrow(/Invalid secret list shape/);
    expect(() => parseBwsSecretsJson('{not json')).toThrow(/Invalid JSON/);
  });
});

describe('validateTargetSecrets', () => {
  test(
    'accepts valid local, preview, and production secret sets',
    () => {
      const { directory, environment } = project({
        previewVars: {
          ALLOWED_COUNTRIES: 'US',
          GITHUB_REPO: 'owner/repo',
        },
      });

      expect(
        validateTargetSecrets(
          'local',
          VALID_LOCAL_SECRETS,
          directory,
          environment,
        ),
      ).toEqual({ ok: true });
      expect(
        validateTargetSecrets(
          'preview',
          VALID_PREVIEW_SECRETS,
          directory,
          environment,
        ),
      ).toEqual({ ok: true });
      expect(
        validateTargetSecrets(
          'production',
          VALID_PRODUCTION_SECRETS,
          directory,
          environment,
        ),
      ).toEqual({ ok: true });
    },
    SPAWN_TIMEOUT,
  );

  test.each([
    ['local', VALID_LOCAL_SECRETS],
    ['preview', VALID_PREVIEW_SECRETS],
    ['production', VALID_PRODUCTION_SECRETS],
  ] as const)(
    'accepts the Job provider keys for %s',
    (target, secrets) => {
      const { directory, environment } = project({
        previewVars: {
          ALLOWED_COUNTRIES: 'US',
          GITHUB_REPO: 'owner/repo',
        },
      });

      expect(
        validateTargetSecrets(
          target,
          { ...secrets, ...JOB_PROVIDER_SECRETS },
          directory,
          environment,
        ),
      ).toEqual({ ok: true });
    },
    SPAWN_TIMEOUT,
  );

  test(
    'blocks disallowed keys on preview and production without leaking values',
    () => {
      const { directory, environment } = project({
        previewVars: {
          ALLOWED_COUNTRIES: 'US',
          GITHUB_REPO: 'owner/repo',
        },
      });

      const previewResult = validateTargetSecrets(
        'preview',
        {
          ...VALID_PREVIEW_SECRETS,
          GITHUB_TOKEN: 'super-secret-gh-token',
          RESEND_WEBHOOK_SECRET: VALID_WEBHOOK_SECRET,
        },
        directory,
        environment,
      );
      expect(previewResult.ok).toBe(false);
      if (!previewResult.ok) {
        const joined = previewResult.errors.join('\n');
        expect(joined).toContain('GITHUB_TOKEN');
        expect(joined).toContain('RESEND_WEBHOOK_SECRET');
        expect(joined).not.toContain('super-secret-gh-token');
        expect(joined).not.toContain(VALID_WEBHOOK_SECRET);
      }

      const prodResult = validateTargetSecrets(
        'production',
        {
          ...VALID_PRODUCTION_SECRETS,
          GEMINI_API_KEY: 'super-secret-gemini',
          GH_TOKEN: 'super-secret-sandcastle',
          TURNSTILE_SITE_KEY: 'public-site-key-value',
          BWS_ACCESS_TOKEN: 'super-secret-bws-token',
        },
        directory,
        environment,
      );
      expect(prodResult.ok).toBe(false);
      if (!prodResult.ok) {
        const joined = prodResult.errors.join('\n');
        expect(joined).toContain('GEMINI_API_KEY');
        expect(joined).toContain('GH_TOKEN');
        expect(joined).toContain('TURNSTILE_SITE_KEY');
        expect(joined).toContain('BWS_ACCESS_TOKEN');
        expect(joined).not.toContain('super-secret-gemini');
        expect(joined).not.toContain('super-secret-sandcastle');
        expect(joined).not.toContain('public-site-key-value');
        expect(joined).not.toContain('super-secret-bws-token');
      }
    },
    SPAWN_TIMEOUT,
  );

  test(
    'rejects short pepper, invalid webhook secret, and values shorter than 3 chars without leaking values',
    () => {
      const { directory, environment } = project();
      const shortPepper = 'too-short-pepper';
      const badWebhook = 'not-a-svix-secret-value';
      const result = validateTargetSecrets(
        'local',
        {
          ...VALID_LOCAL_SECRETS,
          EMAIL_HASH_PEPPER: shortPepper,
          RESEND_WEBHOOK_SECRET: badWebhook,
          OPENAI_API_KEY: 'ab',
        },
        directory,
        environment,
      );

      expect(result.ok).toBe(false);
      if (!result.ok) {
        const joined = result.errors.join('\n');
        expect(joined).toContain('EMAIL_HASH_PEPPER');
        expect(joined).toContain('RESEND_WEBHOOK_SECRET');
        expect(joined).toContain('OPENAI_API_KEY');
        expect(joined).not.toContain(shortPepper);
        expect(joined).not.toContain(badWebhook);
      }
    },
    SPAWN_TIMEOUT,
  );

  test(
    'does not let ambient shell variables mask missing production secrets',
    () => {
      const { directory, environment } = project();
      const { OPENAI_API_KEY: _, ...missingOpenAi } = VALID_PRODUCTION_SECRETS;
      const result = validateTargetSecrets(
        'production',
        missingOpenAi,
        directory,
        {
          ...environment,
          OPENAI_API_KEY: 'ambient-shell-secret',
        },
      );

      expect(result.ok).toBe(false);
      if (!result.ok) {
        const joined = result.errors.join('\n');
        expect(joined).toContain('OPENAI_API_KEY');
        expect(joined).not.toContain('ambient-shell-secret');
      }
    },
    SPAWN_TIMEOUT,
  );
});

describe('mergeDotEnvFile', () => {
  test(
    'preserves non-managed keys, comments, and blank lines while replacing managed keys',
    () => {
    const existing = [
      '# Local overrides',
      'TURNSTILE_SITE_KEY=1x00000000000000000000AA',
      '',
      'OPENAI_BASE_URL=http://127.0.0.1:8788/v1',
      'export OPENAI_API_KEY=stale-value',
      'GEMINI_API_KEY=stale-gemini',
      '',
    ].join('\n');
    const managed = new Set([
      'OPENAI_API_KEY',
      'GEMINI_API_KEY',
      'RESEND_API_KEY',
    ]);
    const merged = mergeDotEnvFile(existing, managed, {
      RESEND_API_KEY: 're-new-value',
      OPENAI_API_KEY: 'sk-value with spaces',
    });

    expect(merged).toBe(
      [
        '# Local overrides',
        'TURNSTILE_SITE_KEY=1x00000000000000000000AA',
        '',
        'OPENAI_BASE_URL=http://127.0.0.1:8788/v1',
        '',
        'OPENAI_API_KEY="sk-value with spaces"',
        'RESEND_API_KEY=re-new-value',
        '',
      ].join('\n'),
    );
  });
});

describe('planCloudflareSync and formatSyncPlan', () => {
  test(
    'uploads EMAIL_HASH_PEPPER on first sync and skips it on subsequent syncs unless rotation is allowed',
    () => {
    expect(
      planCloudflareSync({
        target: 'production',
        desired: VALID_PRODUCTION_SECRETS,
        existingNames: [],
        prune: false,
        allowPepperRotation: false,
      }),
    ).toEqual({
      toUpload: Object.keys(VALID_PRODUCTION_SECRETS).sort(),
      toDelete: [],
      extraUnpruned: [],
      skippedPepper: false,
    });

    const skipped = planCloudflareSync({
      target: 'production',
      desired: VALID_PRODUCTION_SECRETS,
      existingNames: ['EMAIL_HASH_PEPPER', 'OPENAI_API_KEY'],
      prune: false,
      allowPepperRotation: false,
    });
    expect(skipped.skippedPepper).toBe(true);
    expect(skipped.toUpload).not.toContain('EMAIL_HASH_PEPPER');

    const rotated = planCloudflareSync({
      target: 'production',
      desired: VALID_PRODUCTION_SECRETS,
      existingNames: ['EMAIL_HASH_PEPPER'],
      prune: false,
      allowPepperRotation: true,
    });
    expect(rotated.skippedPepper).toBe(false);
    expect(rotated.toUpload).toContain('EMAIL_HASH_PEPPER');
  });

  test(
    'tracks extra secrets based on prune flag and refuses to prune EMAIL_HASH_PEPPER without rotation flag',
    () => {
    expect(
      planCloudflareSync({
        target: 'preview',
        desired: VALID_PREVIEW_SECRETS,
        existingNames: [...Object.keys(VALID_PREVIEW_SECRETS), 'LEGACY_KEY'],
        prune: false,
        allowPepperRotation: false,
      }),
    ).toEqual({
      toUpload: Object.keys(VALID_PREVIEW_SECRETS)
        .filter((key) => key !== 'EMAIL_HASH_PEPPER')
        .sort(),
      toDelete: [],
      extraUnpruned: ['LEGACY_KEY'],
      skippedPepper: true,
    });

    expect(
      planCloudflareSync({
        target: 'preview',
        desired: VALID_PREVIEW_SECRETS,
        existingNames: [...Object.keys(VALID_PREVIEW_SECRETS), 'LEGACY_KEY'],
        prune: true,
        allowPepperRotation: false,
      }),
    ).toEqual({
      toUpload: Object.keys(VALID_PREVIEW_SECRETS)
        .filter((key) => key !== 'EMAIL_HASH_PEPPER')
        .sort(),
      toDelete: ['LEGACY_KEY'],
      extraUnpruned: [],
      skippedPepper: true,
    });

    const { EMAIL_HASH_PEPPER: _, ...withoutPepper } = VALID_PREVIEW_SECRETS;
    expect(() =>
      planCloudflareSync({
        target: 'preview',
        desired: withoutPepper,
        existingNames: ['EMAIL_HASH_PEPPER'],
        prune: true,
        allowPepperRotation: false,
      }),
    ).toThrow(/EMAIL_HASH_PEPPER/);
  });

  test('formatSyncPlan outputs key names only and never secret values', () => {
    const plan = planCloudflareSync({
      target: 'production',
      desired: VALID_PRODUCTION_SECRETS,
      existingNames: ['EMAIL_HASH_PEPPER', 'STALE_SECRET'],
      prune: false,
      allowPepperRotation: false,
    });
    const output = formatSyncPlan('production', plan, { dryRun: true });

    expect(output).toContain('OPENAI_API_KEY');
    expect(output).toContain('EMAIL_HASH_PEPPER');
    expect(output).toContain('STALE_SECRET');
    expect(output).toContain('[dry-run]');

    for (const value of Object.values(VALID_PRODUCTION_SECRETS)) {
      expect(output).not.toContain(value);
    }
  });
});

describe('readSecretsConfig', () => {
  test('reads and validates build/secrets-config.json', () => {
    const { directory } = project();
    writeSecretsConfig(directory, {
      local: 'local-project-id',
      preview: null,
      production: 'prod-project-id',
    });

    expect(readSecretsConfig(directory)).toEqual({
      organizationId: '106d0faa-2725-44ba-9c50-b4fa0140325e',
      projects: {
        local: 'local-project-id',
        preview: null,
        production: 'prod-project-id',
      },
    });
  });
});

describe('pullLocalSecrets', () => {
  test(
    'writes .dev.vars and .sandcastle/.env with 0600 permissions, preserves non-managed keys, and passes checkEnvironment',
    () => {
      const { directory, environment } = project({
        devVars: [
          'TURNSTILE_SITE_KEY=1x00000000000000000000AA',
          'OPENAI_API_KEY=old-openai-key',
          '',
        ].join('\n'),
      });
      writeSecretsConfig(directory, {
        local: 'local-proj-1',
        preview: null,
        production: null,
      });

      const calls: CommandRequest[] = [];
      const output: string[] = [];
      const runCommand: CommandRunner = (request) => {
        calls.push(request);
        return {
          status: 0,
          stdout: bwsJson(VALID_LOCAL_SECRETS),
          stderr: '',
        };
      };

      pullLocalSecrets({
        directory,
        processEnvironment: environment,
        accessToken: 'bws-test-token-value',
        runCommand,
        write: (message) => output.push(message),
      });

      expect(calls).toHaveLength(1);
      expect(calls[0].args).toEqual([
        'secret',
        'list',
        'local-proj-1',
        '--output',
        'json',
      ]);
      expect(calls[0].args.join(' ')).not.toContain('bws-test-token-value');
      expect(calls[0].env.BWS_ACCESS_TOKEN).toBe('bws-test-token-value');

      const devVarsPath = join(directory, '.dev.vars');
      const sandcastlePath = join(directory, '.sandcastle', '.env');
      const devVarsContent = readFileSync(devVarsPath, 'utf8');
      const sandcastleContent = readFileSync(sandcastlePath, 'utf8');

      expect(statSync(devVarsPath).mode & 0o777).toBe(0o600);
      expect(statSync(sandcastlePath).mode & 0o777).toBe(0o600);
      expect(devVarsContent).toContain(
        'TURNSTILE_SITE_KEY=1x00000000000000000000AA',
      );
      expect(devVarsContent).toContain(
        `OPENAI_API_KEY=${VALID_LOCAL_SECRETS.OPENAI_API_KEY}`,
      );
      expect(devVarsContent).not.toContain('old-openai-key');
      expect(devVarsContent).not.toContain('GH_TOKEN=');
      expect(sandcastleContent).toBe(
        `GH_TOKEN=${VALID_LOCAL_SECRETS.GH_TOKEN}\n`,
      );

      const printed = output.join('\n');
      for (const value of Object.values(VALID_LOCAL_SECRETS)) {
        expect(printed).not.toContain(value);
      }

      const envCheck = checkEnvironment(directory, environment);
      expect(envCheck.status, envCheck.output).toBe(0);
    },
    SPAWN_TIMEOUT,
  );

  test('does not write files during dryRun', () => {
    const { directory, environment } = project();
    writeSecretsConfig(directory, {
      local: 'local-proj-1',
      preview: null,
      production: null,
    });

    pullLocalSecrets({
      directory,
      processEnvironment: environment,
      accessToken: 'bws-test-token-value',
      dryRun: true,
      runCommand: () => ({
        status: 0,
        stdout: bwsJson(VALID_LOCAL_SECRETS),
        stderr: '',
      }),
      write: () => {},
    });

    expect(existsSync(join(directory, '.dev.vars'))).toBe(false);
    expect(existsSync(join(directory, '.sandcastle', '.env'))).toBe(false);
  });
});

describe('syncCloudflareSecrets', () => {
  test(
    'does not call wrangler bulk during dryRun',
    () => {
      const { directory, environment } = project();
      writeSecretsConfig(directory, {
        local: null,
        preview: null,
        production: 'prod-proj-1',
      });

      const calls: CommandRequest[] = [];
      const output: string[] = [];
      const runCommand: CommandRunner = (request) => {
        calls.push(request);
        if (
          request.command.endsWith('wrangler') &&
          request.args[0] === 'secret' &&
          request.args[1] === 'list'
        ) {
          return {
            status: 0,
            stdout: JSON.stringify([
              { name: 'EMAIL_HASH_PEPPER', type: 'secret_text' },
            ]),
            stderr: '',
          };
        }
        if (
          request.command.endsWith('wrangler') &&
          request.args[0] === 'secret' &&
          request.args[1] === 'bulk'
        ) {
          throw new Error('wrangler secret bulk must not be called in dryRun');
        }
        return {
          status: 0,
          stdout: bwsJson(VALID_PRODUCTION_SECRETS),
          stderr: '',
        };
      };

      const result = syncCloudflareSecrets({
        target: 'production',
        directory,
        processEnvironment: environment,
        accessToken: 'bws-test-token-value',
        dryRun: true,
        runCommand,
        write: (message) => output.push(message),
      });

      expect(calls).toHaveLength(2);
      expect(calls[1].args).toEqual(['secret', 'list', '--format', 'json']);
      expect(result.plan.skippedPepper).toBe(true);
      for (const value of Object.values(VALID_PRODUCTION_SECRETS)) {
        expect(output.join('\n')).not.toContain(value);
      }
    },
    SPAWN_TIMEOUT,
  );

  test(
    'pipes production secrets over stdin JSON with no secret values in argv',
    () => {
      const { directory, environment } = project();
      writeSecretsConfig(directory, {
        local: null,
        preview: null,
        production: 'prod-proj-1',
      });

      const calls: CommandRequest[] = [];
      const runCommand: CommandRunner = (request) => {
        calls.push(request);
        if (
          request.command.endsWith('wrangler') &&
          request.args[0] === 'secret' &&
          request.args[1] === 'list'
        ) {
          return {
            status: 0,
            stdout: JSON.stringify([
              { name: 'EMAIL_HASH_PEPPER', type: 'secret_text' },
              { name: 'STALE_KEY', type: 'secret_text' },
            ]),
            stderr: '',
          };
        }
        if (
          request.command.endsWith('wrangler') &&
          request.args[0] === 'secret' &&
          request.args[1] === 'bulk'
        ) {
          return { status: 0, stdout: '', stderr: '' };
        }
        return {
          status: 0,
          stdout: bwsJson(VALID_PRODUCTION_SECRETS),
          stderr: '',
        };
      };

      syncCloudflareSecrets({
        target: 'production',
        directory,
        processEnvironment: {
          ...environment,
          BWS_ACCESS_TOKEN: 'should-not-leak-to-wrangler',
        },
        accessToken: 'bws-test-token-value',
        prune: true,
        runCommand,
        write: () => {},
      });

      expect(calls).toHaveLength(3);
      const bulkCall = calls[2];
      expect(bulkCall.args).toEqual(['secret', 'bulk']);
      expect(bulkCall.env.BWS_ACCESS_TOKEN).toBeUndefined();
      expect(calls[1].env.BWS_ACCESS_TOKEN).toBeUndefined();

      for (const value of Object.values(VALID_PRODUCTION_SECRETS)) {
        expect(bulkCall.args.join(' ')).not.toContain(value);
      }

      const payload: Record<string, string | null> = JSON.parse(
        bulkCall.input ?? '{}',
      );
      expect(payload.EMAIL_HASH_PEPPER).toBeUndefined();
      expect(payload.OPENAI_API_KEY).toBe(
        VALID_PRODUCTION_SECRETS.OPENAI_API_KEY,
      );
      expect(payload.STALE_KEY).toBeNull();
    },
    SPAWN_TIMEOUT,
  );

  test(
    'rejects GITHUB_TOKEN on preview before calling wrangler',
    () => {
      const { directory, environment } = project({
        previewVars: {
          ALLOWED_COUNTRIES: 'US',
          GITHUB_REPO: 'owner/repo',
        },
      });
      writeSecretsConfig(directory, {
        local: null,
        preview: 'preview-proj-1',
        production: null,
      });

      const calls: CommandRequest[] = [];
      const runCommand: CommandRunner = (request) => {
        calls.push(request);
        if (request.command.endsWith('wrangler')) {
          throw new Error('wrangler must not be called when validation fails');
        }
        return {
          status: 0,
          stdout: bwsJson({
            ...VALID_PREVIEW_SECRETS,
            GITHUB_TOKEN: 'must-not-upload-to-preview',
          }),
          stderr: '',
        };
      };

      expect(() =>
        syncCloudflareSecrets({
          target: 'preview',
          directory,
          processEnvironment: environment,
          accessToken: 'bws-test-token-value',
          runCommand,
          write: () => {},
        }),
      ).toThrow(/GITHUB_TOKEN/);

      expect(calls).toHaveLength(1);
    },
    SPAWN_TIMEOUT,
  );

  test(
    'targets preview base-config or named preview with --json list and stdin bulk',
    () => {
      const { directory, environment } = project({
        previewVars: {
          ALLOWED_COUNTRIES: 'US',
          GITHUB_REPO: 'owner/repo',
        },
      });
      writeSecretsConfig(directory, {
        local: null,
        preview: 'preview-proj-1',
        production: null,
      });

      const baseCalls: CommandRequest[] = [];
      syncCloudflareSecrets({
        target: 'preview',
        directory,
        processEnvironment: environment,
        accessToken: 'bws-test-token-value',
        runCommand: (request) => {
          baseCalls.push(request);
          if (request.args[0] === 'preview') {
            return {
              status: 0,
              stdout: request.args.includes('list') ? '[]' : '',
              stderr: '',
            };
          }
          return {
            status: 0,
            stdout: bwsJson(VALID_PREVIEW_SECRETS),
            stderr: '',
          };
        },
        write: () => {},
      });

      expect(baseCalls[1].args).toEqual([
        'preview',
        'base-config',
        'secret',
        'list',
        '--json',
      ]);
      expect(baseCalls[2].args).toEqual([
        'preview',
        'base-config',
        'secret',
        'bulk',
      ]);
      expect(JSON.parse(baseCalls[2].input ?? '{}')).toEqual(
        VALID_PREVIEW_SECRETS,
      );

      const branchCalls: CommandRequest[] = [];
      syncCloudflareSecrets({
        target: 'preview',
        previewName: 'feature-branch',
        directory,
        processEnvironment: environment,
        accessToken: 'bws-test-token-value',
        runCommand: (request) => {
          branchCalls.push(request);
          if (request.args[0] === 'preview') {
            return {
              status: 0,
              stdout: request.args.includes('list') ? '[]' : '',
              stderr: '',
            };
          }
          return {
            status: 0,
            stdout: bwsJson(VALID_PREVIEW_SECRETS),
            stderr: '',
          };
        },
        write: () => {},
      });

      expect(branchCalls[1].args).toEqual([
        'preview',
        'secret',
        'list',
        '--json',
        '--name',
        'feature-branch',
      ]);
      expect(branchCalls[2].args).toEqual([
        'preview',
        'secret',
        'bulk',
        '--name',
        'feature-branch',
      ]);
    },
    SPAWN_TIMEOUT,
  );
});
