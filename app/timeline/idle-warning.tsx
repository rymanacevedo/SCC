import { type Handle, on } from 'remix/component';
import { Button } from '../ui/button.tsx';
import { type OwnerSession, ownerSession } from './owner-session.ts';

export interface IdleWarningProps {
  session?: Pick<
    OwnerSession,
    'warning' | 'unsaved' | 'staySignedIn' | 'subscribe'
  >;
}

// Shown for the last two of the 80 idle minutes, on every page.
export function IdleWarning(handle: Handle<IdleWarningProps>) {
  const session = () => handle.props.session ?? ownerSession;
  handle.queueTask(() => {
    handle.signal.addEventListener(
      'abort',
      session().subscribe(() => {
        if (!handle.signal.aborted) void handle.update().catch(() => {});
      }),
    );
  });

  return () =>
    session().warning() ? (
      <div
        role="alert"
        data-idle-warning
        className="fixed inset-x-4 top-4 z-40 mx-auto flex max-w-2xl flex-wrap items-center justify-between gap-3 rounded-xl border border-amber-300 bg-amber-50 px-4 py-3 shadow-lg"
      >
        <p className="text-sm text-slate-900">
          You have not done anything for a while, so you will be signed out in 2
          minutes and your resume cleared from this browser.
          {session().unsaved()
            ? ' Changes that are not saved yet will be lost.'
            : ''}
        </p>
        <Button variant="dark" mix={on('click', session().staySignedIn)}>
          Stay signed in
        </Button>
      </div>
    ) : null;
}
