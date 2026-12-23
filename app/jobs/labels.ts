import type { FairChanceBoard } from '../../shared/job-funnel.ts';
import type {
  ColoradoArea,
  FitLevel,
  Opening,
  OpeningWorkMode,
  WorkMode,
} from '../../shared/schemas/jobs.ts';

export const AREA_LABELS: Record<ColoradoArea, string> = {
  'all-colorado': 'All Colorado',
  'denver-metro': 'Denver Metro',
  'boulder-broomfield': 'Boulder / Broomfield',
  'colorado-springs': 'Colorado Springs',
  'fort-collins-northern-co': 'Fort Collins / Northern CO',
  pueblo: 'Pueblo',
  'grand-junction': 'Grand Junction',
};

export const WORK_MODE_LABELS: Record<
  WorkMode | Exclude<OpeningWorkMode, 'unknown'>,
  string
> = {
  any: 'Any',
  remote: 'Remote',
  hybrid: 'Hybrid',
  telework: 'Telework eligible',
  onsite: 'On-site',
};

export const FIT_LABELS: Record<FitLevel, string> = {
  strong: 'Strong fit',
  good: 'Good fit',
  stretch: 'Stretch fit',
};

export const FAIR_CHANCE_BOARD_LABELS: Record<FairChanceBoard, string> = {
  'honest-jobs': 'Honest Jobs',
  'connecting-colorado': 'Connecting Colorado',
};

export function outboundLabel({
  provider,
  urlType,
}: Pick<Opening, 'provider' | 'urlType'>): string {
  if (urlType === 'direct_employer')
    return provider === 'usajobs' ? 'Apply on USAJOBS ↗' : 'Apply directly ↗';
  return provider === 'jooble' ? 'View on Jooble ↗' : 'View opening ↗';
}

const dateFormat = new Intl.DateTimeFormat('en-US', {
  dateStyle: 'medium',
  timeZone: 'UTC',
});
export const formatOpeningDate = (value: string) =>
  dateFormat.format(new Date(value));
