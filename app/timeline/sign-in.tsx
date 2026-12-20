import { type Handle, on, ref } from 'remix/component';
import type { Result } from '../../shared/result.ts';
import { submittedSections } from '../../shared/resumeDiff.ts';
import {
  AUTH_REFUSALS,
  normalizeVerificationCode,
  RESEND_COOLDOWN_SECONDS,
  type ResumeVersion,
  VERIFICATION_CODE_LENGTH,
} from '../../shared/schemas/timeline.ts';
import {
  cancelCode,
  readTimeline,
  readVersion,
  requestCode,
  saveVersion,
  signOut,
  verifyCode,
} from '../api.ts';
import { Alert } from '../ui/alert.tsx';
import { Button } from '../ui/button.tsx';
import { type User, userStorage } from '../user.ts';
import { SavedAt } from './saved-at.tsx';
import { syncRunner } from './sync-runner.ts';
import { syncStorage } from './sync-state.ts';

export const EMAIL_INVALID =
  'Check that your email address is entered correctly.';
const SEND_FAILED = "We couldn't send the code right now. Please try again.";
const CHECK_FAILED = "Verification check couldn't load. Please try again.";
// Says nothing of why: a bounce, a complaint and a Resume timeline all read
// the same.
const SUPPRESSED =
  "We can't send verification codes to this email address. Try a different email address.";
const ADDRESS_LIMITED = 'Too many codes sent to this email. Try again later.';
const BUSY = 'Verification is temporarily busy. Please try again later.';
const CODE_INCOMPLETE = 'Enter the 6-digit code.';
const CODE_WRONG = "That code didn't work. Check the code and try again.";
const CODE_INVALID = 'This code is no longer valid. Send a new code.';
const VERIFY_FAILED = "We couldn't check the code right now. Please try again.";
const SAVE_FAILED = "We couldn't save your resume right now. Please try again.";
const LOAD_FAILED =
  "We couldn't load your saved resume right now. Please try again.";
const LATEST_CHANGED =
  'Your saved resume just changed on another device. Choose again.';

// The Resume in the tab when a code was asked for. Drafts never upload, but an
// open Draft is still work the owner would lose by switching.
export interface LocalWork {
  resume: User;
  hasDrafts?: boolean;
}

// How a verified sign-in ended. A cancelled one ends without a result and
// leaves the tab as it was.
export type SignInResult =
  // The Sign-in email has no Resume timeline yet; the tab is signed in.
  | { kind: 'new'; resume: User }
  // The local Resume was saved on top of the saved history as the new Latest.
  | { kind: 'saved' }
  // The local Resume was replaced by the saved Latest.
  | { kind: 'switched' };

// The clock behind the resend countdown; a Component test supplies its own.
export interface SignInClock {
  now(): number;
  every(ms: number, run: () => void): () => void;
}
const systemClock: SignInClock = {
  now: () => Date.now(),
  every(ms, run) {
    const timer = setInterval(run, ms);
    return () => clearInterval(timer);
  },
};

// Why a code was not sent: the copy to show and, during the resend cooldown,
// the seconds left of it.
interface SendFailure {
  message: string;
  cooldown?: number;
}

function sendFailure(result: Result<unknown> & { ok: false }): SendFailure {
  if (result.status === 401 || result.code === AUTH_REFUSALS.checkUnavailable)
    return { message: CHECK_FAILED };
  if (result.code === AUTH_REFUSALS.suppressed) return { message: SUPPRESSED };
  if (result.status === 429 && result.code === AUTH_REFUSALS.cooldown) {
    const seconds = Number(result.retryAfter);
    const cooldown =
      Number.isInteger(seconds) && seconds > 0
        ? seconds
        : RESEND_COOLDOWN_SECONDS;
    return {
      message: `Please wait ${cooldown} seconds before sending a new code.`,
      cooldown,
    };
  }
  if (result.status === 429)
    return {
      message:
        result.code === AUTH_REFUSALS.addressLimit ? ADDRESS_LIMITED : BUSY,
    };
  return {
    message: result.error === 'validation' ? EMAIL_INVALID : SEND_FAILED,
  };
}

interface Challenge {
  id: string;
  email: string;
  local: LocalWork;
}

interface Conflict {
  latest: ResumeVersion;
  local: LocalWork;
  saveId: string;
  confirming: boolean;
}

// One sign-in for both doors (Save my progress, Continue my resume): the
// Verification code popup and, when the verified Sign-in email already owns a
// Resume timeline while the tab holds work of its own, the choice between the
// two copies. Neither copy changes before the owner chooses.
export function createSignIn(
  handle: Handle<object>,
  settled: (result: SignInResult) => Promise<void> | void,
  clock: () => SignInClock | undefined = () => undefined,
) {
  let dialog: HTMLDialogElement;
  // Where the inline Turnstile widget renders: in the door that asked for the
  // first code, in the popup for a resend.
  let doorCheck: HTMLElement | undefined;
  let popupCheck: HTMLElement | undefined;
  let sending: AbortController | undefined;
  let resendAt = 0;
  let stopCountdown: (() => void) | undefined;
  let codeInput: HTMLInputElement | undefined;
  let pending = false;
  let error = '';
  let codeSpent = false;
  let challenge: Challenge | undefined;
  let conflict: Conflict | undefined;

  const render = () => (handle.signal.aborted ? undefined : handle.update());

  const time = () => clock() ?? systemClock;
  const resendWait = () =>
    Math.max(0, Math.ceil((resendAt - time().now()) / 1000));

  function endCountdown() {
    stopCountdown?.();
    stopCountdown = undefined;
  }
  handle.signal.addEventListener('abort', endCountdown);

  // Send a new code stays disabled, counting down, for as long as the Worker
  // would refuse another code for this Sign-in email.
  function countDown(seconds: number) {
    endCountdown();
    resendAt = time().now() + seconds * 1000;
    stopCountdown = time().every(1000, () => {
      if (!resendWait()) endCountdown();
      void render();
    });
  }

  async function send(
    email: string,
    local: LocalWork,
  ): Promise<SendFailure | undefined> {
    const attempt = new AbortController();
    sending = attempt;
    const signal = AbortSignal.any([handle.signal, attempt.signal]);
    const result = await requestCode({ email }, signal, () =>
      dialog.open ? popupCheck : doorCheck,
    );
    if (signal.aborted) return undefined;
    if (!result.ok) return sendFailure(result);
    challenge = { id: result.value.challengeId, email, local };
    error = '';
    codeSpent = false;
    if (codeInput) codeInput.value = '';
    countDown(RESEND_COOLDOWN_SECONDS);
    return undefined;
  }

  // Signs the tab in at a Resume version it now matches. The runner then has
  // nothing to send unless the stored User has moved on since.
  function adopt(versionId: string, resume: User) {
    syncStorage.markSaved(versionId, resume);
    syncRunner.trigger();
  }

  async function close() {
    sending?.abort();
    endCountdown();
    resendAt = 0;
    challenge = undefined;
    conflict = undefined;
    error = '';
    codeSpent = false;
    pending = false;
    dialog.close();
    await render();
  }

  async function finish(result: SignInResult) {
    await settled(result);
    if (!handle.signal.aborted) await close();
  }

  async function fail(message: string) {
    pending = false;
    error = message;
    await render();
  }

  async function begin() {
    pending = true;
    error = '';
    await render();
  }

  async function resend() {
    const current = challenge;
    if (pending || !current || resendWait()) return;
    await begin();
    const failure = await send(current.email, current.local);
    if (handle.signal.aborted || !challenge) return;
    // The Worker's cooldown shows as the countdown, not as an error.
    if (failure?.cooldown) countDown(failure.cooldown);
    await fail(failure?.cooldown ? '' : (failure?.message ?? ''));
  }

  async function cancel(event?: Event) {
    event?.preventDefault();
    const abandoned = challenge;
    const declined = conflict;
    if (pending && declined) return;
    await close();
    if (abandoned)
      await cancelCode({ email: abandoned.email, challengeId: abandoned.id });
    // Verifying opened a session; a tab that keeps working on its own copy
    // stays anonymous, so that session is ended instead of left in the cookie.
    if (declined) await signOut();
  }

  async function useSaved() {
    const current = conflict;
    if (pending || !current) return;
    await begin();
    const snapshot = await readVersion(current.latest.id, handle.signal);
    if (handle.signal.aborted) return;
    if (!snapshot.ok || !userStorage.replace(snapshot.value.resume).ok) {
      await fail(LOAD_FAILED);
      return;
    }
    adopt(current.latest.id, snapshot.value.resume);
    await finish({ kind: 'switched' });
  }

  async function saveLocal() {
    const current = conflict;
    if (pending || !current) return;
    await begin();
    const saved = await saveVersion(
      {
        saveId: current.saveId,
        baseVersionId: current.latest.id,
        resume: current.local.resume,
      },
      handle.signal,
    );
    if (handle.signal.aborted) return;
    if (saved.ok) {
      adopt(saved.value.latest.id, current.local.resume);
      await finish({ kind: 'saved' });
      return;
    }
    if (saved.status !== 412) {
      await fail(SAVE_FAILED);
      return;
    }
    const timeline = await readTimeline({}, handle.signal);
    if (handle.signal.aborted) return;
    const latest = timeline.ok ? timeline.value.versions.at(-1) : undefined;
    if (!latest) {
      await fail(SAVE_FAILED);
      return;
    }
    conflict = { ...current, latest, saveId: crypto.randomUUID() };
    await fail(LATEST_CHANGED);
  }

  async function submitCode(event: Event) {
    event.preventDefault();
    const current = challenge;
    if (pending || codeSpent || !current) return;
    const code = normalizeVerificationCode(codeInput?.value ?? '');
    if (!new RegExp(`^\\d{${VERIFICATION_CODE_LENGTH}}$`).test(code)) {
      error = CODE_INCOMPLETE;
      await render();
      return;
    }
    await begin();
    const verified = await verifyCode(
      { email: current.email, challengeId: current.id, code },
      handle.signal,
    );
    if (handle.signal.aborted || challenge !== current) return;
    if (!verified.ok) {
      codeSpent = verified.status === 410;
      await fail(
        codeSpent
          ? CODE_INVALID
          : verified.status === 400
            ? CODE_WRONG
            : verified.status === 429
              ? BUSY
              : VERIFY_FAILED,
      );
      return;
    }
    const { local } = current;
    const { latest } = verified.value;
    if (!latest) {
      syncStorage.signIn();
      await finish({ kind: 'new', resume: local.resume });
      return;
    }
    challenge = undefined;
    const hasWork = canSave(local) || Boolean(local.hasDrafts);
    conflict = {
      latest,
      local,
      saveId: crypto.randomUUID(),
      confirming: false,
    };
    pending = false;
    if (hasWork) await render();
    else await useSaved();
  }

  const canSave = (local: LocalWork) =>
    submittedSections(local.resume).length > 0;

  function confirm(confirming: boolean) {
    if (pending || !conflict) return;
    conflict = { ...conflict, confirming };
    error = '';
    void render();
  }

  function conflictView(current: Conflict, titleId: string) {
    return (
      <div data-sign-in-conflict className="space-y-4" aria-busy={pending}>
        <h2 id={titleId} className="text-xl font-semibold">
          You already have a saved resume
        </h2>
        <p className="text-sm text-slate-600">
          Saved <SavedAt createdAt={current.latest.createdAt} /> ·{' '}
          {current.latest.description}
        </p>
        <p className="text-sm text-slate-600">
          {current.confirming
            ? 'This replaces the resume in this tab. Work here that is not saved will be lost.'
            : 'Nothing has changed yet. Choose which resume to keep working on.'}
        </p>
        {error ? <Alert tone="error">{error}</Alert> : null}
        {current.confirming ? (
          <div className="flex flex-wrap justify-end gap-3">
            <Button
              variant="outline"
              disabled={pending}
              mix={on('click', () => confirm(false))}
            >
              Back
            </Button>
            <Button
              variant="dark"
              disabled={pending}
              mix={on('click', useSaved)}
            >
              Replace the resume in this tab
            </Button>
          </div>
        ) : (
          <div className="flex flex-col gap-3">
            {canSave(current.local) ? (
              <Button
                variant="dark"
                disabled={pending}
                mix={on('click', saveLocal)}
              >
                Save this resume as my latest version
              </Button>
            ) : null}
            <Button
              variant="outline"
              disabled={pending}
              mix={on('click', () => confirm(true))}
            >
              Use my saved resume
            </Button>
            <Button
              variant="outline"
              disabled={pending}
              mix={on('click', () => cancel())}
            >
              Keep working here
            </Button>
          </div>
        )}
      </div>
    );
  }

  const check = (place: (node: HTMLElement) => void) => (
    <div data-email-check mix={ref(place)} />
  );

  function codeView(titleId: string) {
    const inputId = `${handle.id}-code`;
    const wait = resendWait();
    return (
      <div className="space-y-4">
        <h2 id={titleId} className="text-xl font-semibold">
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
            htmlFor={inputId}
            className="block text-sm font-medium text-slate-700"
          >
            Verification code
          </label>
          <input
            id={inputId}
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
          {error ? <Alert tone="error">{error}</Alert> : null}
          {check((node) => {
            popupCheck = node;
          })}
          <div className="flex flex-wrap justify-end gap-3">
            <Button variant="outline" mix={on('click', () => cancel())}>
              Cancel
            </Button>
            <Button
              variant="outline"
              disabled={pending || wait > 0}
              mix={on('click', resend)}
            >
              {wait > 0 ? `Resend in ${wait}s` : 'Send a new code'}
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
      </div>
    );
  }

  return {
    // Asks for a code and opens the popup. Resolves to the message to show
    // when the code could not be sent.
    async request(email: string, local: LocalWork) {
      const failure = await send(email, local);
      if (challenge && !failure) dialog.showModal();
      return failure?.message;
    },
    // The door's place for the inline Turnstile widget. Empty, and loading
    // nothing, until the Worker asks for the check.
    check: () =>
      check((node) => {
        doorCheck = node;
      }),
    popup() {
      const titleId = `${handle.id}-sign-in-title`;
      return (
        <dialog
          aria-labelledby={titleId}
          className="m-auto w-[min(28rem,calc(100vw-2rem))] rounded-2xl border border-slate-200 bg-white p-6 text-slate-900 shadow-2xl backdrop:bg-slate-900/50"
          mix={[
            ref((node) => {
              dialog = node;
            }),
            on<HTMLDialogElement>('cancel', cancel),
          ]}
        >
          {conflict ? conflictView(conflict, titleId) : codeView(titleId)}
        </dialog>
      );
    },
  };
}
