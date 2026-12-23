import { type Handle, navigate as navigateTo, on, ref } from 'remix/component';
import { SECTION_LABELS, submittedSections } from '../../shared/resumeDiff.ts';
import { signInEmailSchema } from '../../shared/schemas/timeline.ts';
import { resumeLimitErrors } from '../builder/entry-cap.ts';
import { Alert } from '../ui/alert.tsx';
import { Button } from '../ui/button.tsx';
import { TextLink } from '../ui/link.tsx';
import type { User } from '../user.ts';
import { reloadPage } from './adopt.ts';
import { cleanTabRefresh, UPDATED_NOTICE } from './clean-tab-refresh.ts';
import { readLocalWork } from './local-work.ts';
import { TIMELINE_PAGE } from './paths.ts';
import { SaveConflict } from './save-conflict.tsx';
import {
  createSignIn,
  EMAIL_INVALID,
  type SignInClock,
  TIMELINE_FULL,
} from './sign-in.tsx';
import { SignOut } from './sign-out.tsx';
import { type SyncStatus, syncRunner } from './sync-runner.ts';

const STATUS_LABELS: Record<SyncStatus, string> = {
  'not-saved': 'Not saved',
  saving: 'Saving…',
  saved: 'Saved',
  unsaved: 'Unsaved changes',
  full: 'Unsaved changes',
  conflict: 'Unsaved changes',
  'over-limit': 'Unsaved changes',
};

export function limitErrors(errors: string[]) {
  return (
    <div data-save-limit className="mt-3 space-y-1">
      {errors.map((error) => (
        <Alert key={error} tone="error">
          {error}
        </Alert>
      ))}
      <p className="text-xs text-slate-700">
        Your changes are still on this device and save once this is fixed.
      </p>
    </div>
  );
}

export interface SaveDockProps {
  user: User;
  onSaved?: () => void;
  navigate?: (path: string) => Promise<void>;
  clock?: SignInClock;
  reload?: () => Promise<void>;
}

export const SAVE_DOCK_HEIGHT_VAR = '--save-dock-height';
export const SAVE_DOCK_CLEARANCE_CLASS = 'pb-16';

let activeDock: HTMLElement | undefined;

function trackSaveDockHeight(signal: AbortSignal) {
  let element: HTMLElement | undefined;
  let observer: ResizeObserver | undefined;

  const clear = () => {
    observer?.disconnect();
    observer = undefined;
    if (element && activeDock === element) {
      activeDock = undefined;
      document.documentElement.style.removeProperty(SAVE_DOCK_HEIGHT_VAR);
    }
    element = undefined;
  };

  const sync = () => {
    if (!element || signal.aborted) return;
    const height = Math.ceil(element.getBoundingClientRect().height);
    if (height > 0) {
      activeDock = element;
      document.documentElement.style.setProperty(
        SAVE_DOCK_HEIGHT_VAR,
        `${height}px`,
      );
    } else if (activeDock === element) {
      activeDock = undefined;
      document.documentElement.style.removeProperty(SAVE_DOCK_HEIGHT_VAR);
    }
  };

  signal.addEventListener('abort', clear);

  return (node: HTMLDivElement) => {
    if (element === node) {
      sync();
      return;
    }
    clear();
    element = node;
    sync();
    if (typeof ResizeObserver === 'function') {
      observer = new ResizeObserver(sync);
      observer.observe(node);
    }
  };
}

export function SaveDock(handle: Handle<SaveDockProps>) {
  let drawerOpen = false;
  let pending = false;
  let emailError = '';
  const observeDockHeight = trackSaveDockHeight(handle.signal);

  const render = () => (handle.signal.aborted ? undefined : handle.update());
  handle.queueTask(() => {
    let previous = syncRunner.status();
    handle.signal.addEventListener(
      'abort',
      syncRunner.subscribe(() => {
        if (handle.signal.aborted) return;
        const status = syncRunner.status();
        if (previous === 'saving' && status === 'saved')
          handle.props.onSaved?.();
        previous = status;
        void handle.update().catch(() => {});
      }),
    );
    handle.signal.addEventListener(
      'abort',
      cleanTabRefresh.subscribe((event) => {
        if (handle.signal.aborted) return;
        if (event === 'updated') void (handle.props.reload ?? reloadPage)();
        void handle.update().catch(() => {});
      }),
    );
  });

  const signIn = createSignIn(
    handle,
    async (result) => {
      if (result.kind === 'switched')
        await (handle.props.navigate ?? navigateTo)(TIMELINE_PAGE);
      else if (result.kind === 'new') syncRunner.trigger();
      else handle.props.onSaved?.();
    },
    () => handle.props.clock,
  );

  async function submitEmail(event: Event) {
    event.preventDefault();
    if (pending) return;
    const form = event.currentTarget as HTMLFormElement;
    const resume = handle.props.user;
    signIn.clearRequestError();
    const parsed = signInEmailSchema.safeParse(new FormData(form).get('email'));
    if (!parsed.success) {
      emailError = EMAIL_INVALID;
      await render();
      return;
    }
    pending = true;
    emailError = '';
    await render();
    const sent = await signIn.request(parsed.data, {
      ...readLocalWork(),
      resume,
    });
    pending = false;
    if (sent) drawerOpen = false;
    await render();
  }

  return () => {
    const { user } = handle.props;
    const formError = emailError || signIn.requestError();
    const status = syncRunner.status(user);
    const sections = submittedSections(user);
    const errors = resumeLimitErrors(user);
    return (
      <div
        role="region"
        aria-label="Save status"
        data-save-dock
        mix={ref(observeDockHeight)}
        className="sticky bottom-4 z-30 mx-auto mt-8 max-w-4xl rounded-xl border border-slate-300 bg-white/95 px-4 py-3 shadow-lg backdrop-blur"
      >
        <div className="flex flex-wrap items-center justify-between gap-3">
          <p className="flex items-center gap-2 text-sm font-medium text-slate-800">
            <span
              aria-hidden="true"
              className={`inline-block h-2 w-2 rounded-full ${
                status === 'saved' ? 'bg-emerald-500' : 'bg-amber-500'
              }`}
            />
            <span data-save-status>{STATUS_LABELS[status]}</span>
          </p>
          {status === 'not-saved' || status === 'conflict' ? null : (
            <TextLink href={TIMELINE_PAGE}>Resume timeline</TextLink>
          )}
          {status === 'unsaved' || status === 'full' ? (
            <Button variant="outline" mix={on('click', syncRunner.retry)}>
              Retry
            </Button>
          ) : null}
          {status === 'not-saved' ? null : (
            <SignOut navigate={handle.props.navigate} />
          )}
          {status === 'not-saved' && !drawerOpen ? (
            <Button
              variant="dark"
              mix={on('click', () => {
                drawerOpen = true;
                emailError = '';
                signIn.clearRequestError();
                void render();
              })}
            >
              Save my progress
            </Button>
          ) : null}
        </div>
        {status === 'over-limit' ? limitErrors(errors) : null}
        {status === 'full' ? (
          <p data-save-full className="mt-3 text-sm text-slate-800">
            {TIMELINE_FULL}
          </p>
        ) : null}
        {cleanTabRefresh.notice() ? (
          <p
            role="status"
            data-refresh-notice
            className="mt-2 text-sm text-slate-700"
          >
            {UPDATED_NOTICE}
          </p>
        ) : null}
        {status === 'conflict' ? (
          <SaveConflict reload={handle.props.reload} />
        ) : null}
        {drawerOpen && status === 'not-saved' ? (
          <div className="mt-3 border-t border-slate-200 pt-3">
            {errors.length ? (
              limitErrors(errors)
            ) : sections.length ? (
              <form
                noValidate
                data-save-email
                className="space-y-2.5"
                aria-busy={pending}
                mix={on<HTMLFormElement>('submit', submitEmail)}
              >
                <label
                  htmlFor={`${handle.id}-email`}
                  className="block text-xs font-medium text-slate-700"
                >
                  Email
                </label>
                <input
                  id={`${handle.id}-email`}
                  name="email"
                  type="email"
                  autocomplete="email"
                  defaultValue={user.info?.email ?? ''}
                  placeholder="you@example.com"
                  className="block w-full rounded-md border border-slate-300 px-3 py-2 text-sm shadow-sm"
                />
                <p data-save-sections className="text-xs text-slate-700">
                  Includes:{' '}
                  {sections
                    .map((section) => SECTION_LABELS[section])
                    .join(', ')}
                </p>
                {formError ? <Alert tone="error">{formError}</Alert> : null}
                {signIn.check()}
                <p data-save-disclosure className="text-xs text-slate-600">
                  Nothing uploads until you enter your code. After that, changes
                  save to a Resume timeline under this email. It is deleted
                  after 6 months without activity, and you can delete it
                  anytime. <TextLink href="/privacy">Privacy</TextLink>
                </p>
                <Button type="submit" disabled={pending}>
                  {pending ? 'Sending…' : 'Send code'}
                </Button>
                <Button
                  variant="outline"
                  className="ml-2"
                  mix={on('click', () => {
                    drawerOpen = false;
                    void render();
                  })}
                >
                  Not now
                </Button>
              </form>
            ) : (
              <p className="text-sm text-slate-700">
                Finish a Section to save your progress.
              </p>
            )}
          </div>
        ) : null}
        {signIn.popup()}
      </div>
    );
  };
}
