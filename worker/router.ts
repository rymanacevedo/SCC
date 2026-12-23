import type { LanguageModel } from 'ai';
import {
  createContextKey,
  createRouter,
  type Middleware,
  type RequestContext,
} from 'remix/router';
import type { z } from 'zod';
import type { Generation, GenerationEvent } from '../shared/admin.ts';
import {
  ERROR_TELEMETRY_MAX_LENGTH,
  USER_ISSUE_REPORT_MAX_LENGTH,
} from '../shared/errorReporting.ts';
import { exportSchema } from '../shared/exports.ts';
import { FLAGS_PATH } from '../shared/flags.ts';
import { jobFunnelEventSchema } from '../shared/job-funnel.ts';
import {
  ADMIN_PATHS,
  AUTH_PATHS,
  EXPORT_PATH,
  JOB_FUNNEL_PATH,
  JOB_SEARCH_PATH,
  RESEND_WEBHOOK_PATH,
  ROLE_IDEAS_PATH,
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
  type JobProvider,
  jobSearchRequestSchema,
  jobSearchTexts,
} from '../shared/schemas/jobs.ts';
import {
  roleIdeasRequestSchema,
  roleIdeasTexts,
} from '../shared/schemas/role-ideas.ts';
import {
  AUTH_REQUEST_STRING_LENGTH,
  cancelCodeRequestSchema,
  requestCodeRequestSchema,
  saveVersionRequestSchema,
  signOutRequestSchema,
  verifyCodeRequestSchema,
} from '../shared/schemas/timeline.ts';
import { createAdmin, dashboardSchema, redeemSchema } from './admin.ts';
import { handleCspReport } from './csp-report.ts';
import { handleFlagsRequest } from './flags-route.ts';
import { workerFlags } from './flags.ts';
import {
  jobSearchBodyLimit,
  jsonBodyLimit,
  roleIdeasBodyLimit,
  saveRequestBodyLimit,
} from './lib/body.ts';
import type { BudgetPolicy } from './lib/budget.ts';
import {
  validateGeoEnvironment,
  validateGithubEnvironment,
  validateJobsEnvironment,
  validateOpenAiEnvironment,
} from './lib/environment.ts';
import { lazy } from './lib/lazy.ts';
import { createWorkerKnownAssetsLoader } from './lib/report-assets.ts';
import { apiError } from './lib/response.ts';
import { createBudgetGuard, providerCooldowns } from './middleware/budget.ts';
import {
  classifyRouteError,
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
import type { ObserveUsage } from './services/generation.ts';
import {
  createAutoReportedIssue,
  createUserReportedIssue,
  errorTelemetrySchema,
  userIssueReportSchema,
} from './services/github.ts';
import { JOB_MATCH_MAX_RETRIES } from './services/job-match.ts';
import {
  createJobProviders,
  type JobSearchUsage,
  newJobSearchUsage,
  searchJobs,
} from './services/jobs/search.ts';
import { resolveModel as defaultResolveModel } from './services/model.ts';
import {
  brainstormRoleIdeas,
  ROLE_IDEAS_MAX_RETRIES,
} from './services/role-ideas.ts';

const GENERATION_POOL = 'openai';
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
const serverErrors = (errorMessage: string): RouteErrorPolicy => ({
  unknownErrorStatus: 500,
  logReportMetadata: false,
  errorMessage,
});
const AUTH_ERROR_POLICY = serverErrors('Failed to verify Sign-in email');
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

/** Generous and unverified: a report must never ask its sender for a challenge. */
const REPORT_BUDGET: Omit<BudgetPolicy, 'pool'> = {
  dailyUnits: 10000,
  unitsPerRequest: 1,
  visitorRequests: 500,
  networkRequestsPerMinute: 60,
  requireVerification: false,
};
const JOB_FUNNEL_EVENT_MAX_LENGTH = 128;

const generationTexts = ({ prompt, previous = [] }: SummaryRequest) => [
  prompt,
  ...previous.flatMap(({ title, text }) => [title, text]),
];

const failureStatus = (signal: AbortSignal, error: unknown) =>
  signal.aborted ? 499 : classifyRouteError(error, 500).status;

const jobSearchUsage = createContextKey<JobSearchUsage>();
function usageOf(context: RequestContext) {
  const usage = context.get(jobSearchUsage);
  if (!usage) throw new Error('Missing job search usage');
  return usage;
}

export function createApiRouter(
  env: object,
  {
    resolveModel = defaultResolveModel,
    waitUntil,
  }: {
    resolveModel?: typeof defaultResolveModel;
    waitUntil?: (task: Promise<unknown>) => void;
  } = {},
) {
  const router = createRouter({
    defaultHandler: () => apiError(404, 'Not found'),
  });
  const geo = lazy(() =>
    createGeoRestrictionMiddleware(validateGeoEnvironment(env)),
  );
  const geoGuard: Middleware = (context, next) => geo()(context, next);
  const model = lazy(() => resolveModel(validateOpenAiEnvironment(env)));
  const jobMatchModel = lazy(() =>
    resolveModel(validateOpenAiEnvironment(env), 'job-match'),
  );
  const jobs = lazy(() => validateJobsEnvironment(env));
  const github = lazy(() => validateGithubEnvironment(env));
  const knownAssets = createWorkerKnownAssetsLoader(env);
  function register<T>(
    path: string,
    schema: z.core.$ZodType<T>,
    maxBodyBytes: number,
    handler: (
      payload: T,
      request: Request,
      context: RequestContext,
    ) => Promise<Response>,
    errorPolicy: RouteErrorPolicy,
    {
      guards = () => [],
      guardsBeforeBody = [],
    }: {
      guards?: (
        key: ReturnType<typeof bodyValidation<T>>['key'],
      ) => Middleware[];
      guardsBeforeBody?: Middleware[];
    } = {},
  ) {
    const body = bodyValidation(schema, maxBodyBytes);
    const errorGuard = createRouteErrorMiddleware(path, body.key, errorPolicy);
    const methodGuard: Middleware = ({ request }, next) =>
      request.method === 'POST'
        ? next()
        : apiError(405, 'Method not allowed', { headers: { Allow: 'POST' } });
    router.route('ANY', path, {
      middleware: [
        methodGuard,
        errorGuard,
        sameOriginGuard,
        geoGuard,
        ...guardsBeforeBody,
        body.middleware,
        ...guards(body.key),
      ],
      handler: (context: RequestContext) => {
        const payload = context.get(body.key);
        if (payload === undefined)
          throw new Error('Missing validated request body');
        return handler(payload, context.request, context);
      },
    });
  }
  function registerBodiless(
    path: string,
    handlers: Partial<
      Record<
        'GET' | 'DELETE',
        {
          handle: (context: RequestContext) => Promise<Response>;
          errorMessage: string;
        }
      >
    >,
  ) {
    const handlerFor = (method: string) =>
      Object.hasOwn(handlers, method)
        ? handlers[method as keyof typeof handlers]
        : undefined;
    const methodGuard: Middleware = ({ request }, next) =>
      handlerFor(request.method)
        ? next()
        : apiError(405, 'Method not allowed', {
            headers: { Allow: Object.keys(handlers).join(', ') },
          });
    const errorMiddleware = new Map(
      Object.entries(handlers).map(([method, { errorMessage }]) => [
        method,
        createRouteErrorMiddleware(path, undefined, serverErrors(errorMessage)),
      ]),
    );
    const routeErrors: Middleware = (context, next) => {
      const middleware = errorMiddleware.get(context.request.method);
      if (!middleware) throw new Error('Missing method handler');
      return middleware(context, next);
    };
    router.route('ANY', path, {
      middleware: [methodGuard, routeErrors, crossSiteGuard, geoGuard],
      handler: (context: RequestContext) => {
        const handler = handlerFor(context.request.method);
        if (!handler) throw new Error('Missing method handler');
        return handler.handle(context);
      },
    });
  }
  type AdminStub = ReturnType<Env['ADMIN']['getByName']>;
  function record(send: (admin: AdminStub) => Promise<unknown>) {
    if (!waitUntil) return;
    async function write() {
      try {
        await send((env as Env).ADMIN.getByName('dashboard'));
      } catch {
        // oxlint-disable-next-line no-console
        console.error({ category: 'admin_event_unavailable' });
      }
    }
    waitUntil(write());
  }
  async function recorded<T>(
    activity: Generation,
    { signal }: Request,
    generate: (observeUsage: ObserveUsage) => Promise<T>,
  ) {
    const event: GenerationEvent = {
      activity,
      status: 200,
      input: null,
      output: null,
    };
    try {
      return await generate((usage) => {
        event.input = usage.inputTokens ?? null;
        event.output = usage.outputTokens ?? null;
      });
    } catch (error) {
      event.status = failureStatus(signal, error);
      throw error;
    } finally {
      record((admin) => admin.record(event));
    }
  }
  function generationRoute(
    activity: Generation,
    path: string,
    visitorRequests: number,
    generate: (
      prompt: string,
      model: LanguageModel,
      abortSignal: AbortSignal,
      observeUsage: ObserveUsage,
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
          await recorded(activity, request, async (observeUsage) =>
            generate(prompt, model(), request.signal, observeUsage, previous),
          ),
        ),
      serverErrors('Failed to generate content'),
      {
        guards: (key) => [
          createProfanityFilter(key, generationTexts),
          createBudgetGuard(env, path, {
            pool: GENERATION_POOL,
            dailyUnits: 500,
            networkRequestsPerMinute: 100,
            // Reserve the worst case up front, including automatic SDK retries.
            unitsPerRequest: 1 + SECTION_GENERATION_MAX_RETRIES,
            visitorRequests,
          }),
        ],
      },
    );
  }
  router.route('POST', '/api/csp-report', {
    handler: ({ request }) => handleCspReport(request),
  });
  router.route('ANY', FLAGS_PATH, {
    handler: ({ request }) => handleFlagsRequest(request, env),
  });
  generationRoute(
    'Summary',
    '/api/summaries',
    6,
    (prompt, model, signal, observe, previous) =>
      createSummaries(prompt, model, signal, previous, observe),
  );
  generationRoute('Skills', '/api/skills', 6, createSkills);
  generationRoute('Experience', '/api/experience', 20, createExperience);
  function recordCooldown(provider: JobProvider, until: number) {
    const write = async () => {
      try {
        await (env as Env).REQUEST_BUDGET.getByName(
          GENERATION_POOL,
        ).recordProviderCooldown(provider, until);
      } catch {
        // oxlint-disable-next-line no-console
        console.error({ category: 'provider_cooldown_unavailable', provider });
      }
    };
    waitUntil?.(write());
  }
  const refuseWithoutJobSearch = async () =>
    (await workerFlags(env)).jobSearchDemo
      ? undefined
      : apiError(404, 'Not found');
  const admitJobSearch: Middleware = async (context, next) => {
    const started = Date.now();
    const refused = await refuseWithoutJobSearch();
    if (refused) return refused;
    const usage = newJobSearchUsage();
    context.set(jobSearchUsage, usage);
    let status: number | undefined;
    try {
      const response = await next();
      status = response.status;
      return response;
    } catch (error) {
      status = failureStatus(context.request.signal, error);
      throw error;
    } finally {
      // oxlint-disable-next-line no-console
      console.log({
        category: 'job_search_usage',
        status,
        ...usage,
        totalLatencyMs: Date.now() - started,
      });
    }
  };
  register(
    JOB_SEARCH_PATH,
    jobSearchRequestSchema,
    jobSearchBodyLimit,
    async (payload, request, context) => {
      const found = await recorded('JobSearch', request, async (observeUsage) =>
        searchJobs(payload, {
          tiers: createJobProviders(jobs()),
          cooldowns: {
            active: context.get(providerCooldowns),
            record: recordCooldown,
          },
          model: jobMatchModel(),
          signal: request.signal,
          usage: usageOf(context),
          observeUsage,
        }),
      );
      if (found.results.length)
        record((admin) =>
          admin.countJobFunnel({ event: 'search_with_results' }),
        );
      return Response.json(found);
    },
    serverErrors('Failed to search jobs'),
    {
      guards: (key) => [
        (context, next) => {
          const { area, workMode } = context.get(key) ?? {};
          Object.assign(usageOf(context), { area, workMode });
          return next();
        },
        createProfanityFilter(key, jobSearchTexts, { code: 'filtered' }),
        createBudgetGuard(env, JOB_SEARCH_PATH, () => ({
          pool: GENERATION_POOL,
          bucket: 'jobs',
          dailyUnits: jobs().dailyLimit,
          networkRequestsPerMinute: 20,
          unitsPerRequest: 1 + JOB_MATCH_MAX_RETRIES,
          visitorRequests: 10,
        })),
      ],
      guardsBeforeBody: [admitJobSearch],
    },
  );
  register(
    ROLE_IDEAS_PATH,
    roleIdeasRequestSchema,
    roleIdeasBodyLimit,
    async (payload, request) =>
      Response.json(
        await recorded('RoleIdeas', request, async (observeUsage) =>
          brainstormRoleIdeas(
            payload,
            jobMatchModel(),
            request.signal,
            observeUsage,
          ),
        ),
      ),
    serverErrors('Failed to brainstorm role ideas'),
    {
      guards: (key) => [
        createProfanityFilter(key, roleIdeasTexts, { code: 'filtered' }),
        createBudgetGuard(env, ROLE_IDEAS_PATH, {
          pool: GENERATION_POOL,
          bucket: 'role-ideas',
          dailyUnits: 200,
          networkRequestsPerMinute: 20,
          unitsPerRequest: 1 + ROLE_IDEAS_MAX_RETRIES,
          visitorRequests: 10,
        }),
      ],
      guardsBeforeBody: [
        async (_context, next) => (await refuseWithoutJobSearch()) ?? next(),
      ],
    },
  );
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
    {
      guards: () => [
        createBudgetGuard(env, '/api/errors', ERROR_TELEMETRY_BUDGET),
      ],
    },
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
    {
      guards: () => [
        createBudgetGuard(env, '/api/report-issue', USER_ISSUE_REPORT_BUDGET),
      ],
    },
  );
  const personalHistory = createPersonalHistory(env);
  const admin = createAdmin(env, personalHistory);
  register(
    EXPORT_PATH,
    exportSchema,
    jsonBodyLimit(6 * 64 + 4),
    (data) => admin.recordExport(data),
    serverErrors('Failed to record export'),
    {
      guards: () => [
        createBudgetGuard(env, EXPORT_PATH, {
          pool: 'exports',
          ...REPORT_BUDGET,
        }),
      ],
    },
  );
  register(
    JOB_FUNNEL_PATH,
    jobFunnelEventSchema,
    jsonBodyLimit(JOB_FUNNEL_EVENT_MAX_LENGTH),
    (event) => admin.countJobFunnel(event),
    serverErrors('Failed to record job-search activity'),
    {
      guards: () => [
        createBudgetGuard(env, JOB_FUNNEL_PATH, {
          pool: 'job-funnel',
          ...REPORT_BUDGET,
        }),
      ],
    },
  );
  register(
    ADMIN_PATHS.link,
    requestCodeRequestSchema,
    authBodyLimit,
    (data, request) => admin.link(data, request),
    AUTH_ERROR_POLICY,
  );
  register(
    ADMIN_PATHS.redeem,
    redeemSchema,
    authBodyLimit,
    (data) => admin.redeem(data),
    AUTH_ERROR_POLICY,
  );
  register(
    ADMIN_PATHS.dashboard,
    dashboardSchema,
    authBodyLimit,
    (data, request) => admin.dashboard(data, request),
    serverErrors('Failed to read dashboard'),
  );
  register(
    ADMIN_PATHS.logout,
    signOutRequestSchema,
    authBodyLimit,
    (data, request) => admin.logout(data, request),
    serverErrors('Failed to sign out'),
  );
  register(
    AUTH_PATHS.requestCode,
    requestCodeRequestSchema,
    authBodyLimit,
    (data, request) => personalHistory.requestCode(data, request),
    AUTH_ERROR_POLICY,
  );
  register(
    AUTH_PATHS.verifyCode,
    verifyCodeRequestSchema,
    authBodyLimit,
    (data, request) => personalHistory.verifyCode(data, request),
    AUTH_ERROR_POLICY,
  );
  register(
    AUTH_PATHS.cancelCode,
    cancelCodeRequestSchema,
    authBodyLimit,
    (data, request) => personalHistory.cancelCode(data, request),
    AUTH_ERROR_POLICY,
  );
  register(
    AUTH_PATHS.signOut,
    signOutRequestSchema,
    authBodyLimit,
    (data, request) => personalHistory.signOut(data, request),
    serverErrors('Failed to sign out'),
  );
  register(
    TIMELINE_VERSIONS_PATH,
    saveVersionRequestSchema,
    saveRequestBodyLimit,
    (data, request) => personalHistory.saveVersion(data, request),
    serverErrors('Failed to save Resume version'),
  );
  const versionId = ({ params }: RequestContext) =>
    (params as { versionId?: string }).versionId ?? '';
  registerBodiless(TIMELINE_PATH, {
    GET: {
      handle: ({ request }) => personalHistory.readTimeline(request),
      errorMessage: 'Failed to read Resume timeline',
    },
    DELETE: {
      handle: ({ request }) => personalHistory.deleteTimeline(request),
      errorMessage: 'Failed to delete Resume timeline',
    },
  });
  registerBodiless(TIMELINE_VERSION_PATTERN, {
    GET: {
      handle: (context) =>
        personalHistory.readVersion(context.request, versionId(context)),
      errorMessage: 'Failed to read Resume timeline',
    },
    DELETE: {
      handle: (context) =>
        personalHistory.deleteVersion(context.request, versionId(context)),
      errorMessage: 'Failed to delete Resume version',
    },
  });
  const resendWebhook = createResendWebhook(env);
  router.route('ANY', RESEND_WEBHOOK_PATH, {
    middleware: [
      ({ request }, next) =>
        request.method === 'POST'
          ? next()
          : apiError(405, 'Method not allowed', { headers: { Allow: 'POST' } }),
      createRouteErrorMiddleware(
        RESEND_WEBHOOK_PATH,
        undefined,
        serverErrors('Failed to record webhook event'),
      ),
    ],
    handler: ({ request }) => resendWebhook(request),
  });
  return router;
}
