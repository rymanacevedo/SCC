import { type Handle, on } from 'remix/component';
import { Button } from '../ui/button.tsx';
import {
  ownerSession,
  UNSAVED_ELSEWHERE,
  type UnsavedElsewhere,
} from './owner-session.ts';
import { syncRunner } from './sync-runner.ts';

export interface SignOutProps {
  navigate?: (path: string) => Promise<void>;
}

export function SignOut(handle: Handle<SignOutProps>) {
  let asking = false;
  let pending = false;
  let elsewhere: UnsavedElsewhere = 'none';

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

  async function start() {
    if (pending) return;
    pending = true;
    await render();
    const found = await ownerSession.unsavedInBrowser();
    pending = false;
    if (handle.signal.aborted) return;
    elsewhere = found.elsewhere;
    if (found.here || elsewhere !== 'none') ask(true);
    else await signOut();
  }

  function ask(open: boolean) {
    asking = open;
    void render();
  }

  return () => {
    const here = asking && ownerSession.unsaved();
    const unsaved = here || (asking && elsewhere !== 'none');
    const retryable = here && syncRunner.status() !== 'saved';
    return (
      <>
        <Button
          variant="outline"
          disabled={pending}
          mix={on('click', () => void start())}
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
              {here
                ? 'Some of your work is not saved yet, such as changes still saving, an unfinished entry or a field you have not submitted. '
                : ''}
              {elsewhere === 'none' ? '' : `${UNSAVED_ELSEWHERE[elsewhere]} `}
              {unsaved
                ? 'Signing out now discards it in every tab of this browser.'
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
