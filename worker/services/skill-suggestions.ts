import {
  GENERATED_OUTPUT_LIMITS,
  type SkillsSchema,
} from '../../shared/schemas/generation.ts';
import {
  defaultSkills,
  reserveSkills,
} from '../../shared/skill-suggestions.ts';
import type { z } from '../../shared/zod.ts';

type Skills = z.infer<typeof SkillsSchema>;

function normalize(label: string) {
  if (/[()]/u.test(label)) return '';
  const text = label
    .trim()
    .replace(/\s+/gu, ' ')
    .replace(/(?<=[^\p{P} ])[\p{P} ]+$/u, '')
    .toLowerCase();
  if (!/\p{L}/u.test(text) || text.split(' ').length > 4) return '';
  const skill = text.charAt(0).toUpperCase() + text.slice(1);
  return skill.length <= GENERATED_OUTPUT_LIMITS.length ? skill : '';
}

export function prepareSkills(raw: Skills) {
  const seen = new Set<string>();
  function take(labels: readonly string[], group: string[]) {
    for (const candidate of labels) {
      if (group.length === 5) break;
      const label = normalize(candidate);
      if (!label || seen.has(label)) continue;
      seen.add(label);
      group.push(label);
    }
  }

  // Reserve both groups' original choices before filling either group's gaps.
  const expertRecommended: string[] = [];
  const other: string[] = [];
  take(raw.expertRecommended, expertRecommended);
  take(raw.other, other);
  const replacements = 10 - seen.size;
  take(defaultSkills.expertRecommended, expertRecommended);
  take(defaultSkills.other, other);
  take(reserveSkills, expertRecommended);
  take(reserveSkills, other);
  return { suggestions: { expertRecommended, other }, replacements };
}
