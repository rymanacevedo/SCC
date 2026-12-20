import type { LanguageModel } from 'ai';
import {
  createRouter,
  type Middleware,
  type RequestContext,
} from 'remix/router';
import type { z } from 'zod';
import {
  ERROR_TELEMETRY_MAX_LENGTH,
  USER_ISSUE_REPORT_MAX_LENGTH,
} from '../shared/errorReporting.ts';
import { FLAGS_PATH } from '../shared/flags.ts';
import {
  AUTH_PATHS,
  RESEND_WEBHOOK_PATH,
  TIMELINE_PATH,
  TIMELINE_VERSION_PATTERN,
  TIMELINE_VERSIONS_PATH,
} from '../shared/routes.ts';
import {
  GENERATED_OUTPUT_LIMITS,
  generationRequestSchema,
  MAX_PROMPT_LENGTH,
  type SummaryRequest,
  summaryRequestSchema,
} from '../shared/schemas/generation.ts';
import {
  AUTH_REQUEST_STRING_LENGTH,
  cancelCodeRequestSchema,
  requestCodeRequestSchema,
  saveVersionRequestSchema,
  signOutRequestSchema,
  verifyCodeRequestSchema,
} from '../shared/schemas/timeline.ts';
import { handleCspReport } from './csp-report.ts';
import { handleFlagsRequest } from './flags-route.ts';
import { jsonBodyLimit, saveRequestBodyLimit } from './lib/body.ts';
import type { BudgetPolicy } from './lib/budget.ts';
import {
  validateGeoEnvironment,
  validateGithubEnvironment,
  validateOpenAiEnvironment,
} from './lib/environment.ts';
import { lazy } from './lib/lazy.ts';
import { createWorkerKnownAssetsLoader } from './lib/report-assets.ts';
import { apiError } from './lib/response.ts';
import { createBudgetGuard } from './middleware/budget.ts';
import {
  createRouteErrorMiddleware,
  type RouteErrorPolicy,
} from './middleware/errors.ts';
import {
  bodyValidation,
  createGeoRestrictionMiddleware,
  crossSiteGuard,
  createProfanityFilter,
  sameOriginGuard,
} from './middleware/guards.ts';
import { createPersonalHistory } from './personal-history.ts';
import { createResendWebhook } from './resend-webhook.ts';
import {
  createExperience,
  createSkills,
  createSummaries,
  SECTION_GENERATION_MAX_RETRIES,
} from './services/ai.ts';
import {
  createAutoReportedIssue,
  createUserReportedIssue,
  errorTelemetrySchema,
  userIssueReportSchema,
} from './services/github.ts';
import { resolveModel as defaultResolveModel } from './services/model.ts';

const generationBodyLimit = jsonBodyLimit(MAX_PROMPT_LENGTH);
// Each previous Suggestion contains two bounded strings and JSON field delimiters.
const summaryBodyLimit =
  jsonBodyLimit(
    MAX_PROMPT_LENGTH +
      2 * GENERATED_OUTPUT_LIMITS.items * GENERATED_OUTPUT_LIMITS.length,
  ) +
  GENERATED_OUTPUT_LIMITS.items *
    JSON.stringify({ title: '', text: '' }).length;
const errorTelemetryBodyLimit = jsonBodyLimit(ERROR_TELEMETRY_MAX_LENGTH);
const userIssueReportBodyLimit = jsonBodyLimit(USER_ISSUE_REPORT_MAX_LENGTH);
const authBodyLimit = jsonBodyLimit(AUTH_REQUEST_STRING_LENGTH);
const AUTH_ERROR_POLICY: RouteErrorPolicy = {
  unknownErrorStatus: 500,
  logReportMetadata: false,
  errorMessage: 'Failed to verify Sign-in email',
};
const ERROR_TELEMETRY_BUDGET: BudgetPolicy = {
  pool: 'errors',
  dailyUnits: 50,
  unitsPerRequest: 1,
  visitorRequests: 10,
  requireVerification: false,
};
const USER_ISSUE_REPORT_BUDGET: BudgetPolicy = {
  pool: 'report-issue',
  dailyUnits: 20,
  unitsPerRequest: 1,
  visitorRequests: 3,
  requireVerification: false,
};

export function createApiRouter(
  env: object,
  {
    resolveModel = defaultResolveModel,
  }: { resolveModel?: typeof defaultResolveModel } = {},
) {
  const router = createRouter({
    defaultHandler: () => apiError(404, 'Not found'),
  });
  const geo = lazy(() =>
    createGeoRestrictionMiddleware(validateGeoEnvironment(env)),
  );
  const geoGuard: Middleware = (context, next) => geo()(context, next);
  const model = lazy(() => resolveModel(validateOpenAiEnvironment(env)));
  const github = lazy(() => validateGithubEnvironment(env));
  const knownAssets = createWorkerKnownAssetsLoader(env);
  function register<T>(
    path: string,
    schema: z.core.$ZodType<T>,
    maxBodyBytes: number,
    handler: (payload: T, request: Request) => Promise<Response>,
    errorPolicy: RouteErrorPolicy,
    guards: (
      key: ReturnType<typeof bodyValidation<T>>['key'],
    ) => Middleware[] = () => [],
  ) {
    const body = bodyValidation(schema, maxBodyBytes);
    const errorGuard = createRouteErrorMiddleware(path, body.key, errorPolicy);
    const methodGuard: Middleware = ({ request }, next) =>
      request.method === 'POST'
        ? next()
        : apiError(405, 'Method not allowed', undefined, { Allow: 'POST' });
    router.route('ANY', path, {
      middleware: [
        methodGuard,
        errorGuard,
        sameOriginGuard,
        geoGuard,
        body.middleware,
        ...guards(body.key),
      ],
      handler: (context: RequestContext) => {
        const payload = context.get(body.key);
        if (payload === undefined)
          throw new Error('Missing validated request body');
        return handler(payload, context.request);
      },
    });
  }
  // Routes whose requests carry no body: a read, and a deletion of what the
  // same path reads.
  function registerBodiless(
    path: string,
    handlers: Partial<
      Record<'GET' | 'DELETE', (context: RequestContext) => Promise<Response>>
    >,
    errorPolicy: RouteErrorPolicy,
  ) {
    const handlerFor = (method: string) =>
      Object.hasOwn(handlers, method)
        ? handlers[method as keyof typeof handlers]
        : undefined;
    const methodGuard: Middleware = ({ request }, next) =>
      handlerFor(request.method)
        ? next()
        : apiError(405, 'Method not allowed', undefined, {
            Allow: Object.keys(handlers).join(', '),
          });
    router.route('ANY', path, {
      middleware: [
        methodGuard,
        createRouteErrorMiddleware(path, undefined, errorPolicy),
        crossSiteGuard,
        geoGuard,
      ],
      handler: (context: RequestContext) => {
        const handler = handlerFor(context.request.method);
        if (!handler) throw new Error('Missing method handler');
        return handler(context);
      },
    });
  }
  function generationRoute(
    path: string,
    visitorRequests: number,
    generate: (
      prompt: string,
      model: LanguageModel,
      abortSignal: AbortSignal,
      previous?: SummaryRequest['previous'],
    ) => Promise<unknown>,
  ) {
    const summaries = path === '/api/summaries';
    register<SummaryRequest>(
      path,
      summaries ? summaryRequestSchema : generationRequestSchema,
      summaries ? summaryBodyLimit : generationBodyLimit,
      async ({ prompt, previous }, request) =>
        Response.json(
          await generate(prompt, model(), request.signal, previous),
        ),
      {
        unknownErrorStatus: 500,
        logReportMetadata: false,
        errorMessage: 'Failed to generate content',
      },
      (key) => [
        createProfanityFilter(key),
        createBudgetGuard(env, path, {
          pool: 'openai',
          dailyUnits: 500,
          networkRequestsPerMinute: 100,
          // Reserve the worst case up front, including automatic SDK retries.
          unitsPerRequest: 1 + SECTION_GENERATION_MAX_RETRIES,
          visitorRequests,
        }),
      ],
    );
  }
  router.route('POST', '/api/csp-report', {
    handler: ({ request }) => handleCspReport(request),
  });
  router.route('ANY', FLAGS_PATH, {
    handler: ({ request }) => handleFlagsRequest(request, env),
  });
  generationRoute('/api/summaries', 6, createSummaries);
  generationRoute('/api/skills', 6, createSkills);
  generationRoute('/api/experience', 20, createExperience);
  register(
    '/api/errors',
    errorTelemetrySchema,
    errorTelemetryBodyLimit,
    async (payload) => {
      const config = github();
      const dedup = (env as Partial<Env>).ERROR_DEDUP;
      if (!dedup) throw new Error('Missing error deduplication binding');
      await createAutoReportedIssue({
        repo: config.GITHUB_REPO,
        token: config.GITHUB_TOKEN,
        payload,
        dedup,
        knownAssets: await knownAssets(),
      });
      return Response.json({ ok: true });
    },
    {
      unknownErrorStatus: 502,
      logReportMetadata: true,
      errorMessage: 'Failed to report application error',
    },
    () => [createBudgetGuard(env, '/api/errors', ERROR_TELEMETRY_BUDGET)],
  );
  register(
    '/api/report-issue',
    userIssueReportSchema,
    userIssueReportBodyLimit,
    async (payload) => {
      const config = github();
      await createUserReportedIssue({
        repo: config.GITHUB_REPO,
        token: config.GITHUB_TOKEN,
        payload,
      });
      return Response.json({ ok: true });
    },
    {
      unknownErrorStatus: 502,
      logReportMetadata: true,
      errorMessage: 'Failed to submit issue report',
    },
    () => [
      createBudgetGuard(env, '/api/report-issue', USER_ISSUE_REPORT_BUDGET),
    ],
  );
  const personalHistory = createPersonalHistory(env);
  register(
    AUTH_PATHS.requestCode,
    requestCodeRequestSchema,
    authBodyLimit,
    personalHistory.requestCode,
    AUTH_ERROR_POLICY,
  );
  register(
    AUTH_PATHS.verifyCode,
    verifyCodeRequestSchema,
    authBodyLimit,
    personalHistory.verifyCode,
    AUTH_ERROR_POLICY,
  );
  register(
    AUTH_PATHS.cancelCode,
    cancelCodeRequestSchema,
    authBodyLimit,
    personalHistory.cancelCode,
    AUTH_ERROR_POLICY,
  );
  register(
    AUTH_PATHS.signOut,
    signOutRequestSchema,
    authBodyLimit,
    personalHistory.signOut,
    {
      unknownErrorStatus: 500,
      logReportMetadata: false,
      errorMessage: 'Failed to sign out',
    },
  );
  register(
    TIMELINE_VERSIONS_PATH,
    saveVersionRequestSchema,
    saveRequestBodyLimit,
    personalHistory.saveVersion,
    {
      unknownErrorStatus: 500,
      logReportMetadata: false,
      errorMessage: 'Failed to save Resume version',
    },
  );
  const timelineReadErrors: RouteErrorPolicy = {
    unknownErrorStatus: 500,
    logReportMetadata: false,
    errorMessage: 'Failed to read Resume timeline',
  };
  const versionId = ({ params }: RequestContext) =>
    (params as { versionId?: string }).versionId ?? '';
  registerBodiless(
    TIMELINE_PATH,
    {
      GET: ({ request }) => personalHistory.readTimeline(request),
      DELETE: ({ request }) => personalHistory.deleteTimeline(request),
    },
    timelineReadErrors,
  );
  registerBodiless(
    TIMELINE_VERSION_PATTERN,
    {
      GET: (context) =>
        personalHistory.readVersion(context.request, versionId(context)),
      DELETE: (context) =>
        personalHistory.deleteVersion(context.request, versionId(context)),
    },
    timelineReadErrors,
  );
  // Resend calls this from its own servers: no Same-origin guard and no
  // geo-restriction. The Svix signature is what admits a delivery.
  const resendWebhook = createResendWebhook(env);
  router.route('ANY', RESEND_WEBHOOK_PATH, {
    middleware: [
      ({ request }, next) =>
        request.method === 'POST'
          ? next()
          : apiError(405, 'Method not allowed', undefined, { Allow: 'POST' }),
      createRouteErrorMiddleware(RESEND_WEBHOOK_PATH, undefined, {
        unknownErrorStatus: 500,
        logReportMetadata: false,
        errorMessage: 'Failed to record webhook event',
      }),
    ],
    handler: ({ request }) => resendWebhook(request),
  });
  return router;
}
