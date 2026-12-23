import { type Handle, on } from 'remix/component';
import {
  FAIR_CHANCE_BOARDS,
  type FairChanceBoard,
} from '../../shared/job-funnel.ts';
import { TextLink } from '../ui/link.tsx';
import { countJobFunnel } from './funnel.ts';
import { FAIR_CHANCE_BOARD_LABELS } from './labels.ts';

const BOARD_URLS: Record<FairChanceBoard, string> = {
  'honest-jobs': 'https://www.honestjobs.com',
  'connecting-colorado': 'https://www.connectingcolorado.gov',
};

export function FairChanceBoards(_handle: Handle) {
  return () => (
    <div className="space-y-1 px-1 text-sm text-slate-600">
      <p>
        Colorado search results here come from general job boards and are not
        pre-verified as fair-chance.
      </p>
      <p className="flex flex-wrap gap-x-3">
        More places to look:
        {FAIR_CHANCE_BOARDS.map((board) => (
          <TextLink
            key={board}
            href={BOARD_URLS[board]}
            target="_blank"
            rel="noopener noreferrer"
            mix={on('click', () =>
              countJobFunnel({ event: 'fair_chance_click', board }),
            )}
          >
            {FAIR_CHANCE_BOARD_LABELS[board]} ↗
          </TextLink>
        ))}
      </p>
    </div>
  );
}
