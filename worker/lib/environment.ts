import { z } from 'zod';
import { RESEND_COOLDOWN_SECONDS } from '../../shared/schemas/timeline.ts';
import { SVIX_SECRET_PATTERN } from './svix.ts';

export const geoEnvironmentSchema = z.object({
  ALLOWED_COUNTRIES: z.string().min(1),
});

export const githubEnvironmentSchema = z.object({
  GITHUB_REPO: z.string().min(1),
  GITHUB_TOKEN: z.string().min(1),
});

export const openAiEnvironmentSchema = z.object({
  OPENAI_API_KEY: z.string().min(1),
  OPENAI_BASE_URL: z.url().optional(),
  OPENAI_MODEL: z.string().min(1).optional(),
  JOBS_OPENAI_MODEL: z.string().min(1).optional(),
});

export const DEFAULT_JOB_SEARCH_DAILY_LIMIT = 100;

const loopbackUrlSchema = z
  .string()
  .regex(/^http:\/\/127\.0\.0\.1:[1-9]\d{0,4}\/?$/)
  .optional();

export const jobsEnvironmentSchema = z.object({
  JOB_SEARCH_DAILY_LIMIT: z
    .string()
    .regex(/^[1-9]\d{0,8}$/)
    .optional(),
  USAJOBS_API_KEY: z.string().min(1).optional(),
  USAJOBS_USER_AGENT: z.string().min(1).optional(),
  USAJOBS_BASE_URL: loopbackUrlSchema,
  JSEARCH_API_KEY: z.string().min(1).optional(),
  JSEARCH_BASE_URL: loopbackUrlSchema,
  JOOBLE_API_KEY: z.string().min(1).optional(),
  JOOBLE_BASE_URL: loopbackUrlSchema,
});

export const turnstileEnvironmentSchema = z.object({
  TURNSTILE_SITE_KEY: z.string().min(1).optional(),
  TURNSTILE_SECRET_KEY: z.string().min(1).optional(),
});

export const DEFAULT_EMAIL_FROM =
  'SCC Resume Builder <login@auth.avocadotechgroup.com>';
export const DEFAULT_TIMELINE_RETENTION_DAYS = 180;
export const DEFAULT_EMAIL_DAILY_LIMIT = 100;
export const DEFAULT_RESEND_BASE_URL = 'https://api.resend.com';

export const timelineEnvironmentSchema = z.object({
  EMAIL_HASH_PEPPER: z.string().min(32),
  RESEND_API_KEY: z.string().min(1),
  RESEND_BASE_URL: z.url().optional(),
  EMAIL_FROM: z.string().min(1).optional(),
  TIMELINE_RETENTION_DAYS: z
    .string()
    .regex(/^[1-9]\d{0,4}$/)
    .optional(),
  EMAIL_DAILY_LIMIT: z
    .string()
    .regex(/^[1-9]\d{0,8}$/)
    .optional(),
  RESEND_COOLDOWN_SECONDS: z
    .string()
    .regex(/^[1-9]\d{0,4}$/)
    .optional(),
});

export const webhookEnvironmentSchema = z.object({
  EMAIL_HASH_PEPPER: timelineEnvironmentSchema.shape.EMAIL_HASH_PEPPER,
  RESEND_WEBHOOK_SECRET: z.string().regex(SVIX_SECRET_PATTERN),
});

const ADMIN_EMAIL_DIGEST_PATTERN = /^[a-f0-9]{64}$/;
const ADMIN_EMAIL_DIGESTS_PATTERN =
  /^\s*[a-f0-9]{64}\s*(,\s*[a-f0-9]{64}\s*)*$/;

export const adminEnvironmentSchema = z.object({
  ADMIN_ORIGIN: z.url().optional(),
  ADMIN_EMAIL_DIGESTS: z.string().regex(ADMIN_EMAIL_DIGESTS_PATTERN).optional(),
});

export const environmentSchema = geoEnvironmentSchema
  .extend(adminEnvironmentSchema.shape)
  .extend(turnstileEnvironmentSchema.shape)
  .extend(timelineEnvironmentSchema.partial().shape)
  .extend(webhookEnvironmentSchema.partial().shape)
  .extend(githubEnvironmentSchema.shape)
  .extend(openAiEnvironmentSchema.shape)
  .extend(jobsEnvironmentSchema.shape);

export type AdminEnvSchema = {
  adminOrigin?: string;
  adminEmailDigests: string[];
};
export type GeoEnvSchema = {
  allowedCountries: string[];
};
export type GithubEnvSchema = z.infer<typeof githubEnvironmentSchema>;
export type OpenAiEnvSchema = z.infer<typeof openAiEnvironmentSchema>;
export type EnvSchema = z.infer<typeof environmentSchema>;

export type TimelineEnvSchema = {
  emailHashPepper: string;
  resendApiKey: string;
  emailFrom: string;
  resendBaseUrl: string;
  retentionMs: number;
  emailDailyLimit: number;
  resendCooldownMs: number;
};

export type JobsEnvSchema = {
  dailyLimit: number;
  usajobs?: { apiKey: string; userAgent: string; baseUrl?: string };
  jsearch?: { apiKey: string; baseUrl?: string };
  jooble?: { apiKey: string; baseUrl?: string };
};

export type WebhookEnvSchema = {
  emailHashPepper: string;
  webhookSecret: string;
};

export type EnvScope =
  | 'admin'
  | 'geo'
  | 'github'
  | 'openai'
  | 'jobs'
  | 'timeline'
  | 'webhook'
  | 'all';

export class EnvironmentValidationError extends Error {
  scope: EnvScope;

  constructor(scope: EnvScope, cause: unknown) {
    super(`Invalid ${scope} environment variables.`, { cause });
    this.name = 'EnvironmentValidationError';
    this.scope = scope;
  }
}

function parseEnvironment<T extends z.ZodRawShape>(
  schema: z.ZodObject<T>,
  envFromContext: object,
  scope: EnvScope,
): z.infer<z.ZodObject<T>> {
  try {
    return schema.parse(envFromContext);
  } catch (error) {
    throw new EnvironmentValidationError(scope, error);
  }
}

export function parseAdminEmailDigests(digests?: string): string[] {
  if (digests === undefined) return [];
  const entries = digests.split(',').map((digest) => digest.trim());
  if (
    entries.length === 0 ||
    entries.some((digest) => !ADMIN_EMAIL_DIGEST_PATTERN.test(digest))
  ) {
    throw new Error(
      'ADMIN_EMAIL_DIGESTS must contain comma-separated SHA-256 hex digests.',
    );
  }
  return [...new Set(entries)];
}

export function validateAdminEnvironment(
  envFromContext: object,
): AdminEnvSchema {
  const parsed = parseEnvironment(
    adminEnvironmentSchema,
    envFromContext,
    'admin',
  );
  return {
    adminOrigin: parsed.ADMIN_ORIGIN,
    adminEmailDigests: parseAdminEmailDigests(parsed.ADMIN_EMAIL_DIGESTS),
  };
}

export function parseAllowedCountries(allowedCountries: string): string[] {
  const countryCodes = allowedCountries
    .split(',')
    .map((countryCode) => countryCode.trim().toUpperCase());

  if (
    countryCodes.length === 0 ||
    countryCodes.some((countryCode) => !/^[A-Z]{2}$/.test(countryCode))
  ) {
    throw new Error('ALLOWED_COUNTRIES must contain ISO-3166-1 alpha-2 codes.');
  }

  return [...new Set(countryCodes)];
}

export function validateGeoEnvironment(envFromContext: object): GeoEnvSchema {
  try {
    const { ALLOWED_COUNTRIES } = geoEnvironmentSchema.parse(envFromContext);

    return {
      allowedCountries: parseAllowedCountries(ALLOWED_COUNTRIES),
    };
  } catch (error) {
    throw new EnvironmentValidationError('geo', error);
  }
}

export function validateGithubEnvironment(
  envFromContext: object,
): GithubEnvSchema {
  return parseEnvironment(githubEnvironmentSchema, envFromContext, 'github');
}

export function validateOpenAiEnvironment(
  envFromContext: object,
): OpenAiEnvSchema {
  return parseEnvironment(openAiEnvironmentSchema, envFromContext, 'openai');
}

export function validateJobsEnvironment(envFromContext: object): JobsEnvSchema {
  const parsed = parseEnvironment(
    jobsEnvironmentSchema,
    envFromContext,
    'jobs',
  );
  const {
    USAJOBS_API_KEY,
    USAJOBS_USER_AGENT,
    USAJOBS_BASE_URL,
    JSEARCH_API_KEY,
    JSEARCH_BASE_URL,
    JOOBLE_API_KEY,
    JOOBLE_BASE_URL,
  } = parsed;
  const providers: Omit<JobsEnvSchema, 'dailyLimit'> = {
    ...(USAJOBS_API_KEY &&
      USAJOBS_USER_AGENT && {
        usajobs: {
          apiKey: USAJOBS_API_KEY,
          userAgent: USAJOBS_USER_AGENT,
          baseUrl: USAJOBS_BASE_URL,
        },
      }),
    ...(JSEARCH_API_KEY && {
      jsearch: { apiKey: JSEARCH_API_KEY, baseUrl: JSEARCH_BASE_URL },
    }),
    ...(JOOBLE_API_KEY && {
      jooble: { apiKey: JOOBLE_API_KEY, baseUrl: JOOBLE_BASE_URL },
    }),
  };
  if (Object.keys(providers).length === 0)
    throw new EnvironmentValidationError(
      'jobs',
      new Error('No Job provider is configured.'),
    );
  return {
    dailyLimit: Number(
      parsed.JOB_SEARCH_DAILY_LIMIT ?? DEFAULT_JOB_SEARCH_DAILY_LIMIT,
    ),
    ...providers,
  };
}

export function validateTimelineEnvironment(
  envFromContext: object,
): TimelineEnvSchema {
  const parsed = parseEnvironment(
    timelineEnvironmentSchema,
    envFromContext,
    'timeline',
  );
  return {
    emailHashPepper: parsed.EMAIL_HASH_PEPPER,
    resendApiKey: parsed.RESEND_API_KEY,
    emailFrom: parsed.EMAIL_FROM ?? DEFAULT_EMAIL_FROM,
    resendBaseUrl: (parsed.RESEND_BASE_URL ?? DEFAULT_RESEND_BASE_URL).replace(
      /\/+$/,
      '',
    ),
    retentionMs:
      Number(
        parsed.TIMELINE_RETENTION_DAYS ?? DEFAULT_TIMELINE_RETENTION_DAYS,
      ) * 86_400_000,
    emailDailyLimit: Number(
      parsed.EMAIL_DAILY_LIMIT ?? DEFAULT_EMAIL_DAILY_LIMIT,
    ),
    resendCooldownMs:
      Number(parsed.RESEND_COOLDOWN_SECONDS ?? RESEND_COOLDOWN_SECONDS) * 1000,
  };
}

export function validateWebhookEnvironment(
  envFromContext: object,
): WebhookEnvSchema {
  const parsed = parseEnvironment(
    webhookEnvironmentSchema,
    envFromContext,
    'webhook',
  );
  return {
    emailHashPepper: parsed.EMAIL_HASH_PEPPER,
    webhookSecret: parsed.RESEND_WEBHOOK_SECRET,
  };
}

export function validateEnvironment(envFromContext: object): EnvSchema {
  return parseEnvironment(environmentSchema, envFromContext, 'all');
}
