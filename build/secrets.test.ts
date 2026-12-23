import { describe, expect, test } from 'bun:test';
import {
  existsSync,
  mkdirSync,
  readFileSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { join } from 'node:path';
import {
  TARGET_ALLOWLIST as CLOUDFLARE_TARGET_ALLOWLIST,
  parseWranglerSecretNames,
  wranglerFlagshipListArgs,
  wranglerListArgs,
  wranglerWhoamiArgs,
} from './cloudflare.ts';
import { checkEnvironment } from './environment-check.ts';
import {
  SPAWN_TIMEOUT,
  useEnvironmentProjects,
} from './environment-fixture.ts';
import {
  type CommandRequest,
  type CommandRunner,
  type DeploymentSnapshot,
  TARGET_ALLOWLIST,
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
  excludedKeys?: {
    local?: string[];
    preview?: string[];
    production?: string[];
  },
): void {
  mkdirSync(join(directory, 'build'), { recursive: true });
  writeFileSync(
    join(directory, 'build', 'secrets-config.json'),
    JSON.stringify({
      organizationId: '106d0faa-2725-44ba-9c50-b4fa0140325e',
      projects,
      ...(excludedKeys ? { excludedKeys } : {}),
    }),
  );
}

const BEFORE_DEPLOYMENT: DeploymentSnapshot = {
  id: 'dep-before-1',
  created_on: '2026-12-23T00:00:00.000Z',
  versions: [{ version_id: 'ver-1', percentage: 100 }],
};

const AFTER_DEPLOYMENT: DeploymentSnapshot = {
  id: 'dep-after-2',
  created_on: '2026-12-23T00:01:00.000Z',
  versions: [{ version_id: 'ver-2', percentage: 100 }],
};

function isWranglerCommand(
  request: CommandRequest,
  ...prefix: string[]
): boolean {
  return (
    request.command.endsWith('wrangler') &&
    prefix.every((part, index) => request.args[index] === part)
  );
}

function fastVerification(overrides?: {
  maxAttempts?: number;
  intervalMs?: number;
  timeoutMs?: number;
  now?: () => number;
}) {
  return {
    maxAttempts: overrides?.maxAttempts ?? 3,
    intervalMs: overrides?.intervalMs ?? 10,
    timeoutMs: overrides?.timeoutMs ?? 100,
    now: overrides?.now ?? (() => 0),
    sleep: () => {},
  };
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

  test('skips reviewed exact-match exclusions before key-format and value validation', () => {
    const parsed = parseBwsSecretsJson(
      JSON.stringify([
        { key: 'admin-token with spaces', value: 'has\nnewline\0value' },
        { key: 'admin-empty', value: '' },
        { key: 'admin-empty', value: 'duplicate-ignored' },
        { key: 'OPENAI_API_KEY', value: 'sk-test-value' },
      ]),
      {
        target: 'production',
        excludedKeys: ['admin-token with spaces', 'admin-empty'],
      },
    );

    expect(parsed).toEqual({
      OPENAI_API_KEY: 'sk-test-value',
    });
  });

  test('does not match partial or differently cased keys against exclusions', () => {
    expect(() =>
      parseBwsSecretsJson(
        JSON.stringify([
          { key: 'admin-token-2', value: 'secret-value' },
          { key: 'OPENAI_API_KEY', value: 'sk-test-value' },
        ]),
        { target: 'production', excludedKeys: ['admin-token'] },
      ),
    ).toThrow(/Invalid secret key name "admin-token-2"/);

    expect(() =>
      parseBwsSecretsJson(
        JSON.stringify([
          { key: 'admin_token', value: 'secret-value' },
          { key: 'OPENAI_API_KEY', value: 'sk-test-value' },
        ]),
        { target: 'production', excludedKeys: ['ADMIN_TOKEN'] },
      ),
    ).toThrow(/Invalid secret key name "admin_token"/);
  });

  test('rejects allowlisted or protected keys in exclusions', () => {
    expect(() =>
      parseBwsSecretsJson(
        JSON.stringify([{ key: 'OPENAI_API_KEY', value: 'sk-test-value' }]),
        { target: 'production', excludedKeys: ['EMAIL_HASH_PEPPER'] },
      ),
    ).toThrow(/EMAIL_HASH_PEPPER/);

    expect(() =>
      parseBwsSecretsJson(
        JSON.stringify([{ key: 'OPENAI_API_KEY', value: 'sk-test-value' }]),
        { target: 'production', excludedKeys: ['OPENAI_API_KEY'] },
      ),
    ).toThrow(/OPENAI_API_KEY/);

    expect(() =>
      parseBwsSecretsJson(
        JSON.stringify([{ key: 'OPENAI_API_KEY', value: 'sk-test-value' }]),
        { excludedKeys: ['dup-key', 'dup-key'] },
      ),
    ).toThrow(/Duplicate excluded key/);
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

  test(
    'excludes reviewed keys and rejects allowlisted or protected exclusions without leaking values',
    () => {
      const { directory, environment } = project();
      const adminValue = 'super-secret-admin-cred-xyz';

      const ok = validateTargetSecrets(
        'production',
        {
          ...VALID_PRODUCTION_SECRETS,
          ADMIN_API_TOKEN: adminValue,
        },
        directory,
        environment,
        { excludedKeys: ['ADMIN_API_TOKEN'] },
      );
      expect(ok).toEqual({ ok: true, excludedKeys: ['ADMIN_API_TOKEN'] });

      const unexcluded = validateTargetSecrets(
        'production',
        {
          ...VALID_PRODUCTION_SECRETS,
          ADMIN_API_TOKEN: adminValue,
          OTHER_UNEXPECTED: 'other-secret-value-999',
        },
        directory,
        environment,
        { excludedKeys: ['ADMIN_API_TOKEN'] },
      );
      expect(unexcluded.ok).toBe(false);
      if (!unexcluded.ok) {
        const joined = unexcluded.errors.join('\n');
        expect(joined).toContain('OTHER_UNEXPECTED');
        expect(joined).not.toContain('ADMIN_API_TOKEN');
        expect(joined).not.toContain(adminValue);
        expect(joined).not.toContain('other-secret-value-999');
      }

      const protectedExclusion = validateTargetSecrets(
        'production',
        VALID_PRODUCTION_SECRETS,
        directory,
        environment,
        { excludedKeys: ['EMAIL_HASH_PEPPER'] },
      );
      expect(protectedExclusion.ok).toBe(false);
      if (!protectedExclusion.ok) {
        expect(protectedExclusion.errors.join('\n')).toContain(
          'EMAIL_HASH_PEPPER',
        );
      }

      const allowlistedExclusion = validateTargetSecrets(
        'local',
        VALID_LOCAL_SECRETS,
        directory,
        environment,
        { excludedKeys: ['GEMINI_API_KEY'] },
      );
      expect(allowlistedExclusion.ok).toBe(false);
      if (!allowlistedExclusion.ok) {
        expect(allowlistedExclusion.errors.join('\n')).toContain(
          'GEMINI_API_KEY',
        );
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

  test('accepts optional per-target excludedKeys and rejects invalid exclusions or unknown fields', () => {
    const { directory } = project();
    writeSecretsConfig(
      directory,
      {
        local: 'local-project-id',
        preview: 'preview-project-id',
        production: 'prod-project-id',
      },
      {
        production: ['admin-billing-token'],
        local: ['personal-note'],
      },
    );

    expect(readSecretsConfig(directory).excludedKeys).toEqual({
      production: ['admin-billing-token'],
      local: ['personal-note'],
    });

    writeSecretsConfig(
      directory,
      {
        local: 'local-project-id',
        preview: null,
        production: 'prod-project-id',
      },
      { production: ['EMAIL_HASH_PEPPER'] },
    );
    expect(() => readSecretsConfig(directory)).toThrow(/EMAIL_HASH_PEPPER/);

    writeSecretsConfig(
      directory,
      {
        local: 'local-project-id',
        preview: null,
        production: 'prod-project-id',
      },
      { production: ['OPENAI_API_KEY'] },
    );
    expect(() => readSecretsConfig(directory)).toThrow(/OPENAI_API_KEY/);

    writeSecretsConfig(
      directory,
      {
        local: 'local-project-id',
        preview: null,
        production: 'prod-project-id',
      },
      { local: ['dup-entry', 'dup-entry'] },
    );
    expect(() => readSecretsConfig(directory)).toThrow(/Duplicate excluded key/);

    writeFileSync(
      join(directory, 'build', 'secrets-config.json'),
      JSON.stringify({
        organizationId: '106d0faa-2725-44ba-9c50-b4fa0140325e',
        projects: {
          local: 'local-project-id',
          preview: null,
          production: 'prod-project-id',
        },
        excludedKey: ['typo'],
      }),
    );
    expect(() => readSecretsConfig(directory)).toThrow();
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

  test(
    'honors reviewed exclusions in pullLocalSecrets and reports them by name only',
    () => {
      const { directory, environment } = project();
      const excludedValue = 'admin-secret-never-write-or-print';
      writeSecretsConfig(
        directory,
        {
          local: 'local-proj-1',
          preview: null,
          production: null,
        },
        { local: ['admin-portal-key'] },
      );

      const output: string[] = [];
      const result = pullLocalSecrets({
        directory,
        processEnvironment: environment,
        accessToken: 'bws-test-token-value',
        runCommand: () => ({
          status: 0,
          stdout: JSON.stringify([
            ...Object.entries(VALID_LOCAL_SECRETS).map(([key, value]) => ({
              key,
              value,
            })),
            { key: 'admin-portal-key', value: `${excludedValue}\nmultiline` },
          ]),
          stderr: '',
        }),
        write: (message) => output.push(message),
      });

      expect(result.excludedKeys).toEqual(['admin-portal-key']);
      const devVars = readFileSync(join(directory, '.dev.vars'), 'utf8');
      const sandcastle = readFileSync(
        join(directory, '.sandcastle', '.env'),
        'utf8',
      );
      expect(devVars).not.toContain('admin-portal-key');
      expect(devVars).not.toContain(excludedValue);
      expect(sandcastle).not.toContain('admin-portal-key');
      expect(sandcastle).not.toContain(excludedValue);

      const printed = output.join('\n');
      expect(printed).toContain('admin-portal-key');
      expect(printed).not.toContain(excludedValue);
    },
    SPAWN_TIMEOUT,
  );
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
      const output: string[] = [];
      const postUploadSecretNames = [
        ...Object.keys(VALID_PRODUCTION_SECRETS),
      ].map((name) => ({ name, type: 'secret_text' }));
      let listCalls = 0;
      let statusCalls = 0;
      const runCommand: CommandRunner = (request) => {
        calls.push(request);
        if (isWranglerCommand(request, 'deployments', 'status')) {
          statusCalls += 1;
          return {
            status: 0,
            stdout: JSON.stringify(
              statusCalls === 1 ? BEFORE_DEPLOYMENT : AFTER_DEPLOYMENT,
            ),
            stderr: '',
          };
        }
        if (isWranglerCommand(request, 'secret', 'list')) {
          listCalls += 1;
          return {
            status: 0,
            stdout: JSON.stringify(
              listCalls === 1
                ? [
                    { name: 'EMAIL_HASH_PEPPER', type: 'secret_text' },
                    { name: 'STALE_KEY', type: 'secret_text' },
                  ]
                : postUploadSecretNames,
            ),
            stderr: '',
          };
        }
        if (isWranglerCommand(request, 'secret', 'bulk')) {
          return {
            status: 0,
            stdout: '5 secrets successfully created',
            stderr: '',
          };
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
        processEnvironment: {
          ...environment,
          BWS_ACCESS_TOKEN: 'should-not-leak-to-wrangler',
        },
        accessToken: 'bws-test-token-value',
        prune: true,
        verification: fastVerification(),
        runCommand,
        write: (message) => output.push(message),
      });

      expect(result.outcome).toBe('verified');
      expect(result.uploadAccepted).toBe(true);
      expect(calls).toHaveLength(6);
      expect(calls[2].args).toEqual(['deployments', 'status', '--json']);
      const bulkCall = calls[3];
      expect(bulkCall.args).toEqual(['secret', 'bulk']);
      expect(bulkCall.env.BWS_ACCESS_TOKEN).toBeUndefined();
      expect(calls[1].env.BWS_ACCESS_TOKEN).toBeUndefined();
      expect(calls[2].env.BWS_ACCESS_TOKEN).toBeUndefined();
      expect(calls[4].args).toEqual(['deployments', 'status', '--json']);
      expect(calls[5].args).toEqual(['secret', 'list', '--format', 'json']);

      for (const value of Object.values(VALID_PRODUCTION_SECRETS)) {
        expect(bulkCall.args.join(' ')).not.toContain(value);
        expect(output.join('\n')).not.toContain(value);
      }

      const payload: Record<string, string | null> = JSON.parse(
        bulkCall.input ?? '{}',
      );
      expect(payload.EMAIL_HASH_PEPPER).toBeUndefined();
      expect(payload.OPENAI_API_KEY).toBe(
        VALID_PRODUCTION_SECRETS.OPENAI_API_KEY,
      );
      expect(payload.STALE_KEY).toBeNull();
      expect(output.join('\n')).toContain('Upload accepted:');
      expect(output.join('\n')).toContain('verified deployment');
      expect(output.join('\n')).toContain(BEFORE_DEPLOYMENT.id);
      expect(output.join('\n')).toContain(AFTER_DEPLOYMENT.id);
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
      expect(branchCalls).toHaveLength(3);
    },
    SPAWN_TIMEOUT,
  );

  test(
    'reports upload-accepted for preview without running production deployment verification',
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
      const output: string[] = [];
      const result = syncCloudflareSecrets({
        target: 'preview',
        directory,
        processEnvironment: environment,
        accessToken: 'bws-test-token-value',
        runCommand: (request) => {
          calls.push(request);
          if (isWranglerCommand(request, 'deployments')) {
            throw new Error(
              'preview sync must not query production deployments status',
            );
          }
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
        write: (message) => output.push(message),
      });

      expect(result.outcome).toBe('upload-accepted');
      expect(result.uploadAccepted).toBe(true);
      expect(result.verification).toBeUndefined();
      expect(calls).toHaveLength(3);
      expect(output.join('\n')).toContain('upload accepted');
    },
    SPAWN_TIMEOUT,
  );

  test(
    'excludes reviewed production entries and reports excluded names only without uploading them',
    () => {
      const { directory, environment } = project();
      const adminSecret = 'cf-admin-api-token-never-upload';
      writeSecretsConfig(
        directory,
        {
          local: null,
          preview: null,
          production: 'prod-proj-1',
        },
        { production: ['cf-admin-token'] },
      );

      let bulkInput = '{}';
      let statusCalls = 0;
      const output: string[] = [];
      const result = syncCloudflareSecrets({
        target: 'production',
        directory,
        processEnvironment: environment,
        accessToken: 'bws-test-token-value',
        verification: fastVerification(),
        runCommand: (request) => {
          if (isWranglerCommand(request, 'deployments', 'status')) {
            statusCalls += 1;
            return {
              status: 0,
              stdout: JSON.stringify(
                statusCalls === 1 ? BEFORE_DEPLOYMENT : AFTER_DEPLOYMENT,
              ),
              stderr: '',
            };
          }
          if (isWranglerCommand(request, 'secret', 'list')) {
            return {
              status: 0,
              stdout: JSON.stringify(
                Object.keys(VALID_PRODUCTION_SECRETS).map((name) => ({
                  name,
                  type: 'secret_text',
                })),
              ),
              stderr: '',
            };
          }
          if (isWranglerCommand(request, 'secret', 'bulk')) {
            bulkInput = request.input ?? '{}';
            return { status: 0, stdout: '5 secrets created', stderr: '' };
          }
          return {
            status: 0,
            stdout: JSON.stringify([
              ...Object.entries(VALID_PRODUCTION_SECRETS).map(
                ([key, value]) => ({ key, value }),
              ),
              { key: 'cf-admin-token', value: `${adminSecret}\nline2` },
            ]),
            stderr: '',
          };
        },
        write: (message) => output.push(message),
      });

      expect(result.excludedKeys).toEqual(['cf-admin-token']);
      expect(result.outcome).toBe('verified');
      const payload: Record<string, string | null> = JSON.parse(bulkInput);
      expect(payload['cf-admin-token']).toBeUndefined();
      expect(output.join('\n')).toContain('cf-admin-token');
      expect(output.join('\n')).not.toContain(adminSecret);
    },
    SPAWN_TIMEOUT,
  );

  test(
    'reports unchanged state when no upload or delete is planned or when bulk reports no change',
    () => {
      const { directory, environment } = project();
      writeSecretsConfig(directory, {
        local: null,
        preview: null,
        production: 'prod-proj-1',
      });

      const noPlanCalls: CommandRequest[] = [];
      const noPlanOutput: string[] = [];
      const noPlanResult = syncCloudflareSecrets({
        target: 'production',
        directory,
        processEnvironment: environment,
        accessToken: 'bws-test-token-value',
        runCommand: (request) => {
          noPlanCalls.push(request);
          if (isWranglerCommand(request, 'secret', 'list')) {
            return {
              status: 0,
              stdout: JSON.stringify([
                { name: 'EMAIL_HASH_PEPPER', type: 'secret_text' },
              ]),
              stderr: '',
            };
          }
          return {
            status: 0,
            stdout: bwsJson({
              ...VALID_PRODUCTION_SECRETS,
            }),
            stderr: '',
          };
        },
        dryRun: true,
        write: (message) => noPlanOutput.push(message),
      });

      expect(noPlanResult.outcome).toBe('unchanged');
      expect(noPlanResult.uploadAccepted).toBe(false);
      expect(noPlanCalls).toHaveLength(2);
      expect(noPlanOutput.join('\n')).toContain('unchanged state');

      const noOpOutput: string[] = [];
      const noOpResult = syncCloudflareSecrets({
        target: 'production',
        directory,
        processEnvironment: environment,
        accessToken: 'bws-test-token-value',
        verification: fastVerification(),
        runCommand: (request) => {
          if (isWranglerCommand(request, 'deployments', 'status')) {
            return {
              status: 0,
              stdout: JSON.stringify(BEFORE_DEPLOYMENT),
              stderr: '',
            };
          }
          if (isWranglerCommand(request, 'secret', 'list')) {
            return {
              status: 0,
              stdout: JSON.stringify(
                Object.keys(VALID_PRODUCTION_SECRETS).map((name) => ({
                  name,
                  type: 'secret_text',
                })),
              ),
              stderr: '',
            };
          }
          if (isWranglerCommand(request, 'secret', 'bulk')) {
            return {
              status: 0,
              stdout: 'Finished processing secrets file:\nNo secrets were created or deleted',
              stderr: '',
            };
          }
          return {
            status: 0,
            stdout: bwsJson(VALID_PRODUCTION_SECRETS),
            stderr: '',
          };
        },
        write: (message) => noOpOutput.push(message),
      });

      expect(noOpResult.outcome).toBe('unchanged');
      expect(noOpResult.uploadAccepted).toBe(true);
      expect(noOpResult.verification?.attempts).toBe(1);
      expect(noOpOutput.join('\n')).toContain('Upload accepted:');
      expect(noOpOutput.join('\n')).toContain('unchanged state');
    },
    SPAWN_TIMEOUT,
  );

  test(
    'retries bounded verification until active deployment and secret list match',
    () => {
      const { directory, environment } = project();
      writeSecretsConfig(directory, {
        local: null,
        preview: null,
        production: 'prod-proj-1',
      });

      let statusCalls = 0;
      let listCalls = 0;
      const result = syncCloudflareSecrets({
        target: 'production',
        directory,
        processEnvironment: environment,
        accessToken: 'bws-test-token-value',
        verification: fastVerification({ maxAttempts: 4 }),
        runCommand: (request) => {
          if (isWranglerCommand(request, 'deployments', 'status')) {
            statusCalls += 1;
            return {
              status: 0,
              stdout: JSON.stringify(
                statusCalls <= 2 ? BEFORE_DEPLOYMENT : AFTER_DEPLOYMENT,
              ),
              stderr: '',
            };
          }
          if (isWranglerCommand(request, 'secret', 'list')) {
            listCalls += 1;
            return {
              status: 0,
              stdout: JSON.stringify(
                listCalls <= 2
                  ? [{ name: 'EMAIL_HASH_PEPPER', type: 'secret_text' }]
                  : Object.keys(VALID_PRODUCTION_SECRETS).map((name) => ({
                      name,
                      type: 'secret_text',
                    })),
              ),
              stderr: '',
            };
          }
          if (isWranglerCommand(request, 'secret', 'bulk')) {
            return { status: 0, stdout: 'created', stderr: '' };
          }
          return {
            status: 0,
            stdout: bwsJson(VALID_PRODUCTION_SECRETS),
            stderr: '',
          };
        },
        write: () => {},
      });

      expect(result.outcome).toBe('verified');
      expect(result.verification?.attempts).toBe(2);
    },
    SPAWN_TIMEOUT,
  );

  test.each([
    [
      'active deployment stays unchanged without no-op confirmation',
      () => ({
        status: 0,
        stdout: JSON.stringify(BEFORE_DEPLOYMENT),
        stderr: '',
      }),
      () => ({
        status: 0,
        stdout: JSON.stringify(
          Object.keys(VALID_PRODUCTION_SECRETS).map((name) => ({
            name,
            type: 'secret_text',
          })),
        ),
        stderr: '',
      }),
      /active deployment remained dep-before-1/,
    ],
    [
      'uploaded key is missing from post-upload secret list',
      () => ({
        status: 0,
        stdout: JSON.stringify(AFTER_DEPLOYMENT),
        stderr: '',
      }),
      () => ({
        status: 0,
        stdout: JSON.stringify([
          { name: 'EMAIL_HASH_PEPPER', type: 'secret_text' },
        ]),
        stderr: '',
      }),
      /missing uploaded keys:.*OPENAI_API_KEY/,
    ],
    [
      'deployment status returns malformed JSON',
      () => ({
        status: 0,
        stdout: '{bad-json',
        stderr: '',
      }),
      () => ({
        status: 0,
        stdout: '[]',
        stderr: '',
      }),
      /did not return valid JSON/,
    ],
    [
      'deployment status returns unexpected shape',
      () => ({
        status: 0,
        stdout: JSON.stringify({ unexpected: true }),
        stderr: '',
      }),
      () => ({
        status: 0,
        stdout: '[]',
        stderr: '',
      }),
      /unexpected JSON shape/,
    ],
    [
      'post-upload verification command fails and redacts secret values',
      () => ({
        status: 1,
        stdout: '',
        stderr: `api error leaked ${VALID_PRODUCTION_SECRETS.OPENAI_API_KEY}`,
      }),
      () => ({
        status: 0,
        stdout: '[]',
        stderr: '',
      }),
      /\[REDACTED\]/,
    ],
  ] as const)(
    'returns inconclusive verification when %s',
    (_label, afterStatus, afterList, expectedPattern) => {
      const { directory, environment } = project();
      writeSecretsConfig(directory, {
        local: null,
        preview: null,
        production: 'prod-proj-1',
      });

      let statusCalls = 0;
      let listCalls = 0;
      const output: string[] = [];
      const result = syncCloudflareSecrets({
        target: 'production',
        directory,
        processEnvironment: environment,
        accessToken: 'bws-test-token-value',
        verification: fastVerification({ maxAttempts: 2 }),
        runCommand: (request) => {
          if (isWranglerCommand(request, 'deployments', 'status')) {
            statusCalls += 1;
            return statusCalls === 1
              ? {
                  status: 0,
                  stdout: JSON.stringify(BEFORE_DEPLOYMENT),
                  stderr: '',
                }
              : afterStatus();
          }
          if (isWranglerCommand(request, 'secret', 'list')) {
            listCalls += 1;
            return listCalls === 1
              ? {
                  status: 0,
                  stdout: JSON.stringify(
                    Object.keys(VALID_PRODUCTION_SECRETS).map((name) => ({
                      name,
                      type: 'secret_text',
                    })),
                  ),
                  stderr: '',
                }
              : afterList();
          }
          if (isWranglerCommand(request, 'secret', 'bulk')) {
            return { status: 0, stdout: '5 secrets created', stderr: '' };
          }
          return {
            status: 0,
            stdout: bwsJson(VALID_PRODUCTION_SECRETS),
            stderr: '',
          };
        },
        write: (message) => output.push(message),
      });

      expect(result.outcome).toBe('inconclusive');
      expect(result.uploadAccepted).toBe(true);
      expect(result.verification?.attempts).toBe(2);
      expect(result.summary).toMatch(expectedPattern);
      expect(output.join('\n')).toContain('inconclusive verification');
      expect(output.join('\n')).toContain('Do not rotate or revoke');
      for (const value of Object.values(VALID_PRODUCTION_SECRETS)) {
        expect(output.join('\n')).not.toContain(value);
      }
    },
    SPAWN_TIMEOUT,
  );

  test(
    'returns inconclusive when pruned key remains present after bounded retries',
    () => {
      const { directory, environment } = project();
      writeSecretsConfig(directory, {
        local: null,
        preview: null,
        production: 'prod-proj-1',
      });

      let statusCalls = 0;
      const result = syncCloudflareSecrets({
        target: 'production',
        directory,
        processEnvironment: environment,
        accessToken: 'bws-test-token-value',
        prune: true,
        verification: fastVerification({ maxAttempts: 2 }),
        runCommand: (request) => {
          if (isWranglerCommand(request, 'deployments', 'status')) {
            statusCalls += 1;
            return {
              status: 0,
              stdout: JSON.stringify(
                statusCalls === 1 ? BEFORE_DEPLOYMENT : AFTER_DEPLOYMENT,
              ),
              stderr: '',
            };
          }
          if (isWranglerCommand(request, 'secret', 'list')) {
            return {
              status: 0,
              stdout: JSON.stringify([
                ...Object.keys(VALID_PRODUCTION_SECRETS).map((name) => ({
                  name,
                  type: 'secret_text',
                })),
                { name: 'STALE_KEY', type: 'secret_text' },
              ]),
              stderr: '',
            };
          }
          if (isWranglerCommand(request, 'secret', 'bulk')) {
            return { status: 0, stdout: '1 deleted', stderr: '' };
          }
          return {
            status: 0,
            stdout: bwsJson(VALID_PRODUCTION_SECRETS),
            stderr: '',
          };
        },
        write: () => {},
      });

      expect(result.outcome).toBe('inconclusive');
      expect(result.verification?.remainingDeletedKeys).toEqual(['STALE_KEY']);
      expect(result.summary).toContain('deleted keys still present: STALE_KEY');
    },
    SPAWN_TIMEOUT,
  );

  test(
    'stops polling when verification timeout budget is exhausted',
    () => {
      const { directory, environment } = project();
      writeSecretsConfig(directory, {
        local: null,
        preview: null,
        production: 'prod-proj-1',
      });

      let time = 0;
      const result = syncCloudflareSecrets({
        target: 'production',
        directory,
        processEnvironment: environment,
        accessToken: 'bws-test-token-value',
        verification: fastVerification({
          maxAttempts: 5,
          intervalMs: 10,
          timeoutMs: 15,
          now: () => {
            time += 10;
            return time;
          },
        }),
        runCommand: (request) => {
          if (isWranglerCommand(request, 'deployments', 'status')) {
            return {
              status: 0,
              stdout: JSON.stringify(BEFORE_DEPLOYMENT),
              stderr: '',
            };
          }
          if (isWranglerCommand(request, 'secret', 'list')) {
            return {
              status: 0,
              stdout: JSON.stringify(
                Object.keys(VALID_PRODUCTION_SECRETS).map((name) => ({
                  name,
                  type: 'secret_text',
                })),
              ),
              stderr: '',
            };
          }
          if (isWranglerCommand(request, 'secret', 'bulk')) {
            return { status: 0, stdout: 'created', stderr: '' };
          }
          return {
            status: 0,
            stdout: bwsJson(VALID_PRODUCTION_SECRETS),
            stderr: '',
          };
        },
        write: () => {},
      });

      expect(result.outcome).toBe('inconclusive');
      expect(result.verification?.attempts).toBe(1);
      expect(result.summary).toContain('timed out');
    },
    SPAWN_TIMEOUT,
  );

  test(
    'aborts before wrangler secret bulk if pre-upload deployment baseline cannot be read',
    () => {
      const { directory, environment } = project();
      writeSecretsConfig(directory, {
        local: null,
        preview: null,
        production: 'prod-proj-1',
      });

      const calls: CommandRequest[] = [];
      expect(() =>
        syncCloudflareSecrets({
          target: 'production',
          directory,
          processEnvironment: environment,
          accessToken: 'bws-test-token-value',
          runCommand: (request) => {
            calls.push(request);
            if (isWranglerCommand(request, 'deployments', 'status')) {
              return {
                status: 1,
                stdout: '',
                stderr: `auth error ${VALID_PRODUCTION_SECRETS.OPENAI_API_KEY}`,
              };
            }
            if (isWranglerCommand(request, 'secret', 'list')) {
              return { status: 0, stdout: '[]', stderr: '' };
            }
            if (isWranglerCommand(request, 'secret', 'bulk')) {
              throw new Error('bulk must not run without baseline');
            }
            return {
              status: 0,
              stdout: bwsJson(VALID_PRODUCTION_SECRETS),
              stderr: '',
            };
          },
          write: () => {},
        }),
      ).toThrow(/\[REDACTED\]/);

      expect(calls).toHaveLength(3);
    },
    SPAWN_TIMEOUT,
  );
});

describe('shared cloudflare helpers', () => {
  test('re-exports TARGET_ALLOWLIST and builds read-only Wrangler list args', () => {
    expect(TARGET_ALLOWLIST).toBe(CLOUDFLARE_TARGET_ALLOWLIST);
    expect(wranglerListArgs('production')).toEqual([
      'secret',
      'list',
      '--format',
      'json',
    ]);
    expect(wranglerListArgs('preview')).toEqual([
      'preview',
      'base-config',
      'secret',
      'list',
      '--json',
    ]);
    expect(wranglerListArgs('preview', 'preview/smoke')).toEqual([
      'preview',
      'secret',
      'list',
      '--json',
      '--name',
      'preview/smoke',
    ]);
    expect(wranglerFlagshipListArgs('app-123')).toEqual([
      'flagship',
      'flags',
      'list',
      'app-123',
      '--remote',
      '--all',
      '--json',
    ]);
    expect(wranglerWhoamiArgs()).toEqual(['whoami', '--json']);
    expect(
      parseWranglerSecretNames(
        JSON.stringify([{ name: 'OPENAI_API_KEY', type: 'secret_text' }]),
      ),
    ).toEqual(['OPENAI_API_KEY']);
    expect(() => parseWranglerSecretNames('not-json')).toThrow(/valid JSON/);
    expect(() => parseWranglerSecretNames('{}')).toThrow(
      /unexpected JSON shape/,
    );
  });
});
