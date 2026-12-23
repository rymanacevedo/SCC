import { sha256Hex } from '../../../shared/hash.ts';
import {
  FIT_LEVELS,
  type JobMatchAnalysis,
  type MatchedOpening,
} from '../../../shared/schemas/jobs.ts';
import { type CandidateOpening, canonicalUrl } from './opening.ts';

export class InvalidGroundingError extends Error {
  constructor() {
    super('No returned match maps to a candidate Opening.');
    this.name = 'InvalidGroundingError';
  }
}

function cleaned(items: string[]) {
  const unique = new Map<string, string>();
  for (const item of items.map((text) => text.trim()))
    if (item && !unique.has(item.toLowerCase()))
      unique.set(item.toLowerCase(), item);
  return [...unique.values()];
}

async function toMatchedOpening(
  {
    description: _description,
    places: _places,
    locationNegotiable: _locationNegotiable,
    ...facts
  }: CandidateOpening,
  {
    fitLevel,
    whyItFits,
    matchedSkills,
    qualificationGaps,
    gapActionSection,
  }: JobMatchAnalysis['matches'][number],
): Promise<MatchedOpening> {
  const gaps = cleaned(qualificationGaps);
  const hash = await sha256Hex(
    canonicalUrl(facts.sourceUrl) ?? facts.sourceUrl,
  );
  return {
    id: `${facts.provider}:${hash.slice(0, 16)}`,
    ...facts,
    match: {
      fitLevel,
      whyItFits: whyItFits.trim(),
      matchedSkills: cleaned(matchedSkills),
      qualificationGaps: gaps,
      ...(gaps.length > 0 && gapActionSection ? { gapActionSection } : {}),
    },
  };
}

/** Pairs each analysis with `candidates[Number(candidateId)]`, keeping source facts verbatim. */
export async function joinMatches(
  { matches }: JobMatchAnalysis,
  candidates: CandidateOpening[],
) {
  const remaining = new Map(
    candidates.map((candidate, index) => [String(index), candidate]),
  );
  const joined: Promise<MatchedOpening>[] = [];
  for (const match of matches) {
    const candidate = remaining.get(match.candidateId);
    if (!candidate) continue;
    remaining.delete(match.candidateId);
    joined.push(toMatchedOpening(candidate, match));
  }
  const rank = ({ match }: MatchedOpening) =>
    FIT_LEVELS.indexOf(match.fitLevel);
  return {
    results: (await Promise.all(joined)).toSorted(
      (left, right) => rank(left) - rank(right),
    ),
    droppedCandidateIds: matches.length - joined.length,
  };
}
