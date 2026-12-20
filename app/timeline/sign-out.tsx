import { type Handle, on } from 'remix/component';
import { Button } from '../ui/button.tsx';
import { ownerSession } from './owner-session.ts';
import { syncRunner } from './sync-runner.ts';

export interface SignOutProps {
  navigate?: (path: string) => Promise<void>;
}

export function SignOut(handle: Handle<SignOutProps>) {
  let asking = false;
  let pending = false;

  const render = () => (handle.signal.aborted ? undefined : handle.update());
  handle.queueTask(() => {
    handle.signal.addEventListener(
      'abort',
      syncRunner.subscribe(() => {
        if (asking && !handle.signal.aborted)
          void handle.update().catch(() => {});
      }),
    );
  });

  async function signOut() {
    if (pending) return;
    pending = true;
    asking = false;
    await render();
    await ownerSession.signOut(handle.props.navigate);
    pending = false;
    await render();
  }

  function ask(open: boolean) {
    asking = open;
    void render();
  }

  return () => {
    const unsaved = asking && ownerSession.unsaved();
    const retryable = unsaved && syncRunner.status() !== 'saved';
    return (
      <>
        <Button
          variant="outline"
          disabled={pending}
          mix={on('click', () =>
            ownerSession.unsaved() ? ask(true) : void signOut(),
          )}
        >
          Sign out
        </Button>
        {asking ? (
          <div
            role="group"
            aria-label="Sign out"
            data-sign-out-prompt
            className="basis-full space-y-3 rounded-xl border border-amber-300 bg-amber-50 p-4"
          >
            <p className="text-sm text-slate-800">
              {unsaved
                ? 'Some of your work is not saved yet, such as changes still saving or an unfinished entry. Signing out now discards it.'
                : 'Your changes are saved.'}
            </p>
            <div className="flex flex-wrap gap-3">
              {retryable ? (
                <Button variant="dark" mix={on('click', syncRunner.retry)}>
                  Retry save
                </Button>
              ) : null}
              <Button variant="outline" mix={on('click', () => void signOut())}>
                {unsaved ? 'Sign out and discard unsaved changes' : 'Sign out'}
              </Button>
              <Button variant="outline" mix={on('click', () => ask(false))}>
                Cancel
              </Button>
            </div>
          </div>
        ) : null}
      </>
    );
  };
}
