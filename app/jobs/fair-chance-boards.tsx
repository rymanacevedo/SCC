import type { Handle } from 'remix/component';
import { TextLink } from '../ui/link.tsx';

const FAIR_CHANCE_BOARDS = [
  { label: 'Honest Jobs', url: 'https://www.honestjobs.com' },
  { label: 'Connecting Colorado', url: 'https://www.connectingcolorado.gov' },
] as const;

export function FairChanceBoards(_handle: Handle) {
  return () => (
    <div className="space-y-1 px-1 text-sm text-slate-600">
      <p>
        Colorado search results here come from general job boards and are not
        pre-verified as fair-chance.
      </p>
      <p className="flex flex-wrap gap-x-3">
        More places to look:
        {FAIR_CHANCE_BOARDS.map(({ label, url }) => (
          <TextLink
            key={url}
            href={url}
            target="_blank"
            rel="noopener noreferrer"
          >
            {label} ↗
          </TextLink>
        ))}
      </p>
    </div>
  );
}
