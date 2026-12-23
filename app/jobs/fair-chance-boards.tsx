import type { Handle } from 'remix/component';
import { TextLink } from '../ui/link.tsx';

const FAIR_CHANCE_BOARDS = [
  { label: 'Honest Jobs', url: 'https://www.honestjobs.com' },
  { label: 'Connecting Colorado', url: 'https://www.connectingcolorado.gov' },
] as const;

export function FairChanceBoards(_handle: Handle) {
  return () => (
    <p className="flex flex-wrap gap-x-3 px-1 text-sm text-slate-600">
      More places to look for fair-chance jobs:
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
  );
}
