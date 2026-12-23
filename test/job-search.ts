import { mock } from 'bun:test';
import { contractRequest, unlimitedBudget } from './contract-request.ts';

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

export type UsaJobsItemOptions = {
  id?: string;
  title?: string;
  employer?: string;
  url?: string;
  display?: string;
  places?: { city: string; state?: string; country?: string }[];
  duties?: string | string[];
  summary?: string;
  pay?: { min: string; max: string; code: string };
  posted?: string;
  closes?: string;
  remote?: boolean;
  telework?: boolean;
};

export function usaJobsItem({
  id = '1',
  title = 'Records Clerk',
  employer = 'Veterans Health Administration',
  url = `https://www.usajobs.gov:443/GetJob/ViewDetails/${id}`,
  display = 'Denver, Colorado',
  places = [{ city: 'Denver', state: 'Colorado' }],
  duties = ['Maintains patient records and answers routine questions.'],
  summary = 'Applicants need one year of experience filing, scanning and retrieving records in an office.',
  pay = { min: '41000.0', max: '53000.0', code: 'PA' },
  posted = '2026-01-01T00:00:00.0000',
  closes = '2026-01-20T23:59:59.9970',
  remote = false,
  telework,
}: UsaJobsItemOptions = {}) {
  return {
    MatchedObjectId: id,
    MatchedObjectDescriptor: {
      PositionTitle: title,
      OrganizationName: employer,
      PositionURI: url,
      PositionLocationDisplay: display,
      PositionLocation: places.map(
        ({ city, state, country = 'United States' }) => ({
          LocationName: state ? `${city}, ${state}` : city,
          CountryCode: country,
          CountrySubDivisionCode: state,
          CityName: state ? `${city}, ${state}` : city,
        }),
      ),
      PositionRemuneration: [
        {
          MinimumRange: pay.min,
          MaximumRange: pay.max,
          RateIntervalCode: pay.code,
        },
      ],
      PublicationStartDate: posted,
      ApplicationCloseDate: closes,
      QualificationSummary: summary,
      UserArea: {
        Details: {
          MajorDuties: duties,
          RemoteIndicator: remote,
          TeleworkEligible: telework,
        },
      },
    },
  };
}

export const usaJobsBody = (items: unknown[]) => ({
  SearchResult: {
    SearchResultCount: items.length,
    SearchResultItems: items,
  },
});

export const jsearchJob = (overrides: object = {}) => ({
  job_id: 'abc',
  job_title: 'Warehouse Associate',
  employer_name: 'Front Range Freight',
  job_publisher: 'Indeed',
  job_apply_link: 'https://www.indeed.com/viewjob?jk=1',
  job_apply_is_direct: false,
  apply_options: [],
  job_description: 'Picks, packs and ships orders on the day shift.',
  job_is_remote: false,
  job_posted_at_datetime_utc: '2026-01-05T00:00:00.000Z',
  job_location: 'Denver, CO',
  job_city: 'Denver',
  job_state: 'Colorado',
  job_country: 'US',
  job_salary_string: null,
  job_min_salary: null,
  job_max_salary: null,
  job_salary_period: null,
  ...overrides,
});

export const jsearchBody = (jobs: unknown[]) => ({
  status: 'OK',
  data: { jobs, cursor: null },
});

export const joobleJob = (overrides: object = {}) => ({
  id: 1,
  title: 'Line Cook',
  location: 'Denver, CO',
  snippet: 'Prepares meals for the dinner service.',
  salary: '',
  source: 'kitchens.example',
  type: '',
  link: 'https://jooble.org/desc/1?ckey=cook',
  company: 'Mile High Diner',
  updated: '2026-01-06T12:55:35.3870000',
  ...overrides,
});

export const joobleBody = (jobs: unknown[]) => ({
  totalCount: jobs.length,
  jobs,
});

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
