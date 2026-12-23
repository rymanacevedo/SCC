import type { JobMatchAnalysis, JobProvider } from '../shared/schemas/jobs.ts';
import type { RoleIdea, RoleIdeas } from '../shared/schemas/role-ideas.ts';
import { textsIn } from '../shared/text.ts';
import {
  joobleBody,
  joobleJob,
  jsearchBody,
  jsearchJob,
  usaJobsBody,
  usaJobsItem,
} from '../test/job-provider-payloads.ts';

export const OUTAGE_ROLE = 'Night Shift Lead';
export const EMPTY_ROLE = 'Lighthouse Keeper';

export const ROLE_IDEAS: RoleIdea[] = [
  {
    title: 'Inventory Clerk',
    whyItTransfers:
      'Your order picking carries over to counting and tracking stock.',
  },
  {
    title: 'Maintenance Helper',
    whyItTransfers:
      'Your work with a pallet jack shows you handle equipment safely.',
  },
  {
    title: 'Safety Assistant',
    whyItTransfers:
      'Your experience training new hires on safety carries over well.',
  },
];

const OUTAGE_FAILURES: Record<JobProvider, number> = {
  usajobs: 1,
  jsearch: 2,
  jooble: 1,
};

const OPENINGS: Record<JobProvider, unknown> = {
  usajobs: usaJobsBody([
    usaJobsItem({
      id: '810001',
      title: 'Supply Clerk',
      closes: '2099-12-31T23:59:59.9970',
    }),
  ]),
  jsearch: jsearchBody([
    jsearchJob({
      job_apply_is_direct: true,
      job_apply_link: 'https://careers.frontrangefreight.example/warehouse',
      job_min_salary: 21,
      job_max_salary: 24,
      job_salary_period: 'HOUR',
    }),
    jsearchJob({
      job_id: 'def',
      job_title: 'Forklift Trainer',
      job_apply_link: 'https://www.indeed.com/viewjob?jk=2',
      job_description: 'Trains new forklift operators. Requires OSHA 10.',
    }),
  ]),
  jooble: joobleBody([
    joobleJob({
      title: 'Overnight Stocker',
      company: 'Mile High Grocery',
      link: 'https://jooble.org/desc/1?ckey=stocker',
      snippet: 'Stocks shelves and unloads trucks overnight.',
    }),
  ]),
};
const NO_OPENINGS: Record<JobProvider, unknown> = {
  usajobs: usaJobsBody([]),
  jsearch: jsearchBody([]),
  jooble: joobleBody([]),
};

type Match = JobMatchAnalysis['matches'][number];

const MATCHES: Record<string, Omit<Match, 'candidateId'>> = {
  'Warehouse Associate': {
    fitLevel: 'strong',
    whyItFits: 'Your order picking and forklift work match this role closely.',
    matchedSkills: ['Order picking', 'Forklift operation'],
    qualificationGaps: [],
    gapActionSection: null,
  },
  'Overnight Stocker': {
    fitLevel: 'strong',
    whyItFits: 'Your experience packing orders carries over to stocking.',
    matchedSkills: ['Pallet jack operation'],
    qualificationGaps: [],
    gapActionSection: null,
  },
  'Supply Clerk': {
    fitLevel: 'good',
    whyItFits: 'Your warehouse experience lines up with keeping records.',
    matchedSkills: ['Safety procedures'],
    qualificationGaps: [],
    gapActionSection: null,
  },
  'Forklift Trainer': {
    fitLevel: 'stretch',
    whyItFits: 'Your experience training four new hires is a real start.',
    matchedSkills: ['Training new hires'],
    qualificationGaps: ['The listing asks for OSHA 10 training.'],
    gapActionSection: 'skills',
  },
};

function readPromptBlock(input: unknown, name: string): unknown {
  const block = textsIn(input)
    .join('\n')
    .match(new RegExp(`<${name}>\\n(.*)\\n</${name}>`))?.[1];
  if (!block) throw new Error(`The prompt has no ${name} block`);
  return JSON.parse(block);
}

/** The same Role ideas for every prompt that carries a Resume. */
export function suggestRoleIdeas(input: unknown): RoleIdeas {
  readPromptBlock(input, 'untrusted_resume');
  return { ideas: ROLE_IDEAS };
}

/** Match analysis of the Openings in a prompt, in the order MATCHES lists them. */
export function analyzeOpenings(input: unknown): JobMatchAnalysis {
  const openings = readPromptBlock(input, 'untrusted_openings') as {
    candidateId: string;
    title: string;
  }[];
  return {
    matches: Object.entries(MATCHES).flatMap(([title, match]) =>
      openings
        .filter((opening) => opening.title === title)
        .map(({ candidateId }) => ({ candidateId, ...match })),
    ),
  };
}

export interface JobProviderCall {
  provider: JobProvider;
  keywords: string;
  status: number;
}

async function readCall(request: Request, { pathname, searchParams }: URL) {
  const hasStubKey = (header: string) =>
    request.headers.get(header) === 'flow-stub';
  if (request.method === 'GET' && pathname === '/api/search')
    return {
      provider: 'usajobs',
      keywords: searchParams.get('Keyword') ?? '',
      authorized: hasStubKey('Authorization-Key') && hasStubKey('User-Agent'),
    } as const;
  if (request.method === 'GET' && pathname === '/jsearch/search-v2')
    return {
      provider: 'jsearch',
      keywords: searchParams.get('query') ?? '',
      authorized: hasStubKey('x-api-key'),
    } as const;
  if (request.method === 'POST' && pathname.startsWith('/api/')) {
    const { keywords } = (await request.json()) as { keywords: string };
    return {
      provider: 'jooble',
      keywords,
      authorized: pathname === '/api/flow-stub',
    } as const;
  }
  return undefined;
}

export function createJobProvidersStub() {
  const calls: JobProviderCall[] = [];

  function answer(provider: JobProvider, keywords: string) {
    if (keywords.includes(EMPTY_ROLE))
      return Response.json(NO_OPENINGS[provider]);
    const earlier = calls.filter(
      (call) => call.provider === provider && call.keywords === keywords,
    ).length;
    return keywords.includes(OUTAGE_ROLE) && earlier < OUTAGE_FAILURES[provider]
      ? new Response('Simulated outage', { status: 500 })
      : Response.json(OPENINGS[provider]);
  }

  return {
    async handle(request: Request, url: URL) {
      if (request.method === 'GET' && url.pathname === '/job-provider-calls')
        return Response.json(calls);
      const call = await readCall(request, url);
      if (!call) return undefined;
      const { provider, keywords, authorized } = call;
      const response = authorized
        ? answer(provider, keywords)
        : new Response('Unexpected credentials', { status: 401 });
      calls.push({ provider, keywords, status: response.status });
      return response;
    },
  };
}
