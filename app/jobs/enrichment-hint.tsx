import type { Handle } from 'remix/component';
import { SECTION_LABELS } from '../../shared/resumeDiff.ts';
import { guardStep, hrefWithReturn, stepPath, steps } from '../steps.ts';
import { TextLink } from '../ui/link.tsx';
import type { User } from '../user.ts';
import { JOBS_PAGE } from './paths.ts';
import { matchableSections } from './request.ts';

const ENRICHING_SECTIONS = ['experience', 'skills'] as const;

function revisitLink(section: (typeof ENRICHING_SECTIONS)[number], user: User) {
  const unmet = guardStep(section, user);
  const first = steps.find(({ path }) => path === unmet)?.section;
  return {
    href: hrefWithReturn(unmet ?? stepPath(section), JOBS_PAGE),
    label: first
      ? `Add ${SECTION_LABELS[first]}, then ${SECTION_LABELS[section]}`
      : `Add ${SECTION_LABELS[section]}`,
  };
}

export function EnrichmentHint(handle: Handle<{ user: User }>) {
  return () => {
    const { user } = handle.props;
    const available = matchableSections(user);
    const missing = ENRICHING_SECTIONS.filter(
      (section) => !available.includes(section),
    );
    if (!missing.length) return null;
    const names = missing.map((section) => SECTION_LABELS[section]);
    const links = missing
      .map((section) => revisitLink(section, user))
      .filter(
        ({ href }, index, all) =>
          all.findIndex((other) => other.href === href) === index,
      );
    return (
      <aside
        aria-label="Improve your matches"
        className="mb-6 flex flex-wrap items-center gap-x-4 gap-y-2 rounded-md bg-blue-50 px-4 py-3 text-sm text-blue-800"
      >
        <p>
          You can search now. Adding {names.join(' and ')} helps us match your
          transferable skills to more kinds of jobs.
        </p>
        {links.map(({ href, label }) => (
          <TextLink key={href} href={href} className="font-medium">
            {label}
          </TextLink>
        ))}
      </aside>
    );
  };
}
