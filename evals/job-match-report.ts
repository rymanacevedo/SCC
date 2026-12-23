import type { JobMatchFixture } from './fixtures/job-match.ts';
import { jobMatchGrading, type Sample } from './job-match.ts';
import type { GradeInput } from './judged-eval.ts';
import { json, renderJudgedReport } from './judged-report.ts';
import type { RunIdentity } from './judged-run.ts';

export const renderReport = (
  run: GradeInput<JobMatchFixture, Sample> & { identity: RunIdentity },
) =>
  renderJudgedReport(
    {
      title: 'Match analysis',
      guide: 'job-match.md',
      grading: jobMatchGrading,
      evidence: ({ input: { openings, ...request } }) => [
        'Search:',
        json(request),
        'Openings:',
        json(
          openings.map(
            ({ title, employer, location, provider, description }, index) => ({
              candidateId: String(index),
              title,
              employer,
              location,
              provider,
              description,
            }),
          ),
        ),
      ],
      output: ({ analysis }) => analysis,
    },
    run,
  );
