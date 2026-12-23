import { z } from 'zod';
import type { OpeningWorkMode } from '../../../shared/schemas/jobs.ts';
import { truncateText } from '../../../shared/text.ts';
import { withDeadline } from '../../lib/deadline.ts';
import { AREA_TABLE } from './areas.ts';
import {
  type CandidateOpening,
  collapseWhitespace,
  DESCRIPTION_MAX_LENGTH,
  formatPay,
  type OpeningPlace,
  parseSourceDate,
  type PayPeriod,
} from './opening.ts';
import {
  type JobProviderAdapter,
  JobProviderError,
  type JobQuery,
} from './provider.ts';

export const USAJOBS_BASE_URL = 'https://data.usajobs.gov';
export const USAJOBS_DEADLINE_MS = 4_000;
const RESULT_LIMIT = 10;
const DUTIES_MAX_LENGTH = 350;
const DESCRIPTION_MIN_LENGTH = 120;
const NEGOTIABLE_LOCATION = /location negotiable after selection/i;

const optional = <T extends z.ZodType>(schema: T) =>
  schema.nullish().catch(undefined);
const indicator = optional(
  z.union([z.boolean(), z.stringbool({ truthy: ['true'], falsy: ['false'] })]),
);

const responseSchema = z.object({
  SearchResult: z.object({ SearchResultItems: z.array(z.unknown()) }),
});
const itemSchema = z.object({
  MatchedObjectDescriptor: z.object({
    PositionTitle: z.string().trim().min(1),
    OrganizationName: z.string().trim(),
    PositionURI: z.string(),
    PositionLocationDisplay: z.string(),
    PositionLocation: z
      .array(
        z.object({
          LocationName: optional(z.string()),
          CountryCode: optional(z.string()),
          CountrySubDivisionCode: optional(z.string()),
          CityName: optional(z.string()),
        }),
      )
      .catch([]),
    PositionRemuneration: optional(
      z.array(
        z.object({
          MinimumRange: z.string(),
          MaximumRange: z.string(),
          RateIntervalCode: z.string(),
        }),
      ),
    ),
    PublicationStartDate: optional(z.string()),
    ApplicationCloseDate: optional(z.string()),
    QualificationSummary: optional(z.string()),
    UserArea: optional(
      z.object({
        Details: optional(
          z.object({
            MajorDuties: optional(z.union([z.string(), z.array(z.string())])),
            RemoteIndicator: indicator,
            TeleworkEligible: indicator,
          }),
        ),
      }),
    ),
  }),
});
type Descriptor = z.infer<typeof itemSchema>['MatchedObjectDescriptor'];

function searchUrl(baseUrl: string, { area, workMode, role }: JobQuery) {
  const url = new URL(`${baseUrl.replace(/\/+$/, '')}/api/search`);
  const { cities } = AREA_TABLE[area];
  if (role) url.searchParams.set('Keyword', role);
  if (workMode === 'remote') url.searchParams.set('RemoteIndicator', 'True');
  else
    url.searchParams.set(
      'LocationName',
      cities.map((city) => `${city}, Colorado`).join(';') || 'Colorado',
    );
  url.searchParams.set('ResultsPerPage', String(RESULT_LIMIT));
  url.searchParams.set('Fields', 'Full');
  return url;
}

function toPlace({
  LocationName,
  CityName,
  CountryCode,
  CountrySubDivisionCode,
}: Descriptor['PositionLocation'][number]): OpeningPlace {
  const [city, region] = (CityName || LocationName || '')
    .split(',')
    .map((part) => part.trim());
  const domestic =
    !CountryCode || /^(?:US|USA|United States)$/i.test(CountryCode.trim());
  return {
    city: city || undefined,
    state:
      CountrySubDivisionCode ||
      region ||
      (domestic ? undefined : (CountryCode ?? undefined)),
  };
}

function describe({ UserArea, QualificationSummary }: Descriptor) {
  const duties = collapseWhitespace(
    [UserArea?.Details?.MajorDuties ?? ''].flat().join(' '),
  );
  const qualifications = collapseWhitespace(QualificationSummary ?? '');
  if (duties.length + qualifications.length < DESCRIPTION_MIN_LENGTH)
    return undefined;
  return truncateText(
    `${truncateText(duties, DUTIES_MAX_LENGTH)} ${qualifications}`.trim(),
    DESCRIPTION_MAX_LENGTH,
  );
}

const PAY_RULES: Record<
  string,
  { period: PayPeriod; plausible: (min: number) => boolean } | undefined
> = {
  PA: { period: 'year', plausible: (min) => min >= 1000 },
  PH: { period: 'hour', plausible: (min) => min > 1 },
};

function payOf({ PositionRemuneration }: Descriptor) {
  const pay = PositionRemuneration?.[0];
  const rule = pay && PAY_RULES[pay.RateIntervalCode];
  if (!rule) return undefined;
  const min = Number(pay.MinimumRange);
  const max = Number(pay.MaximumRange);
  return rule.plausible(min) && min <= max
    ? formatPay(min, max, rule.period)
    : undefined;
}

function workModeOf({ UserArea }: Descriptor): OpeningWorkMode {
  const { RemoteIndicator, TeleworkEligible } = UserArea?.Details ?? {};
  if (RemoteIndicator) return 'remote';
  if (typeof TeleworkEligible !== 'boolean') return 'unknown';
  return TeleworkEligible ? 'hybrid' : 'onsite';
}

function toOpenings(item: unknown): CandidateOpening[] {
  const parsed = itemSchema.safeParse(item);
  if (!parsed.success) return [];
  const descriptor = parsed.data.MatchedObjectDescriptor;
  const description = describe(descriptor);
  if (!description) return [];
  return [
    {
      title: descriptor.PositionTitle,
      employer: descriptor.OrganizationName,
      location: descriptor.PositionLocationDisplay,
      workMode: workModeOf(descriptor),
      provider: 'usajobs',
      source: 'USAJOBS',
      sourceUrl: descriptor.PositionURI,
      urlType: 'direct_employer',
      fairChance: 'unknown',
      compensation: payOf(descriptor),
      postedAt: parseSourceDate(descriptor.PublicationStartDate),
      closesAt: parseSourceDate(descriptor.ApplicationCloseDate),
      description,
      places: descriptor.PositionLocation.map(toPlace),
      locationNegotiable: [
        descriptor.PositionLocationDisplay,
        ...descriptor.PositionLocation.map(({ LocationName }) => LocationName),
      ].some((name) => name && NEGOTIABLE_LOCATION.test(name)),
    },
  ];
}

export function createUsaJobsProvider({
  apiKey,
  userAgent,
  baseUrl = USAJOBS_BASE_URL,
}: {
  apiKey: string;
  userAgent: string;
  baseUrl?: string;
}): JobProviderAdapter {
  return {
    provider: 'usajobs',
    attribution: {
      provider: 'usajobs',
      label: 'USAJOBS',
      url: 'https://www.usajobs.gov',
    },
    search: (query, signal) =>
      withDeadline(
        { upstream: 'usajobs', timeoutMs: USAJOBS_DEADLINE_MS, signal },
        async (deadline) => {
          let status: number | undefined;
          try {
            const response = await fetch(searchUrl(baseUrl, query), {
              headers: {
                'Authorization-Key': apiKey,
                'User-Agent': userAgent,
              },
              signal: deadline,
            });
            status = response.status;
            if (!response.ok) throw new JobProviderError('usajobs', status);
            const items = responseSchema
              .parse(await response.json())
              .SearchResult.SearchResultItems.slice(0, RESULT_LIMIT);
            return {
              rawCount: items.length,
              openings: items.flatMap(toOpenings),
            };
          } catch {
            throw new JobProviderError('usajobs', status);
          }
        },
      ),
  };
}
