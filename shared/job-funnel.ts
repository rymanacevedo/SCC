import { FIT_LEVELS, type FitLevel } from './schemas/jobs.ts';
import { longest } from './schemas/section-size.ts';
import { z } from './zod.ts';

export const FAIR_CHANCE_BOARDS = [
  'honest-jobs',
  'connecting-colorado',
] as const;
export type FairChanceBoard = (typeof FAIR_CHANCE_BOARDS)[number];

const fitLevel = z.enum(FIT_LEVELS);

/** The only things a browser may report: closed choices, never free text. */
export const jobFunnelEventSchema = z.discriminatedUnion('event', [
  z.strictObject({ event: z.literal('visit') }),
  z.strictObject({ event: z.literal('shortlist_save'), fitLevel }),
  z.strictObject({ event: z.literal('apply_click'), fitLevel }),
  z.strictObject({
    event: z.literal('fair_chance_click'),
    board: z.enum(FAIR_CHANCE_BOARDS),
  }),
]);
export type JobFunnelEvent = z.infer<typeof jobFunnelEventSchema>;

const LONGEST_EVENTS: JobFunnelEvent[] = [
  { event: 'visit' },
  { event: 'shortlist_save', fitLevel: longest(FIT_LEVELS) },
  { event: 'apply_click', fitLevel: longest(FIT_LEVELS) },
  { event: 'fair_chance_click', board: longest(FAIR_CHANCE_BOARDS) },
];
export const JOB_FUNNEL_REQUEST_SIZE = {
  stringLength: 0,
  structureBytes: Math.max(
    ...LONGEST_EVENTS.map((event) => JSON.stringify(event).length),
  ),
} as const;

/** The Worker counts searches with results itself, so a browser cannot report one. */
export type JobFunnelCount = JobFunnelEvent | { event: 'search_with_results' };

export type JobFunnelMetric =
  | 'visit'
  | 'search_with_results'
  | `${'shortlist_save' | 'apply_click'}:${FitLevel}`
  | `fair_chance_click:${FairChanceBoard}`;

export function jobFunnelMetric(count: JobFunnelCount): JobFunnelMetric {
  switch (count.event) {
    case 'shortlist_save':
    case 'apply_click':
      return `${count.event}:${count.fitLevel}`;
    case 'fair_chance_click':
      return `${count.event}:${count.board}`;
    default:
      return count.event;
  }
}

export type JobFunnel = {
  visits: number;
  searchesWithResults: number;
  shortlistSaves: Record<FitLevel, number>;
  applyClicks: Record<FitLevel, number>;
  fairChanceClicks: Record<FairChanceBoard, number>;
};
