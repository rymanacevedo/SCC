import { type Handle, on, ref } from 'remix/component';
import { SECTION_LABELS, submittedSections } from '../../shared/resumeDiff.ts';
import {
  normalizeVerificationCode,
  signInEmailSchema,
  VERIFICATION_CODE_LENGTH,
} from '../../shared/schemas/timeline.ts';
import { cancelCode, requestCode, verifyCode } from '../api.ts';
import { Alert } from '../ui/alert.tsx';
import { Button } from '../ui/button.tsx';
import { TextLink } from '../ui/link.tsx';
import type { User } from '../user.ts';
import { type SyncStatus, syncRunner } from './sync-runner.ts';
import { syncStorage } from './sync-state.ts';

const STATUS_LABELS: Record<SyncStatus, string> = {
  'not-saved': 'Not saved',
  saving: 'Saving…',
  saved: 'Saved',
  unsaved: 'Unsaved changes',
  full: 'Unsaved changes',
};
const TIMELINE_FULL =
  'Your Resume timeline is full. Delete older versions from your Resume timeline to keep saving. Your changes are still on this device.';
const EMAIL_INVALID = 'Check that your email address is entered correctly.';
const SEND_FAILED = "We couldn't send the code right now. Please try again.";
const CODE_INCOMPLETE = 'Enter the 6-digit code.';
const CODE_WRONG = "That code didn't work. Check the code and try again.";
const CODE_INVALID = 'This code is no longer valid. Send a new code.';
const VERIFY_FAILED = "We couldn't check the code right now. Please try again.";
const HISTORY_EXISTS =
  'This email already has saved progress. Nothing here was uploaded.';

interface Challenge {
  id: string;
  email: string;
  resume: User;
}

export function SaveDock(handle: Handle<{ user: User }>) {
  let dialog: HTMLDialogElement;
  let codeInput: HTMLInputElement;
  let drawerOpen = false;
  let pending = false;
  let emailError = '';
  let codeError = '';
  let codeSpent = false;
  let notice = '';
  let challenge: Challenge | undefined;

  const render = () => (handle.signal.aborted ? undefined : handle.update());
  handle.queueTask(() => {
    handle.signal.addEventListener(
      'abort',
      syncRunner.subscribe(() => {
        if (!handle.signal.aborted) void handle.update().catch(() => {});
      }),
    );
  });

  async function send(email: string, resume: User) {
    const result = await requestCode({ email }, handle.signal);
    if (handle.signal.aborted) return undefined;
    if (!result.ok)
      return result.error === 'validation' ? EMAIL_INVALID : SEND_FAILED;
    challenge = { id: result.value.challengeId, email, resume };
    codeError = '';
    codeSpent = false;
    codeInput.value = '';
    return undefined;
  }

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
    await render();
    emailError = (await send(parsed.data, resume)) ?? '';
    pending = false;
    if (challenge) {
      drawerOpen = false;
      dialog.showModal();
    }
    await render();
  }

  async function resend() {
    if (pending || !challenge) return;
    pending = true;
    await render();
    const failure = await send(challenge.email, challenge.resume);
    if (failure) codeError = failure;
    pending = false;
    await render();
  }

  async function closePopup() {
    challenge = undefined;
    codeError = '';
    codeSpent = false;
    dialog.close();
    await render();
  }

  async function cancel(event?: Event) {
    event?.preventDefault();
    const abandoned = challenge;
    if (!abandoned) return;
    await closePopup();
    await cancelCode({ email: abandoned.email, challengeId: abandoned.id });
  }

  async function submitCode(event: Event) {
    event.preventDefault();
    const current = challenge;
    if (pending || codeSpent || !current) return;
    const code = normalizeVerificationCode(codeInput.value);
    if (!new RegExp(`^\\d{${VERIFICATION_CODE_LENGTH}}$`).test(code)) {
      codeError = CODE_INCOMPLETE;
      await render();
      return;
    }
    pending = true;
    codeError = '';
    await render();
    const verified = await verifyCode(
      { email: current.email, challengeId: current.id, code },
      handle.signal,
    );
    if (handle.signal.aborted) return;
    if (!verified.ok) {
      pending = false;
      codeSpent = verified.status === 410;
      codeError = codeSpent
        ? CODE_INVALID
        : verified.status === 400
          ? CODE_WRONG
          : VERIFY_FAILED;
      await render();
      return;
    }
    syncStorage.signIn();
    if (verified.value.latest) {
      notice = HISTORY_EXISTS;
      syncRunner.refresh();
    } else syncRunner.trigger();
    pending = false;
    await closePopup();
  }

  return () => {
    const { user } = handle.props;
    const status = syncRunner.status(user);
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
          {status === 'unsaved' || status === 'full' ? (
            <Button variant="outline" mix={on('click', syncRunner.retry)}>
              Retry
            </Button>
          ) : null}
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
        {status === 'full' ? (
          <p data-save-full className="mt-3 text-sm text-slate-800">
            {TIMELINE_FULL}
          </p>
        ) : null}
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
        <dialog
          aria-labelledby={`${handle.id}-code-title`}
          className="m-auto w-[min(28rem,calc(100vw-2rem))] space-y-4 rounded-2xl border border-slate-200 bg-white p-6 text-slate-900 shadow-2xl backdrop:bg-slate-900/50"
          mix={[
            ref((node) => {
              dialog = node;
            }),
            on<HTMLDialogElement>('cancel', cancel),
          ]}
        >
          <h2 id={`${handle.id}-code-title`} className="text-xl font-semibold">
            Enter your code
          </h2>
          <p className="text-sm text-slate-600">
            We sent a 6-digit code to {challenge?.email}. It expires in 15
            minutes.
          </p>
          <form
            noValidate
            className="space-y-4"
            aria-busy={pending}
            mix={on<HTMLFormElement>('submit', submitCode)}
          >
            <label
              htmlFor={`${handle.id}-code`}
              className="block text-sm font-medium text-slate-700"
            >
              Verification code
            </label>
            <input
              id={`${handle.id}-code`}
              name="code"
              type="text"
              inputmode="numeric"
              autocomplete="one-time-code"
              maxLength={16}
              className="block w-full rounded-md border border-slate-300 px-3 py-2 text-center text-2xl tracking-widest shadow-sm"
              mix={ref((node) => {
                codeInput = node;
              })}
            />
            {codeError ? <Alert tone="error">{codeError}</Alert> : null}
            <div className="flex flex-wrap justify-end gap-3">
              <Button variant="outline" mix={on('click', () => cancel())}>
                Cancel
              </Button>
              <Button
                variant="outline"
                disabled={pending}
                mix={on('click', resend)}
              >
                Send a new code
              </Button>
              <Button
                type="submit"
                variant="dark"
                disabled={pending || codeSpent}
              >
                {pending ? 'Checking…' : 'Verify'}
              </Button>
            </div>
          </form>
        </dialog>
      </div>
    );
  };
}
