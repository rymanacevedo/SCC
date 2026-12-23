import { describe, expect, test } from 'bun:test';
import {
  EnvironmentValidationError,
  validateAdminEnvironment,
  validateEnvironment,
  validateJobsEnvironment,
  validateOpenAiEnvironment,
  validateTimelineEnvironment,
  validateWebhookEnvironment,
} from './environment.ts';

const PEPPER = 'test-pepper-test-pepper-test-pepper-0001';
const WEBHOOK_KEY = `whsec_${btoa('environment-test-key')}`;

describe('environment validation', () => {
  test('does not surface GEMINI_API_KEY in the production openai scope', () => {
    const env = validateOpenAiEnvironment({
      OPENAI_API_KEY: 'openai-test',
      GEMINI_API_KEY: 'gemini-test',
    });

    expect(env).toEqual({
      OPENAI_API_KEY: 'openai-test',
    });
  });

  test('does not surface GEMINI_API_KEY in the full production environment', () => {
    const env = validateEnvironment({
      ALLOWED_COUNTRIES: 'US',
      GITHUB_REPO: 'acme/scc',
      GITHUB_TOKEN: 'github-test',
      OPENAI_API_KEY: 'openai-test',
      GEMINI_API_KEY: 'gemini-test',
    });

    expect(env).toEqual({
      ALLOWED_COUNTRIES: 'US',
      GITHUB_REPO: 'acme/scc',
      GITHUB_TOKEN: 'github-test',
      OPENAI_API_KEY: 'openai-test',
    });
  });

  test('the admin scope returns an empty digest list when ADMIN_EMAIL_DIGESTS is unset', () => {
    expect(validateAdminEnvironment({})).toEqual({
      adminOrigin: undefined,
      adminEmailDigests: [],
    });
  });

  test('the admin scope parses, trims, and deduplicates comma-separated digests', () => {
    const first = 'a'.repeat(64);
    const second = '0'.repeat(64);
    expect(
      validateAdminEnvironment({
        ADMIN_ORIGIN: 'https://scc.example',
        ADMIN_EMAIL_DIGESTS: first,
      }),
    ).toEqual({
      adminOrigin: 'https://scc.example',
      adminEmailDigests: [first],
    });
    expect(
      validateAdminEnvironment({
        ADMIN_EMAIL_DIGESTS: ` ${first} , ${second}, ${first} `,
      }),
    ).toEqual({
      adminOrigin: undefined,
      adminEmailDigests: [first, second],
    });
  });

  test.each([
    ['an empty string', ''],
    ['a short digest', 'abcd'],
    ['a non-hex digest', 'g'.repeat(64)],
    ['an uppercase digest', 'A'.repeat(64)],
    ['a trailing comma', `${'a'.repeat(64)},`],
  ])('the admin scope rejects %s for ADMIN_EMAIL_DIGESTS', (_case, value) => {
    expect(() =>
      validateAdminEnvironment({ ADMIN_EMAIL_DIGESTS: value }),
    ).toThrow(EnvironmentValidationError);
  });

  test('the timeline scope defaults the sender, a 180-day retention, 100 emails a day and a 60-second resend wait', () => {
    expect(
      validateTimelineEnvironment({
        EMAIL_HASH_PEPPER: PEPPER,
        RESEND_API_KEY: 're_test',
      }),
    ).toEqual({
      emailHashPepper: PEPPER,
      resendApiKey: 're_test',
      emailFrom: 'SCC Resume Builder <login@auth.avocadotechgroup.com>',
      resendBaseUrl: 'https://api.resend.com',
      retentionMs: 15_552_000_000,
      emailDailyLimit: 100,
      resendCooldownMs: 60_000,
    });
  });

  test('the timeline scope reads a configured sender and retention', () => {
    expect(
      validateTimelineEnvironment({
        EMAIL_HASH_PEPPER: PEPPER,
        RESEND_API_KEY: 're_test',
        EMAIL_FROM: 'SCC <codes@example.com>',
        TIMELINE_RETENTION_DAYS: '30',
        EMAIL_DAILY_LIMIT: '250',
        RESEND_BASE_URL: 'http://127.0.0.1:8788/',
        RESEND_COOLDOWN_SECONDS: '5',
      }),
    ).toMatchObject({
      resendCooldownMs: 5_000,
      resendBaseUrl: 'http://127.0.0.1:8788',
      emailFrom: 'SCC <codes@example.com>',
      retentionMs: 2_592_000_000,
      emailDailyLimit: 250,
    });
  });

  test.each([
    ['no pepper', { RESEND_API_KEY: 're_test' }],
    [
      'a short pepper',
      { EMAIL_HASH_PEPPER: 'short', RESEND_API_KEY: 're_test' },
    ],
    ['no Resend key', { EMAIL_HASH_PEPPER: PEPPER }],
    [
      'a zero retention',
      {
        EMAIL_HASH_PEPPER: PEPPER,
        RESEND_API_KEY: 're_test',
        TIMELINE_RETENTION_DAYS: '0',
      },
    ],
    [
      'a retention that is not a whole number of days',
      {
        EMAIL_HASH_PEPPER: PEPPER,
        RESEND_API_KEY: 're_test',
        TIMELINE_RETENTION_DAYS: '1.5',
      },
    ],
    [
      'a zero daily email limit',
      {
        EMAIL_HASH_PEPPER: PEPPER,
        RESEND_API_KEY: 're_test',
        EMAIL_DAILY_LIMIT: '0',
      },
    ],
  ])('the timeline scope rejects %s', (_case, values) => {
    expect(() => validateTimelineEnvironment(values)).toThrow(
      EnvironmentValidationError,
    );
  });

  test('the jobs scope defaults to 100 searches a day and reads a configured limit', () => {
    const usajobs = {
      USAJOBS_API_KEY: 'key',
      USAJOBS_USER_AGENT: 'jobs@example.com',
    };
    expect(validateJobsEnvironment(usajobs)).toEqual({
      dailyLimit: 100,
      usajobs: { apiKey: 'key', userAgent: 'jobs@example.com' },
    });
    expect(
      validateJobsEnvironment({ ...usajobs, JOB_SEARCH_DAILY_LIMIT: '7' })
        .dailyLimit,
    ).toBe(7);
  });

  test.each([
    [
      'JSearch alone',
      { JSEARCH_API_KEY: 'key' },
      { dailyLimit: 100, jsearch: { apiKey: 'key' } },
    ],
    [
      'Jooble alone',
      { JOOBLE_API_KEY: 'key' },
      { dailyLimit: 100, jooble: { apiKey: 'key' } },
    ],
    [
      'JSearch with half of the USAJOBS pair',
      { JSEARCH_API_KEY: 'key', USAJOBS_API_KEY: 'other' },
      { dailyLimit: 100, jsearch: { apiKey: 'key' } },
    ],
  ])('the jobs scope accepts %s', (_case, values, expected) => {
    expect(validateJobsEnvironment(values)).toEqual(expected);
  });

  test.each([
    ['no Job provider', {}],
    ['a USAJOBS key without its registered email', { USAJOBS_API_KEY: 'key' }],
    [
      'a USAJOBS email without its key',
      { USAJOBS_USER_AGENT: 'jobs@example.com' },
    ],
  ])('the jobs scope rejects %s', (_case, values) => {
    expect(() => validateJobsEnvironment(values)).toThrow(
      EnvironmentValidationError,
    );
  });

  test('the jobs scope hands each Job provider its loopback base URL', () => {
    expect(
      validateJobsEnvironment({
        USAJOBS_API_KEY: 'key',
        USAJOBS_USER_AGENT: 'jobs@example.com',
        USAJOBS_BASE_URL: 'http://127.0.0.1:8788',
        JSEARCH_API_KEY: 'key',
        JSEARCH_BASE_URL: 'http://127.0.0.1:8788/',
        JOOBLE_API_KEY: 'key',
        JOOBLE_BASE_URL: 'http://127.0.0.1:9000',
      }),
    ).toEqual({
      dailyLimit: 100,
      usajobs: {
        apiKey: 'key',
        userAgent: 'jobs@example.com',
        baseUrl: 'http://127.0.0.1:8788',
      },
      jsearch: { apiKey: 'key', baseUrl: 'http://127.0.0.1:8788/' },
      jooble: { apiKey: 'key', baseUrl: 'http://127.0.0.1:9000' },
    });
  });

  test.each(
    ['USAJOBS_BASE_URL', 'JSEARCH_BASE_URL', 'JOOBLE_BASE_URL'].flatMap((key) =>
      [
        '',
        'nope',
        'https://jobs.example',
        'https://127.0.0.1:8788',
        'http://127.0.0.1',
        'http://127.0.0.1:8788@jobs.example',
        'http://127.0.0.1:8788.jobs.example',
        'http://127.0.0.1.jobs.example:8788',
        'http://user@127.0.0.1:8788',
        'http://127.0.0.1:8788/api',
        'http://127.0.0.1:8788\n',
        'http://localhost:8788',
      ].map((url) => [key, url]),
    ),
  )('the jobs scope refuses to send keys to %s=%p', (key, url) => {
    expect(() =>
      validateJobsEnvironment({ JSEARCH_API_KEY: 'key', [key]: url }),
    ).toThrow(EnvironmentValidationError);
  });

  test('the webhook scope needs only the pepper and a Svix signing secret', () => {
    expect(
      validateWebhookEnvironment({
        EMAIL_HASH_PEPPER: PEPPER,
        RESEND_WEBHOOK_SECRET: WEBHOOK_KEY,
      }),
    ).toEqual({ emailHashPepper: PEPPER, webhookSecret: WEBHOOK_KEY });
  });

  test.each([
    ['no signing secret', { EMAIL_HASH_PEPPER: PEPPER }],
    ['no pepper', { RESEND_WEBHOOK_SECRET: WEBHOOK_KEY }],
    [
      'a signing secret without the whsec_ prefix',
      { EMAIL_HASH_PEPPER: PEPPER, RESEND_WEBHOOK_SECRET: 'dGVzdA==' },
    ],
    [
      'a signing secret that is not base64',
      { EMAIL_HASH_PEPPER: PEPPER, RESEND_WEBHOOK_SECRET: 'whsec_not base64' },
    ],
  ])('the webhook scope rejects %s', (_case, values) => {
    expect(() => validateWebhookEnvironment(values)).toThrow(
      EnvironmentValidationError,
    );
  });
});
