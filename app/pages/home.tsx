import type { Handle } from 'remix/component';
import { flags, watchFlags } from '../flags.ts';
import { stepPath } from '../steps.ts';
import {
  ContinueResume,
  type ContinueResumeProps,
} from '../timeline/continue-resume.tsx';
import { ownerSession } from '../timeline/owner-session.ts';
import { ButtonLink } from '../ui/button.tsx';
import { JobSearchLink } from './job-search-link.tsx';

const doorClass =
  'flex flex-col justify-between rounded-2xl border p-8 shadow-sm';

export function HomePage(handle: Handle<ContinueResumeProps>) {
  let notice: string | undefined;
  handle.queueTask(() => {
    watchFlags(handle);
    handle.signal.addEventListener(
      'abort',
      ownerSession.subscribe(() => {
        if (!handle.signal.aborted) void handle.update().catch(() => {});
      }),
    );
  });
  return () => {
    notice = ownerSession.takeNotice() ?? notice;
    const { personalHistory } = flags.current();
    return (
      <section className="mx-auto max-w-4xl py-16">
        {notice ? (
          <p
            role="status"
            data-session-notice
            className="mx-auto mb-8 max-w-xl rounded-md border border-amber-300 bg-amber-50 px-4 py-3 text-center text-sm text-slate-900"
          >
            {notice}
          </p>
        ) : null}
        <h1 className="mb-10 text-center text-4xl font-bold tracking-tight text-gray-900 sm:text-5xl">
          Create Your Professional Resume
        </h1>
        <div
          className={
            personalHistory
              ? 'grid grid-cols-1 gap-6 md:grid-cols-2'
              : 'mx-auto max-w-md'
          }
        >
          <div className={`${doorClass} border-blue-200 bg-blue-50/40`}>
            <div className="space-y-2">
              <h2 className="text-2xl font-bold text-slate-900">
                Start a new resume
              </h2>
              <p className="text-sm text-slate-600">No email needed.</p>
            </div>
            <div className="mt-8">
              <ButtonLink href={stepPath('info')} size="lg" className="w-full">
                Create My Resume
              </ButtonLink>
            </div>
          </div>
          {personalHistory ? (
            <div className={`${doorClass} border-slate-200 bg-white`}>
              <div className="space-y-2">
                <h2 className="text-2xl font-bold text-slate-900">
                  Continue my resume
                </h2>
                <p className="text-sm text-slate-600">
                  We&apos;ll email you a code.
                </p>
              </div>
              <ContinueResume
                navigate={handle.props.navigate}
                clock={handle.props.clock}
              />
            </div>
          ) : null}
        </div>
        <div className="mt-6 flex justify-center">
          <JobSearchLink />
        </div>
      </section>
    );
  };
}
