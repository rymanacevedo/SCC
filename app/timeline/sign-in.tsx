import { type Handle, on, ref } from 'remix/component';
import type { Result } from '../../shared/result.ts';
import { retryAfterMs } from '../../shared/retry-after.ts';
import {
  AUTH_REFUSALS,
  normalizeVerificationCode,
  RESEND_COOLDOWN_SECONDS,
  VERIFICATION_CODE_LENGTH,
} from '../../shared/schemas/timeline.ts';
import {
  cancelCode,
  readTimeline,
  readVersion,
  requestCode,
  saveVersion,
  verifyCode,
} from '../api.ts';
import { type User, userStorage } from '../user.ts';
import { hasUnsavedWork, type LocalWork, readLocalWork } from './local-work.ts';
import { ownerSession } from './owner-session.ts';
import { SignInCodeView } from './sign-in-code.tsx';
import {
  canSaveLocal,
  type SignInConflict,
  SignInConflictView,
  SignInNewOwnerView,
} from './sign-in-conflict.tsx';
import { syncRunner } from './sync-runner.ts';
import { syncStorage } from './sync-state.ts';

export const EMAIL_INVALID =
  'Check that your email address is entered correctly.';
const SEND_FAILED = "We couldn't send the code right now. Please try again.";
const CHECK_FAILED = "Verification check couldn't load. Please try again.";
const SUPPRESSED =
  "We can't send verification codes to this email address. Try a different email address.";
const ADDRESS_LIMITED = 'Too many codes sent to this email. Try again later.';
const BUSY = 'Verification is temporarily busy. Please try again later.';
const CODE_INCOMPLETE = 'Enter the 6-digit code.';
const CODE_WRONG = "That code didn't work. Check the code and try again.";
const CODE_INVALID = 'This code is no longer valid. Send a new code.';
const VERIFY_FAILED = "We couldn't check the code right now. Please try again.";
const SAVE_FAILED = "We couldn't save your resume right now. Please try again.";
export const TIMELINE_FULL =
  'Your Resume timeline is full. Delete older versions from your Resume timeline to keep saving. Your changes are still on this device.';
const LOAD_FAILED =
  "We couldn't load your saved resume right now. Please try again.";
const LATEST_CHANGED =
  'Your saved resume just changed on another device. Choose again.';

export type { LocalWork } from './local-work.ts';

export type SignInResult =
  | { kind: 'new'; resume: User }
  | { kind: 'saved' }
  | { kind: 'switched' };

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

interface SendFailure {
  message: string;
  cooldown?: number;
}

function sendFailure(
  result: Result<unknown> & { ok: false },
  now: number,
): SendFailure {
  if (result.status === 401 || result.code === AUTH_REFUSALS.checkUnavailable)
    return { message: CHECK_FAILED };
  if (result.code === AUTH_REFUSALS.suppressed) return { message: SUPPRESSED };
  if (result.status === 429 && result.code === AUTH_REFUSALS.cooldown) {
    const seconds = Math.ceil(
      (retryAfterMs(result.retryAfter, now) ?? 0) / 1000,
    );
    const cooldown = seconds > 0 ? seconds : RESEND_COOLDOWN_SECONDS;
    return { message: '', cooldown };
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

export type SignInPurpose = 'save' | 'continue';

interface Challenge {
  id: string;
  email: string;
  local: LocalWork;
  purpose: SignInPurpose;
}

export function createSignIn(
  handle: Handle<object>,
  settled: (result: SignInResult) => Promise<void> | void,
  clock: () => SignInClock | undefined = () => undefined,
) {
  let dialog: HTMLDialogElement;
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
  let conflict: SignInConflict | undefined;
  let requestFailure: SendFailure | undefined;

  const render = () => (handle.signal.aborted ? undefined : handle.update());

  const time = () => clock() ?? systemClock;
  const resendWait = () =>
    Math.max(0, Math.ceil((resendAt - time().now()) / 1000));

  function endCountdown() {
    stopCountdown?.();
    stopCountdown = undefined;
  }
  handle.signal.addEventListener('abort', () => {
    endCountdown();
    if (conflict) void ownerSession.release();
  });
  handle.signal.addEventListener(
    'abort',
    ownerSession.subscribe(() => {
      if (conflict && !handle.signal.aborted && !syncStorage.owner())
        void close();
    }),
  );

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
    purpose: SignInPurpose,
  ): Promise<SendFailure | undefined> {
    const attempt = new AbortController();
    sending = attempt;
    const signal = AbortSignal.any([handle.signal, attempt.signal]);
    const result = await requestCode({ email }, signal, () =>
      dialog.open ? popupCheck : doorCheck,
    );
    if (signal.aborted) return undefined;
    if (!result.ok) return sendFailure(result, time().now());
    challenge = { id: result.value.challengeId, email, local, purpose };
    error = '';
    codeSpent = false;
    if (codeInput) codeInput.value = '';
    countDown(RESEND_COOLDOWN_SECONDS);
    return undefined;
  }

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
    ownerSession.signedIn();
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
    const failure = await send(current.email, current.local, current.purpose);
    if (handle.signal.aborted || !challenge) return;
    if (failure?.cooldown) countDown(failure.cooldown);
    await fail(failure?.message ?? '');
  }

  async function cancel(event?: Event) {
    event?.preventDefault();
    const abandoned = challenge;
    const declined = conflict;
    if (pending && declined) return;
    await close();
    if (abandoned)
      await cancelCode({ email: abandoned.email, challengeId: abandoned.id });
    if (declined) await ownerSession.release();
  }

  async function useSaved() {
    const current = conflict;
    if (pending || !current?.latest) return;
    const { latest } = current;
    await begin();
    const snapshot = await readVersion(latest.id, handle.signal);
    if (handle.signal.aborted) return;
    if (!snapshot.ok || !userStorage.replace(snapshot.value.resume).ok) {
      await fail(LOAD_FAILED);
      return;
    }
    adopt(latest.id, snapshot.value.resume);
    await finish({ kind: 'switched' });
  }

  async function saveLocal() {
    const current = conflict;
    if (pending || !current?.latest || !canSaveLocal(current.local)) return;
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
      await fail(saved.status === 409 ? TIMELINE_FULL : SAVE_FAILED);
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
    const live = readLocalWork();
    const local: LocalWork = {
      ...current.local,
      hasDrafts: current.local.hasDrafts || live.hasDrafts,
      unsentEdits: current.local.unsentEdits || live.unsentEdits,
    };
    const { latest, owner } = verified.value;
    if (!ownerSession.verified(owner)) {
      await fail(VERIFY_FAILED);
      return;
    }
    const hasWork = hasUnsavedWork(local, false);
    if (!latest && (current.purpose === 'save' || !hasWork)) {
      await finish({ kind: 'new', resume: local.resume });
      return;
    }
    challenge = undefined;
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

  async function keepAsNew() {
    const current = conflict;
    if (pending || !current || current.latest || !canSaveLocal(current.local))
      return;
    await begin();
    await finish({ kind: 'new', resume: current.local.resume });
  }

  function confirm(confirming: boolean) {
    if (pending || !conflict) return;
    conflict = { ...conflict, confirming };
    error = '';
    void render();
  }

  const check = (place: (node: HTMLElement) => void) => (
    <div data-email-check mix={ref(place)} />
  );

  return {
    async request(
      email: string,
      local: LocalWork,
      purpose: SignInPurpose = 'save',
    ) {
      requestFailure = await send(email, local, purpose);
      if (requestFailure?.cooldown) countDown(requestFailure.cooldown);
      const sent = Boolean(challenge) && !requestFailure;
      if (sent) dialog.showModal();
      return sent;
    },
    requestError() {
      if (!requestFailure?.cooldown) return requestFailure?.message ?? '';
      const wait = resendWait();
      return wait
        ? `Please wait ${wait} seconds before sending a new code.`
        : '';
    },
    clearRequestError() {
      requestFailure = undefined;
    },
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
          {conflict ? (
            conflict.latest ? (
              <SignInConflictView
                conflict={{ ...conflict, latest: conflict.latest }}
                titleId={titleId}
                pending={pending}
                error={error}
                onConfirm={confirm}
                onUseSaved={useSaved}
                onSaveLocal={saveLocal}
                onCancel={() => cancel()}
              />
            ) : (
              <SignInNewOwnerView
                conflict={conflict}
                titleId={titleId}
                pending={pending}
                error={error}
                onKeepAsNew={keepAsNew}
                onCancel={() => cancel()}
              />
            )
          ) : (
            <SignInCodeView
              titleId={titleId}
              inputId={`${handle.id}-code`}
              email={challenge?.email}
              pending={pending}
              codeSpent={codeSpent}
              wait={resendWait()}
              error={error}
              check={check((node) => {
                popupCheck = node;
              })}
              onCodeInputRef={(node) => {
                codeInput = node;
              }}
              onSubmit={submitCode}
              onCancel={() => cancel()}
              onResend={resend}
            />
          )}
        </dialog>
      );
    },
  };
}
