import {
  afterEach,
  beforeEach,
  jest,
  mock,
  setSystemTime,
  spyOn,
} from 'bun:test';
import { contractRequest, unlimitedBudget } from './contract-request.ts';

export * from './job-provider-payloads.ts';

export const jobSearchFlags = {
  getBooleanValue: async (key: string) => key === 'jobSearchDemo',
};

export const jobSearchEnv = {
  ADMIN: {
    getByName: () => ({
      record: async () => {},
      countJobFunnel: async () => {},
    }),
  },
  ALLOWED_COUNTRIES: 'US',
  FLAGS: jobSearchFlags,
  OPENAI_API_KEY: 'test',
  REQUEST_BUDGET: unlimitedBudget,
  USAJOBS_API_KEY: 'usajobs-key',
  USAJOBS_USER_AGENT: 'registered@example.com',
};

export const twoProviderEnv = {
  ...jobSearchEnv,
  JSEARCH_API_KEY: 'jsearch-key',
};

export const threeProviderEnv = {
  ...twoProviderEnv,
  JOOBLE_API_KEY: 'jooble-key',
};

export const jobSearchBody = {
  area: 'denver-metro',
  workMode: 'any',
  targetRole: 'Records Clerk',
  resume: {
    experience: [
      {
        jobTitle: 'Office Assistant',
        employer: 'Acme',
        city: 'Denver',
        state: 'CO',
        startDate: '2020',
        currentlyEmployed: true,
        details: ['Filed patient records'],
      },
    ],
  },
};

export const jobSearchRequest = (
  body: unknown = jobSearchBody,
  init?: Parameters<typeof contractRequest>[2],
) => contractRequest('/api/jobs/search', body, init);

export type Respond = (
  url: URL,
  init?: RequestInit,
) => Response | Promise<Response>;

const PROVIDER_ORIGINS = {
  usajobs: 'https://data.usajobs.gov',
  jsearch: 'https://api.openwebninja.com',
  jooble: 'https://jooble.org',
};

export type Responders = Partial<
  Record<keyof typeof PROVIDER_ORIGINS, Respond>
>;

export function stubJobProviders(responders: Responders) {
  const calls: {
    url: URL;
    method?: string;
    headers: Headers;
    body?: unknown;
  }[] = [];
  const fetchStub = mock(
    async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = new URL(input instanceof Request ? input.url : input);
      const respond = Object.entries(PROVIDER_ORIGINS)
        .filter(([, origin]) => origin === url.origin)
        .map(([provider]) => responders[provider as keyof typeof responders])
        .find(Boolean);
      if (!respond) throw new Error(`Unexpected request to ${url.origin}`);
      calls.push({
        url,
        method: init?.method,
        headers: new Headers(init?.headers),
        body:
          typeof init?.body === 'string' ? JSON.parse(init.body) : undefined,
      });
      return respond(url, init);
    },
  );
  globalThis.fetch = fetchStub as unknown as typeof fetch;
  return calls;
}

export const stubUsaJobs = (respond: Respond) =>
  stubJobProviders({ usajobs: respond });

export const matchFor = (candidateId: string, overrides: object = {}) => ({
  candidateId,
  fitLevel: 'strong',
  whyItFits: 'Your records work lines up with this role.',
  matchedSkills: ['Filing'],
  qualificationGaps: [],
  gapActionSection: null,
  ...overrides,
});

export const everyMatch = Array.from({ length: 8 }, (_, index) =>
  matchFor(String(index)),
);

export const stalled = () => new Promise<Response>(() => {});

export type JobSearchAnswer = {
  partialSources: boolean;
  attributions: { provider: string; label: string; url: string }[];
  results: ({
    id: string;
    title: string;
    provider: string;
    sourceUrl: string;
    match: Record<string, unknown>;
  } & Record<string, unknown>)[];
};

export function setUpJobSearch() {
  const originalFetch = globalThis.fetch;
  let log: ReturnType<typeof spyOn<Console, 'log'>>;
  let errorLog: ReturnType<typeof spyOn<Console, 'error'>>;
  beforeEach(() => {
    setSystemTime(new Date('2026-01-10T12:00:00.000Z'));
    log = spyOn(console, 'log').mockImplementation(() => {});
    errorLog = spyOn(console, 'error').mockImplementation(() => {});
  });
  afterEach(() => {
    jest.useRealTimers();
    setSystemTime();
    mock.restore();
    globalThis.fetch = originalFetch;
  });
  const usageLogs = () =>
    log.mock.calls
      .map(([entry]) => entry as Record<string, unknown>)
      .filter(({ category }) => category === 'job_search_usage');
  return {
    usageLogs,
    usage: () => usageLogs().at(-1),
    errorLog: () => errorLog,
    logged: () => JSON.stringify([log.mock.calls, errorLog.mock.calls]),
  };
}
