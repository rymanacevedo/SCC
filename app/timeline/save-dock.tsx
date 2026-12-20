import { type Handle, navigate as navigateTo, on } from 'remix/component';
import { SECTION_LABELS, submittedSections } from '../../shared/resumeDiff.ts';
import { signInEmailSchema } from '../../shared/schemas/timeline.ts';
import { saveVersion } from '../api.ts';
import { Alert } from '../ui/alert.tsx';
import { Button } from '../ui/button.tsx';
import { TextLink } from '../ui/link.tsx';
import type { User } from '../user.ts';
import { TIMELINE_PAGE } from './paths.ts';
import { createSignIn, EMAIL_INVALID } from './sign-in.tsx';
import { type SaveStatus, syncStorage } from './sync-state.ts';

const STATUS_LABELS: Record<SaveStatus, string> = {
  'not-saved': 'Not saved',
  saved: 'Saved',
  unsaved: 'Unsaved changes',
};
const SAVE_FAILED =
  "We couldn't save your progress yet. Your work is still on this device.";

export interface SaveDockProps {
  user: User;
  navigate?: (path: string) => Promise<void>;
}

export function SaveDock(handle: Handle<SaveDockProps>) {
  let drawerOpen = false;
  let pending = false;
  let emailError = '';
  let notice = '';

  const render = () => (handle.signal.aborted ? undefined : handle.update());

  const signIn = createSignIn(handle, async (result) => {
    if (result.kind === 'switched') {
      await (handle.props.navigate ?? navigateTo)(TIMELINE_PAGE);
      return;
    }
    if (result.kind !== 'new') return;
    const saved = await saveVersion(
      { saveId: crypto.randomUUID(), resume: result.resume },
      handle.signal,
    );
    if (handle.signal.aborted) return;
    if (saved.ok) syncStorage.markSaved(saved.value.latest.id, result.resume);
    else notice = SAVE_FAILED;
  });

  async function submitEmail(event: Event) {
    event.preventDefault();
    if (pending) return;
    const form = event.currentTarget as HTMLFormElement;
    const resume = handle.props.user;
    const parsed = signInEmailSchema.safeParse(new FormData(form).get('email'));
    if (!parsed.success) {
      emailError = EMAIL_INVALID;
      await render();
      return;
    }
    pending = true;
    emailError = '';
    notice = '';
    await render();
    emailError = (await signIn.request(parsed.data, { resume })) ?? '';
    pending = false;
    if (!emailError) drawerOpen = false;
    await render();
  }

  return () => {
    const { user } = handle.props;
    const status = syncStorage.status(user);
    const sections = submittedSections(user);
    return (
      <div
        role="region"
        aria-label="Save status"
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
          {status === 'not-saved' ? null : (
            <TextLink href={TIMELINE_PAGE}>Resume timeline</TextLink>
          )}
          {status === 'not-saved' && !drawerOpen ? (
            <Button
              variant="dark"
              mix={on('click', () => {
                drawerOpen = true;
                emailError = '';
                void render();
              })}
            >
              Save my progress
            </Button>
          ) : null}
        </div>
        {notice ? (
          <div className="mt-3">
            <Alert tone="error">{notice}</Alert>
          </div>
        ) : null}
        {drawerOpen && status === 'not-saved' ? (
          <div className="mt-3 border-t border-slate-200 pt-3">
            {sections.length ? (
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
                {emailError ? <Alert tone="error">{emailError}</Alert> : null}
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
