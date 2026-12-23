import { mock } from 'bun:test';
import { contractRequest, unlimitedBudget } from './contract-request.ts';

export * from './job-provider-payloads.ts';

export const jobSearchFlags = {
  getBooleanValue: async (key: string) => key === 'jobSearchDemo',
};

export const jobSearchEnv = {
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

type Respond = (url: URL, init?: RequestInit) => Response | Promise<Response>;

const PROVIDER_ORIGINS = {
  usajobs: 'https://data.usajobs.gov',
  jsearch: 'https://api.openwebninja.com',
  jooble: 'https://jooble.org',
};

export function stubJobProviders(
  responders: Partial<Record<keyof typeof PROVIDER_ORIGINS, Respond>>,
) {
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
