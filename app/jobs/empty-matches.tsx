import { type Handle, on } from 'remix/component';
import type { JobSearchRequest } from '../../shared/schemas/jobs.ts';
import { Button } from '../ui/button.tsx';
import { AREA_LABELS, WORK_MODE_LABELS } from './labels.ts';

interface EmptyMatchesProps {
  request: JobSearchRequest;
  disabled: boolean;
  onWiden: () => void;
  onBrainstorm: () => void;
}

export function EmptyMatches(handle: Handle<EmptyMatchesProps>) {
  return () => {
    const { request, disabled, onWiden, onBrainstorm } = handle.props;
    const { area, workMode, targetRole } = request;
    const canWiden = workMode !== 'any' || targetRole !== undefined;
    const filters = [
      ['Colorado area', AREA_LABELS[area]],
      ['Work arrangement', WORK_MODE_LABELS[workMode]],
      ['Role focus', targetRole ?? 'None'],
    ];
    return (
      <div className="space-y-4 p-4 text-sm text-slate-700">
        <p>No openings fit this search right now.</p>
        <dl aria-label="Filters searched" className="space-y-1">
          {filters.map(([label, value]) => (
            <div key={label} className="flex flex-wrap gap-x-2">
              <dt className="text-slate-600">{label}</dt>
              <dd className="min-w-0 font-medium break-words text-slate-900">
                {value}
              </dd>
            </div>
          ))}
        </dl>
        {canWiden ? (
          <>
            <p>
              Search again with any work arrangement and no role focus. Your
              Colorado area stays the same.
            </p>
            <Button
              variant="outline"
              disabled={disabled}
              mix={on('click', () => onWiden())}
            >
              Widen search
            </Button>
          </>
        ) : (
          <p>Try another Colorado area, or match using more of your Resume.</p>
        )}
        <p>
          Not sure what else to look for?{' '}
          <button
            type="button"
            className="cursor-pointer font-medium text-blue-700 underline"
            mix={on('click', () => onBrainstorm())}
          >
            Open Brainstorm role ideas
          </button>
        </p>
      </div>
    );
  };
}
