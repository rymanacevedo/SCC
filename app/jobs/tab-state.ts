import {
  attributionSchema,
  COLORADO_AREAS,
  matchedOpeningSchema,
  TARGET_ROLE_MAX_LENGTH,
  WORK_MODES,
} from '../../shared/schemas/jobs.ts';
import {
  BoundedRoleIdeasSchema,
  ROLE_IDEA_INTERESTS_MAX_LENGTH,
} from '../../shared/schemas/role-ideas.ts';
import { z } from '../../shared/zod.ts';
import type { Shortlist } from './matched-openings.tsx';
import {
  type JobSearchPreferences,
  MATCH_SECTIONS,
  type MatchSection,
} from './request.ts';
import type { RoleBrainstorm } from './role-ideas.tsx';
import { JOB_SEARCH_KEY, jobSearchGeneration } from './tab-storage.ts';

const JOB_SEARCH_VERSION = 1;

/**
 * What a Revisit brings back to the Split Workbench. Search results stay out:
 * their Match analysis may describe a Resume the user has since edited.
 */
export interface JobSearchTabState {
  preferences: JobSearchPreferences;
  excluded: readonly MatchSection[];
  shortlist: Shortlist;
  brainstorm: RoleBrainstorm;
}

const recordSchema = z.object({
  version: z.literal(JOB_SEARCH_VERSION),
  preferences: z.object({
    area: z.enum(COLORADO_AREAS),
    workMode: z.enum(WORK_MODES),
    targetRole: z.string().check(z.maxLength(TARGET_ROLE_MAX_LENGTH)),
  }),
  excluded: z.array(z.enum(MATCH_SECTIONS)),
  shortlist: z.array(
    z.object({
      opening: matchedOpeningSchema,
      attribution: z.optional(attributionSchema),
    }),
  ),
  brainstorm: z.object({
    interests: z.string().check(z.maxLength(ROLE_IDEA_INTERESTS_MAX_LENGTH)),
    ideas: z.optional(BoundedRoleIdeasSchema.shape.ideas),
  }),
});

const defaultState = (): JobSearchTabState => ({
  preferences: { area: 'all-colorado', workMode: 'any', targetRole: '' },
  excluded: [],
  shortlist: new Map(),
  brainstorm: { interests: '', ideas: undefined },
});

function read(): JobSearchTabState {
  try {
    const raw = window.sessionStorage.getItem(JOB_SEARCH_KEY);
    if (raw === null) return defaultState();
    const { preferences, excluded, shortlist, brainstorm } = recordSchema.parse(
      JSON.parse(raw),
    );
    return {
      preferences,
      excluded,
      shortlist: new Map(shortlist.map((entry) => [entry.opening.id, entry])),
      brainstorm: { interests: brainstorm.interests, ideas: brainstorm.ideas },
    };
  } catch {
    return defaultState();
  }
}

/** Never throws: without usable storage the state lasts only as long as the page. */
export function openJobSearchTab() {
  const opened = jobSearchGeneration();
  return {
    restored: read(),
    /** Does nothing once the tab was cleared, so a late answer cannot bring its state back. */
    save(state: JobSearchTabState) {
      if (jobSearchGeneration() !== opened) return;
      try {
        window.sessionStorage.setItem(
          JOB_SEARCH_KEY,
          JSON.stringify({
            ...state,
            version: JOB_SEARCH_VERSION,
            excluded: [...state.excluded],
            brainstorm: {
              ...state.brainstorm,
              ideas: state.brainstorm.ideas && [...state.brainstorm.ideas],
            },
            shortlist: [...state.shortlist.values()],
          } satisfies z.input<typeof recordSchema>),
        );
      } catch {}
    },
  };
}
