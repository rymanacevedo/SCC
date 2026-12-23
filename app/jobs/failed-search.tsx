import { type Handle, on } from 'remix/component';
import { SECTION_LABELS } from '../../shared/resumeDiff.ts';
import type { JobSearchRequest } from '../../shared/schemas/jobs.ts';
import { Alert } from '../ui/alert.tsx';
import { Button } from '../ui/button.tsx';
import {
  canRetryJobSearch,
  JOB_SEARCH_FAILURE_MESSAGES,
  type JobSearchFailure,
} from './failure.ts';
import { AREA_LABELS, WORK_MODE_LABELS } from './labels.ts';
import { MATCH_SECTIONS } from './request.ts';

function describeSearch(request: JobSearchRequest) {
  const { area, workMode, targetRole, resume } = request;
  const sections = MATCH_SECTIONS.filter((section) => resume[section]).map(
    (section) => SECTION_LABELS[section],
  );
  return [
    `Retry search looks for ${targetRole ? `“${targetRole}”` : 'all jobs'}.`,
    `Colorado area: ${AREA_LABELS[area]}.`,
    `Work arrangement: ${WORK_MODE_LABELS[workMode]}.`,
    `Matching with: ${sections.join(', ')}.`,
  ].join(' ');
}

interface FailedSearchProps {
  failure: JobSearchFailure;
  /** What Retry search sends now, or undefined while it cannot be sent. */
  retry?: JobSearchRequest;
  /** Whether `retry` is both the search that failed and what the form shows. */
  unchanged: boolean;
  guidance?: string;
  onRetry: () => void;
}

export function FailedSearch(handle: Handle<FailedSearchProps>) {
  return () => {
    const { failure, retry, unchanged, guidance, onRetry } = handle.props;
    const noticeId = `${handle.id}-notice`;
    const notice = retry
      ? unchanged
        ? undefined
        : describeSearch(retry)
      : ["Retry search can't be sent yet.", guidance].filter(Boolean).join(' ');
    return (
      <Alert tone="error">
        <p>{JOB_SEARCH_FAILURE_MESSAGES[failure]}</p>
        {canRetryJobSearch(failure) ? (
          <>
            {notice ? (
              <p id={noticeId} className="mt-2">
                {notice}
              </p>
            ) : null}
            <Button
              variant="outline"
              className="mt-3 bg-white"
              disabled={!retry}
              aria-describedby={notice ? noticeId : undefined}
              mix={on('click', () => onRetry())}
            >
              Retry search
            </Button>
          </>
        ) : null}
      </Alert>
    );
  };
}
