import type {
  JobSearchResponse,
  MatchedOpening,
} from '../shared/schemas/jobs.ts';

type MatchedOpeningOptions = Partial<Omit<MatchedOpening, 'match'>> & {
  match?: Partial<MatchedOpening['match']>;
};

export const matchedOpening = ({
  match,
  ...opening
}: MatchedOpeningOptions = {}): MatchedOpening => ({
  id: 'usajobs:0000000000000001',
  title: 'Records Clerk',
  employer: 'Veterans Health Administration',
  location: 'Denver, Colorado',
  workMode: 'onsite',
  provider: 'usajobs',
  source: 'USAJOBS',
  sourceUrl: 'https://www.usajobs.gov/job/1',
  urlType: 'direct_employer',
  fairChance: 'unknown',
  ...opening,
  match: {
    fitLevel: 'strong',
    whyItFits: 'Your records work lines up with this role.',
    matchedSkills: ['Filing'],
    qualificationGaps: ['One year of scanning experience'],
    ...match,
  },
});

export const jobSearchReply = (
  results: MatchedOpening[] = [matchedOpening()],
): JobSearchResponse => ({
  searchedAt: '2026-12-23T12:00:00.000Z',
  partialSources: false,
  attributions: [
    { provider: 'usajobs', label: 'USAJOBS', url: 'https://www.usajobs.gov' },
  ],
  results,
});
