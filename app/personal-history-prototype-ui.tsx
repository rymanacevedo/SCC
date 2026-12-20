/**
 * THROWAWAY UI PROTOTYPE — Three radically different UI variants for:
 *   Q1: "Save my progress" throughout Builder & Preview (ask email only on click)
 *   Q2: "Continue my resume" on Homepage -> magic link -> Resume timeline
 *
 * Variants (switchable via ?variant=A|B|C and the floating bottom bar):
 *   A (Quiet Utility Bar) — Top utility strip + centered <dialog> modal + vertical timeline feed
 *   B (Split & Sticky Dock) — Two-column homepage doorway + sticky bottom dock drawer + master-detail Preview workbench
 *   C (Rail & Strip) — Header pill + side Progress/Save rail + horizontal version strip timeline
 */
import { type Handle, navigate, on, ref } from 'remix/component';
import type { RemixNode } from 'remix/component/jsx-runtime';
import {
  ALL_SECTIONS,
  completedSections,
  isResumeComplete,
  type MagicLink,
  personalHistoryStore,
  readCurrentEnvelope,
  type ResumeVersion,
  SECTION_LABELS,
} from './personal-history-prototype-store.ts';
import { createOutline } from './resume/outline.ts';
import { Preview } from './resume/preview.tsx';
import { Alert } from './ui/alert.tsx';
import { Button, ButtonLink } from './ui/button.tsx';
import { cardClass } from './ui/card.tsx';
import { PageHeading } from './ui/heading.tsx';
import {
  isProductionBuild,
  type PrototypeVariant,
  withPrototypeVariant,
} from './ui/prototype-switcher.tsx';

export const PERSONAL_HISTORY_VARIANTS: readonly PrototypeVariant[] = [
  { key: 'A', name: 'Quiet Utility Bar' },
  { key: 'B', name: 'Split & Sticky Dock' },
  { key: 'C', name: 'Rail & Strip' },
] as const;

function currentPath(): string {
  if (typeof window === 'undefined') return '/';
  return window.location.pathname;
}

function go(path: string, variant: string) {
  void navigate(withPrototypeVariant(path, variant));
}

function subscribeStore(handle: Handle<unknown>) {
  handle.queueTask(() => {
    const unsubscribe = personalHistoryStore.subscribe(() => {
      void handle.update();
    });
    handle.signal.addEventListener('abort', unsubscribe, { once: true });
  });
}

// ============================================================================
// PROTOTYPE STATE & SIMULATED INBOX BAR (surfaces live state + magic links)
// ============================================================================

export function PrototypeStateBar(handle: Handle<{ variant: string }>) {
  subscribeStore(handle);

  function openLink(link: MagicLink) {
    const result = personalHistoryStore.openMagicLink(link.id);
    if (result.navigateTo) {
      go(result.navigateTo, handle.props.variant);
    }
  }

  return () => {
    if (isProductionBuild()) return null;
    const state = personalHistoryStore.getState();
    const { user, drafts } = readCurrentEnvelope();
    const done = completedSections(user);
    const unsaved = personalHistoryStore.hasUnsavedChanges(user);
    const activeDraft = drafts.experience
      ? 'Experience'
      : drafts.education
        ? 'Education'
        : null;
    const activeLinks = state.inbox.filter((item) => item.status === 'active');
    const latestLink = state.inbox[0];

    const toneStyles = {
      info: 'border-slate-200 bg-slate-50 text-slate-800',
      ok: 'border-emerald-200 bg-emerald-50 text-emerald-900',
      warn: 'border-amber-200 bg-amber-50 text-amber-900',
      error: 'border-rose-200 bg-rose-50 text-rose-900',
    }[state.lastEvent.tone];

    return (
      <aside
        aria-label="Prototype state and simulated inbox"
        className="border-b border-slate-200 bg-slate-900 text-slate-100"
      >
        <div className="mx-auto flex max-w-7xl flex-col gap-2 px-4 py-2.5 text-xs sm:px-6 lg:px-8">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex flex-wrap items-center gap-2">
              <span className="rounded bg-amber-400/20 px-1.5 py-0.5 text-[10px] font-bold tracking-wider text-amber-300 uppercase">
                Prototype State
              </span>
              <span className="rounded bg-white/10 px-2 py-0.5">
                Variant:{' '}
                <strong className="text-white">{handle.props.variant}</strong>
              </span>
              <span className="rounded bg-white/10 px-2 py-0.5">
                Session:{' '}
                <strong className="text-white">
                  {state.signedInEmail ?? 'Anonymous'}
                </strong>
              </span>
              <span className="rounded bg-white/10 px-2 py-0.5">
                User Sections:{' '}
                <strong className="text-white">{done.length}/5</strong>
              </span>
              <span className="rounded bg-white/10 px-2 py-0.5">
                Unsaved:{' '}
                <strong
                  className={unsaved ? 'text-amber-300' : 'text-emerald-300'}
                >
                  {unsaved ? 'Yes' : 'No'}
                </strong>
              </span>
              {activeDraft ? (
                <span className="rounded bg-amber-400/20 px-2 py-0.5 text-amber-200">
                  Draft open: <strong>{activeDraft}</strong>
                </span>
              ) : null}
            </div>

            <div className="flex flex-wrap items-center gap-1.5">
              <button
                type="button"
                className="cursor-pointer rounded border border-white/20 bg-white/10 px-2 py-1 text-[11px] font-medium text-white hover:bg-white/20"
                mix={on('click', () => {
                  const dest = personalHistoryStore.loadSampleIncompleteUser();
                  go(dest, handle.props.variant);
                })}
              >
                Seed sample Builder
              </button>
              {activeLinks.length > 0 ? (
                <button
                  type="button"
                  className="cursor-pointer rounded border border-amber-300/40 bg-amber-400/15 px-2 py-1 text-[11px] font-medium text-amber-200 hover:bg-amber-400/25"
                  mix={on('click', () =>
                    personalHistoryStore.expireActiveLinks(),
                  )}
                >
                  Expire magic link
                </button>
              ) : null}
              {state.signedInEmail ? (
                <>
                  <button
                    type="button"
                    className="cursor-pointer rounded border border-white/20 bg-white/10 px-2 py-1 text-[11px] font-medium text-white hover:bg-white/20"
                    mix={on('click', () =>
                      go('/prototype/timeline', handle.props.variant),
                    )}
                  >
                    Timeline
                  </button>
                  <button
                    type="button"
                    className="cursor-pointer rounded border border-white/20 bg-white/10 px-2 py-1 text-[11px] font-medium text-white hover:bg-white/20"
                    mix={on('click', () => {
                      personalHistoryStore.signOut();
                      go('/', handle.props.variant);
                    })}
                  >
                    Sign out
                  </button>
                </>
              ) : null}
              <button
                type="button"
                className="cursor-pointer rounded border border-white/20 bg-white/10 px-2 py-1 text-[11px] font-medium text-slate-200 hover:bg-white/20"
                mix={on('click', () => {
                  personalHistoryStore.resetPrototype();
                  go('/', handle.props.variant);
                })}
              >
                Reset
              </button>
            </div>
          </div>

          {/* Last state event + Simulated Inbox action */}
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div
              className={`flex-1 rounded border px-2.5 py-1.5 text-xs ${toneStyles}`}
            >
              <strong>{state.lastEvent.title}:</strong> {state.lastEvent.detail}
            </div>
            {latestLink ? (
              <div className="flex flex-wrap items-center gap-1.5">
                <button
                  type="button"
                  className={
                    latestLink.status === 'active'
                      ? 'cursor-pointer rounded bg-blue-500 px-2.5 py-1.5 text-xs font-semibold text-white shadow hover:bg-blue-400'
                      : 'cursor-pointer rounded border border-white/25 bg-white/10 px-2.5 py-1.5 text-xs font-medium text-slate-200 hover:bg-white/20'
                  }
                  mix={on('click', () => openLink(latestLink))}
                >
                  Simulated Inbox: Open {latestLink.id} ({latestLink.email},{' '}
                  {latestLink.status})
                </button>
              </div>
            ) : null}
          </div>

          {/* Unsaved local work conflict prompt when signing in over unsaved local edits */}
          {state.pendingConflict ? (
            <div className="flex flex-wrap items-center justify-between gap-3 rounded-md border border-amber-300 bg-amber-50 px-3 py-2 text-amber-950">
              <div>
                <strong>Unsaved local work conflict:</strong> Signed in as{' '}
                <strong>{state.pendingConflict.email}</strong>, but this browser
                has unsaved local edits (
                {completedSections(state.pendingConflict.localUser)
                  .map((s) => SECTION_LABELS[s])
                  .join(', ')}
                ).
              </div>
              <div className="flex flex-wrap gap-2">
                <button
                  type="button"
                  className="cursor-pointer rounded bg-blue-600 px-2.5 py-1 text-xs font-semibold text-white hover:bg-blue-700"
                  mix={on('click', () => {
                    const dest =
                      personalHistoryStore.resolveConflict('save-local');
                    go(dest, handle.props.variant);
                  })}
                >
                  Save local work as new version
                </button>
                <button
                  type="button"
                  className="cursor-pointer rounded border border-amber-400 bg-white px-2.5 py-1 text-xs font-semibold text-amber-900 hover:bg-amber-100"
                  mix={on('click', () => {
                    const dest =
                      personalHistoryStore.resolveConflict('discard-local');
                    go(dest, handle.props.variant);
                  })}
                >
                  Discard local work &amp; open timeline
                </button>
              </div>
            </div>
          ) : null}
        </div>
      </aside>
    );
  };
}

// ============================================================================
// HOMEPAGE VARIANTS (Q2: Continue my resume)
// ============================================================================

interface HomeVariantProps {
  variant: string;
}

/**
 * Variant A (Quiet Utility Bar):
 * Classic centered hero + calm secondary "Continue my resume" trigger that opens a centered <dialog>.
 */
export function HomeVariantA(handle: Handle<HomeVariantProps>) {
  subscribeStore(handle);
  let dialog: HTMLDialogElement | undefined;
  let error = '';
  let sentMessage = '';

  function openModal() {
    const state = personalHistoryStore.getState();
    if (state.signedInEmail) {
      go('/prototype/timeline', handle.props.variant);
      return;
    }
    error = '';
    sentMessage = '';
    void handle.update();
    dialog?.showModal();
  }

  function closeModal() {
    dialog?.close();
  }

  function submit(event: Event) {
    event.preventDefault();
    const form = event.currentTarget as HTMLFormElement;
    const raw = String(new FormData(form).get('email') ?? '');
    const res = personalHistoryStore.requestSignInMagicLink(raw);
    if (!res.ok) {
      error = res.error;
      sentMessage = '';
    } else {
      error = '';
      sentMessage = res.neutralMessage;
    }
    void handle.update();
  }

  return () => {
    const state = personalHistoryStore.getState();
    return (
      <section className="mx-auto max-w-2xl py-20 text-center">
        <h1 className="mb-6 text-5xl font-bold tracking-tight text-gray-900">
          Create Your Professional Resume
        </h1>
        <p className="mb-10 text-lg text-gray-600">
          Answer simple questions section by section and export a polished
          Resume in minutes. No account needed to start.
        </p>
        <div className="flex flex-col items-center justify-center gap-4">
          <ButtonLink
            href={withPrototypeVariant('/info', handle.props.variant)}
            size="lg"
          >
            Create My Resume
          </ButtonLink>
          <button
            type="button"
            className="cursor-pointer text-sm font-medium text-blue-700 underline underline-offset-4 hover:text-blue-900"
            mix={on('click', openModal)}
          >
            {state.signedInEmail
              ? `Open my Resume timeline (${state.signedInEmail})`
              : 'Already saved progress? Continue my resume'}
          </button>
        </div>

        <dialog
          aria-labelledby="signin-modal-title"
          className="m-auto w-[min(28rem,calc(100vw-2rem))] rounded-2xl border border-slate-200 bg-white p-6 text-left text-slate-900 shadow-2xl backdrop:bg-slate-900/50"
          mix={ref((node) => {
            dialog = node;
          })}
        >
          <div className="space-y-2">
            <h2 id="signin-modal-title" className="text-2xl font-semibold">
              Continue my resume
            </h2>
            <p className="text-sm text-slate-600">
              Enter the email you used when saving your progress. We&apos;ll
              send a one-time magic link to open your Resume timeline.
            </p>
          </div>
          <form
            noValidate
            className="mt-5 space-y-4"
            mix={on<HTMLFormElement>('submit', submit)}
          >
            <div>
              <label
                htmlFor="home-a-email"
                className="block text-sm font-medium text-slate-700"
              >
                Email address
              </label>
              <input
                id="home-a-email"
                name="email"
                type="email"
                defaultValue="maya@example.com"
                placeholder="you@example.com"
                className="mt-1 block w-full rounded-md border border-slate-300 px-3 py-2.5 text-base shadow-sm focus:border-blue-500 focus:outline-none"
              />
              <p className="mt-1 text-xs text-slate-500">
                Try <code>maya@example.com</code> (2 saved versions) or{' '}
                <code>nobody@example.com</code>.
              </p>
            </div>
            {error ? <Alert tone="error">{error}</Alert> : null}
            {sentMessage ? (
              <Alert tone="tips" title="Check your inbox">
                <p>{sentMessage}</p>
                <p className="text-xs">
                  Use the blue <strong>Simulated Inbox</strong> button in the
                  top prototype bar to open the magic link.
                </p>
              </Alert>
            ) : null}
            <div className="flex justify-end gap-2 pt-2">
              <Button variant="outline" mix={on('click', closeModal)}>
                Close
              </Button>
              <Button type="submit">Send magic link</Button>
            </div>
          </form>
        </dialog>
      </section>
    );
  };
}

/**
 * Variant B (Split & Sticky Dock):
 * Equal two-column doorway — Start fresh on the left, inline Continue my resume form right on the page on the right.
 */
export function HomeVariantB(handle: Handle<HomeVariantProps>) {
  subscribeStore(handle);
  let error = '';
  let sentMessage = '';

  function submit(event: Event) {
    event.preventDefault();
    const form = event.currentTarget as HTMLFormElement;
    const raw = String(new FormData(form).get('email') ?? '');
    const res = personalHistoryStore.requestSignInMagicLink(raw);
    if (!res.ok) {
      error = res.error;
      sentMessage = '';
    } else {
      error = '';
      sentMessage = res.neutralMessage;
    }
    void handle.update();
  }

  return () => {
    const state = personalHistoryStore.getState();
    return (
      <section className="mx-auto max-w-4xl py-16">
        <h1 className="mb-10 text-center text-4xl font-bold tracking-tight text-slate-900 sm:text-5xl">
          Create Your Professional Resume
        </h1>

        <div className="grid grid-cols-1 gap-6 md:grid-cols-2">
          <div className="flex flex-col justify-between rounded-2xl border border-blue-200 bg-blue-50/40 p-8 shadow-sm">
            <div className="space-y-2">
              <h2 className="text-2xl font-bold text-slate-900">
                Start a new resume
              </h2>
              <p className="text-sm text-slate-600">
                No account needed to start.
              </p>
            </div>
            <div className="mt-8">
              <ButtonLink
                href={withPrototypeVariant('/info', handle.props.variant)}
                size="lg"
                className="w-full"
              >
                Create My Resume
              </ButtonLink>
            </div>
          </div>

          <div className="flex flex-col justify-between rounded-2xl border border-slate-200 bg-white p-8 shadow-sm">
            <div className="space-y-2">
              <h2 className="text-2xl font-bold text-slate-900">
                Continue my resume
              </h2>
              <p className="text-sm text-slate-600">
                We&apos;ll email you a sign-in link.
              </p>
            </div>

            {state.signedInEmail ? (
              <div className="mt-6 space-y-3">
                <p className="text-sm text-slate-700">
                  Signed in as <strong>{state.signedInEmail}</strong>
                </p>
                <Button
                  className="w-full"
                  mix={on('click', () =>
                    go('/prototype/timeline', handle.props.variant),
                  )}
                >
                  Open Resume timeline
                </Button>
              </div>
            ) : (
              <form
                noValidate
                className="mt-6 space-y-4"
                mix={on<HTMLFormElement>('submit', submit)}
              >
                <div>
                  <label
                    htmlFor="home-b-email"
                    className="block text-sm font-medium text-slate-700"
                  >
                    Email
                  </label>
                  <input
                    id="home-b-email"
                    name="email"
                    type="email"
                    defaultValue="maya@example.com"
                    placeholder="you@example.com"
                    className="mt-1 block w-full rounded-md border border-slate-300 px-3 py-2.5 text-base shadow-sm focus:border-blue-500 focus:outline-none"
                  />
                </div>
                {error ? <Alert tone="error">{error}</Alert> : null}
                {sentMessage ? (
                  <Alert tone="tips" title="Check your email">
                    {sentMessage}
                  </Alert>
                ) : null}
                <Button type="submit" variant="dark" className="w-full">
                  Send sign-in link
                </Button>
              </form>
            )}
          </div>
        </div>
      </section>
    );
  };
}

/**
 * Variant C (Rail & Strip):
 * Ultra-focused hero for new visitors + top-right "Continue my resume" pill opening a right slide-over sheet.
 */
export function HomeVariantC(handle: Handle<HomeVariantProps>) {
  subscribeStore(handle);
  let sheetOpen = false;
  let error = '';
  let sentMessage = '';

  function openSheet() {
    const state = personalHistoryStore.getState();
    if (state.signedInEmail) {
      go('/prototype/timeline', handle.props.variant);
      return;
    }
    sheetOpen = true;
    error = '';
    sentMessage = '';
    void handle.update();
  }

  function closeSheet() {
    sheetOpen = false;
    void handle.update();
  }

  function submit(event: Event) {
    event.preventDefault();
    const form = event.currentTarget as HTMLFormElement;
    const raw = String(new FormData(form).get('email') ?? '');
    const res = personalHistoryStore.requestSignInMagicLink(raw);
    if (!res.ok) {
      error = res.error;
      sentMessage = '';
    } else {
      error = '';
      sentMessage = res.neutralMessage;
    }
    void handle.update();
  }

  return () => {
    const state = personalHistoryStore.getState();
    return (
      <div className="mx-auto max-w-5xl">
        <div className="flex items-center justify-between border-b border-slate-200 pb-4">
          <span className="text-lg font-bold tracking-tight text-slate-900">
            SCC Resume Builder
          </span>
          <button
            type="button"
            className="inline-flex cursor-pointer items-center gap-2 rounded-full border border-slate-300 bg-white px-4 py-2 text-sm font-medium text-slate-800 shadow-sm hover:border-blue-500 hover:text-blue-700"
            mix={on('click', openSheet)}
          >
            <span>
              {state.signedInEmail
                ? 'My Resume timeline'
                : 'Continue my resume'}
            </span>
            <span aria-hidden="true">→</span>
          </button>
        </div>

        <section className="mx-auto max-w-2xl py-24 text-center">
          <h1 className="mb-5 text-5xl font-bold tracking-tight text-slate-900">
            Write a clear Resume in minutes
          </h1>
          <p className="mb-10 text-lg text-slate-600">
            Answer plain questions one Section at a time. Only give your email
            if you choose to save your progress for later.
          </p>
          <ButtonLink
            href={withPrototypeVariant('/info', handle.props.variant)}
            size="lg"
          >
            Create My Resume
          </ButtonLink>
        </section>

        {sheetOpen ? (
          <div className="fixed inset-0 z-40 flex justify-end bg-slate-900/40">
            <div className="flex h-full w-full max-w-md flex-col justify-between bg-white p-6 shadow-2xl">
              <div>
                <div className="flex items-center justify-between border-b border-slate-200 pb-4">
                  <h2 className="text-xl font-semibold text-slate-900">
                    Continue my resume
                  </h2>
                  <button
                    type="button"
                    aria-label="Close sign-in panel"
                    className="cursor-pointer rounded px-2 py-1 text-sm text-slate-500 hover:bg-slate-100 hover:text-slate-900"
                    mix={on('click', closeSheet)}
                  >
                    ✕
                  </button>
                </div>
                <p className="mt-4 text-sm text-slate-600">
                  We&apos;ll email you a magic link to open your dated Resume
                  timeline and continue editing your latest version.
                </p>
                <form
                  noValidate
                  className="mt-6 space-y-4"
                  mix={on<HTMLFormElement>('submit', submit)}
                >
                  <div>
                    <label
                      htmlFor="home-c-email"
                      className="block text-sm font-medium text-slate-700"
                    >
                      Email address
                    </label>
                    <input
                      id="home-c-email"
                      name="email"
                      type="email"
                      defaultValue="maya@example.com"
                      className="mt-1 block w-full rounded-md border border-slate-300 px-3 py-2.5 text-base shadow-sm"
                    />
                  </div>
                  {error ? <Alert tone="error">{error}</Alert> : null}
                  {sentMessage ? (
                    <Alert tone="tips" title="Check your email">
                      <p>{sentMessage}</p>
                      <p className="text-xs">
                        Click <strong>Simulated Inbox</strong> in the top bar to
                        open the magic link.
                      </p>
                    </Alert>
                  ) : null}
                  <Button type="submit" className="w-full">
                    Send magic link
                  </Button>
                </form>
              </div>
              <p className="text-xs text-slate-500">
                No password needed. Magic links expire after 15 minutes.
              </p>
            </div>
          </div>
        ) : null}
      </div>
    );
  };
}

// ============================================================================
// BUILDER & PREVIEW "SAVE MY PROGRESS" CHROME (Q1)
// ============================================================================

interface SaveProgressChromeProps {
  variant: string;
  surface: 'builder' | 'preview';
  children: RemixNode;
}

export function SaveProgressChrome(handle: Handle<SaveProgressChromeProps>) {
  subscribeStore(handle);
  let promptOpen = false;
  let suggestedEmail = '';
  let emailError = '';
  let sentNotice = '';
  let feedbackText = '';
  let feedbackTone: 'ok' | 'error' | 'info' = 'info';
  let modalDialog: HTMLDialogElement | undefined;

  function onClickSave() {
    emailError = '';
    sentNotice = '';
    const result = personalHistoryStore.triggerSaveProgress(currentPath());
    if (result.ok) {
      promptOpen = false;
      feedbackTone = result.alreadyUpToDate ? 'info' : 'ok';
      feedbackText = result.savedVersion ? 'Saved' : 'Up to date';
      void handle.update();
      return;
    }
    if (result.reason === 'empty') {
      promptOpen = false;
      feedbackTone = 'error';
      feedbackText = 'Finish a section first.';
      void handle.update();
      return;
    }
    // Needs email!
    suggestedEmail = result.suggestedEmail ?? '';
    promptOpen = true;
    feedbackText = '';
    void handle.update();
    if (handle.props.variant === 'A') {
      handle.queueTask(() => {
        if (modalDialog && !modalDialog.open) modalDialog.showModal();
      });
    }
  }

  function closePrompt() {
    promptOpen = false;
    emailError = '';
    sentNotice = '';
    if (modalDialog?.open) modalDialog.close();
    void handle.update();
  }

  function submitEmail(event: Event) {
    event.preventDefault();
    const form = event.currentTarget as HTMLFormElement;
    const raw = String(new FormData(form).get('email') ?? '');
    const res = personalHistoryStore.requestSaveMagicLink(raw, currentPath());
    if (!res.ok) {
      emailError = res.error;
      sentNotice = '';
    } else {
      emailError = '';
      sentNotice = `Check ${res.link.email} to finish saving.`;
    }
    void handle.update();
  }

  return () => {
    if (isProductionBuild()) return <>{handle.props.children}</>;
    const variant = handle.props.variant;
    const state = personalHistoryStore.getState();
    const { user, drafts } = readCurrentEnvelope();
    const done = completedSections(user);
    const unsaved = personalHistoryStore.hasUnsavedChanges(user);
    const activeDraft = drafts.experience
      ? 'Experience'
      : drafts.education
        ? 'Education'
        : null;
    const account = personalHistoryStore.getSignedInAccount();
    const latest = account?.timeline.at(-1);

    // ------------------------------------------------------------------
    // VARIANT A: Quiet top utility bar + centered <dialog> modal on click
    // ------------------------------------------------------------------
    if (variant === 'A') {
      return (
        <div>
          <div className="mx-auto mb-6 flex max-w-4xl flex-wrap items-center justify-between gap-3 rounded-lg border border-slate-200 bg-slate-50 px-4 py-2.5 text-sm">
            <div className="flex flex-wrap items-center gap-2 text-slate-700">
              {state.signedInEmail ? (
                <>
                  <span className="font-medium text-slate-900">
                    {state.signedInEmail}
                  </span>
                  <span className="text-slate-400">·</span>
                  <span>
                    {unsaved
                      ? 'Unsaved changes'
                      : latest
                        ? `Saved (${latest.id})`
                        : 'Saved'}
                  </span>
                  <button
                    type="button"
                    className="cursor-pointer text-xs font-medium text-blue-700 underline underline-offset-2 hover:text-blue-900"
                    mix={on('click', () => go('/prototype/timeline', variant))}
                  >
                    View Resume timeline
                  </button>
                </>
              ) : (
                <span>
                  Working locally ({done.length}/5 Sections). Save anytime to
                  keep your Resume.
                </span>
              )}
              {feedbackText ? (
                <span
                  className={
                    feedbackTone === 'error'
                      ? 'rounded bg-rose-100 px-2 py-0.5 text-xs font-medium text-rose-800'
                      : 'rounded bg-emerald-100 px-2 py-0.5 text-xs font-medium text-emerald-800'
                  }
                >
                  {feedbackText}
                </span>
              ) : null}
            </div>
            <Button variant="outline" mix={on('click', onClickSave)}>
              Save my progress
            </Button>
          </div>

          {handle.props.children}

          <dialog
            aria-labelledby="save-a-title"
            className="m-auto w-[min(28rem,calc(100vw-2rem))] rounded-2xl border border-slate-200 bg-white p-6 text-slate-900 shadow-2xl backdrop:bg-slate-900/50"
            mix={ref((node) => {
              modalDialog = node;
            })}
          >
            <h2 id="save-a-title" className="text-xl font-semibold">
              Save my progress
            </h2>
            <p className="mt-1 text-sm text-slate-600">
              Enter your email and we&apos;ll send a magic link to save your
              current Resume ({done.length}/5 Sections) to your Resume timeline.
            </p>
            {activeDraft ? (
              <p className="mt-2 rounded bg-amber-50 px-2.5 py-1.5 text-xs text-amber-800">
                Note: your unfinished {activeDraft} Draft isn&apos;t included
                until you submit it.
              </p>
            ) : null}
            <form
              noValidate
              className="mt-4 space-y-4"
              mix={on<HTMLFormElement>('submit', submitEmail)}
            >
              <div>
                <label
                  htmlFor="save-a-email"
                  className="block text-sm font-medium text-slate-700"
                >
                  Email address
                </label>
                <input
                  id="save-a-email"
                  name="email"
                  type="email"
                  key={suggestedEmail}
                  defaultValue={suggestedEmail}
                  placeholder="you@example.com"
                  className="mt-1 block w-full rounded-md border border-slate-300 px-3 py-2 text-base shadow-sm"
                />
              </div>
              {emailError ? <Alert tone="error">{emailError}</Alert> : null}
              {sentNotice ? (
                <Alert tone="tips" title="Verify to finish saving">
                  {sentNotice}
                </Alert>
              ) : null}
              <div className="flex justify-end gap-2">
                <Button variant="outline" mix={on('click', closePrompt)}>
                  Close
                </Button>
                <Button type="submit">Send magic link</Button>
              </div>
            </form>
          </dialog>
        </div>
      );
    }

    // ------------------------------------------------------------------
    // VARIANT B: Sticky bottom dock + slide-open inline drawer (no backdrop)
    // ------------------------------------------------------------------
    if (variant === 'B') {
      return (
        <div className="pb-28">
          {handle.props.children}

          <div className="sticky bottom-16 z-30 mx-auto mt-8 max-w-4xl rounded-xl border border-slate-300 bg-white/95 px-4 py-3 shadow-lg backdrop-blur">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div className="flex items-center gap-2 text-sm font-medium text-slate-800">
                <span
                  className={`inline-block h-2 w-2 rounded-full ${
                    unsaved ? 'bg-amber-500' : 'bg-emerald-500'
                  }`}
                />
                <span>
                  {state.signedInEmail
                    ? unsaved
                      ? 'Unsaved changes'
                      : 'Saved'
                    : 'Not saved'}
                </span>
                {feedbackText ? (
                  <span
                    className={`text-xs ${
                      feedbackTone === 'error'
                        ? 'text-rose-700'
                        : 'text-emerald-700'
                    }`}
                  >
                    · {feedbackText}
                  </span>
                ) : null}
              </div>

              <div className="flex items-center gap-2">
                {state.signedInEmail ? (
                  <Button
                    variant="outline"
                    mix={on('click', () => go('/prototype/timeline', variant))}
                  >
                    Timeline
                  </Button>
                ) : null}
                <Button variant="dark" mix={on('click', onClickSave)}>
                  Save my progress
                </Button>
              </div>
            </div>

            {promptOpen ? (
              <div className="mt-3 border-t border-slate-200 pt-3">
                <form
                  noValidate
                  className="space-y-2.5"
                  mix={on<HTMLFormElement>('submit', submitEmail)}
                >
                  <div className="flex flex-col gap-2 sm:flex-row sm:items-end">
                    <div className="flex-1">
                      <label
                        htmlFor="save-b-email"
                        className="block text-xs font-medium text-slate-700"
                      >
                        Email
                      </label>
                      <input
                        id="save-b-email"
                        name="email"
                        type="email"
                        key={suggestedEmail}
                        defaultValue={suggestedEmail}
                        placeholder="you@example.com"
                        className="mt-1 block w-full rounded-md border border-slate-300 px-3 py-2 text-sm shadow-sm"
                      />
                    </div>
                    <Button type="submit">Send link</Button>
                    <Button variant="outline" mix={on('click', closePrompt)}>
                      Cancel
                    </Button>
                  </div>
                  {activeDraft ? (
                    <p className="text-xs text-amber-800">
                      Finish your open {activeDraft} Draft to include it.
                    </p>
                  ) : null}
                  {emailError ? <Alert tone="error">{emailError}</Alert> : null}
                  {sentNotice ? <Alert tone="tips">{sentNotice}</Alert> : null}
                </form>
              </div>
            ) : null}
          </div>
        </div>
      );
    }

    // ------------------------------------------------------------------
    // VARIANT C: Two-column layout with persistent Side Progress & Save Rail
    // ------------------------------------------------------------------
    return (
      <div className="mx-auto grid max-w-6xl grid-cols-1 gap-8 lg:grid-cols-[minmax(0,1fr)_18rem]">
        <div className="min-w-0">{handle.props.children}</div>

        <aside
          aria-label="Resume progress and save rail"
          className="space-y-4 lg:sticky lg:top-6 lg:self-start"
        >
          <div className="rounded-xl border border-slate-200 bg-white p-5 shadow-sm">
            <h2 className="text-xs font-bold tracking-wider text-slate-500 uppercase">
              Your Progress
            </h2>
            <ul className="mt-3 space-y-2 text-sm">
              {ALL_SECTIONS.map((section) => {
                const isDone = done.includes(section);
                return (
                  <li
                    key={section}
                    className="flex items-center justify-between"
                  >
                    <span
                      className={
                        isDone ? 'font-medium text-slate-900' : 'text-slate-500'
                      }
                    >
                      {SECTION_LABELS[section]}
                    </span>
                    <span
                      className={`rounded-full px-2 py-0.5 text-[11px] font-semibold ${
                        isDone
                          ? 'bg-emerald-100 text-emerald-800'
                          : 'bg-slate-100 text-slate-500'
                      }`}
                    >
                      {isDone ? 'Done' : 'Pending'}
                    </span>
                  </li>
                );
              })}
            </ul>
            {activeDraft ? (
              <p className="mt-3 rounded border border-amber-200 bg-amber-50 px-2.5 py-1.5 text-xs text-amber-900">
                Open Draft: <strong>{activeDraft}</strong> (excluded until
                submitted)
              </p>
            ) : null}
          </div>

          <div className="rounded-xl border border-blue-200 bg-blue-50/50 p-5 shadow-sm">
            <h2 className="text-sm font-bold text-slate-900">
              {state.signedInEmail ? 'Saved history' : 'Keep your work'}
            </h2>
            <p className="mt-1 text-xs text-slate-600">
              {state.signedInEmail
                ? `Signed in as ${state.signedInEmail}. ${unsaved ? 'You have unsaved edits.' : `Up to date (${latest?.id ?? 'saved'}).`}`
                : 'No email required until you decide to save.'}
            </p>

            {feedbackText ? (
              <p
                className={`mt-2 text-xs font-medium ${
                  feedbackTone === 'error'
                    ? 'text-rose-700'
                    : 'text-emerald-700'
                }`}
              >
                {feedbackText}
              </p>
            ) : null}

            {!promptOpen ? (
              <div className="mt-4 space-y-2">
                <Button className="w-full" mix={on('click', onClickSave)}>
                  Save my progress
                </Button>
                {state.signedInEmail ? (
                  <Button
                    variant="outline"
                    className="w-full"
                    mix={on('click', () => go('/prototype/timeline', variant))}
                  >
                    Open Resume timeline
                  </Button>
                ) : null}
              </div>
            ) : (
              <form
                noValidate
                className="mt-4 space-y-3"
                mix={on<HTMLFormElement>('submit', submitEmail)}
              >
                <div>
                  <label
                    htmlFor="save-c-email"
                    className="block text-xs font-medium text-slate-700"
                  >
                    Email address
                  </label>
                  <input
                    id="save-c-email"
                    name="email"
                    type="email"
                    key={suggestedEmail}
                    defaultValue={suggestedEmail}
                    placeholder="you@example.com"
                    className="mt-1 block w-full rounded-md border border-slate-300 bg-white px-2.5 py-2 text-sm shadow-sm"
                  />
                </div>
                {emailError ? <Alert tone="error">{emailError}</Alert> : null}
                {sentNotice ? <Alert tone="tips">{sentNotice}</Alert> : null}
                <div className="flex gap-2">
                  <Button type="submit" className="flex-1 text-sm">
                    Send link
                  </Button>
                  <Button variant="outline" mix={on('click', closePrompt)}>
                    Cancel
                  </Button>
                </div>
              </form>
            )}
          </div>
        </aside>
      </div>
    );
  };
}

// ============================================================================
// RESUME TIMELINE PAGE (/prototype/timeline) — 3 STRUCTURALLY DIFFERENT VARIANTS
// ============================================================================

export function PrototypeTimelinePage(handle: Handle<{ variant: string }>) {
  subscribeStore(handle);

  function continueLatest() {
    const dest = personalHistoryStore.continueEditingLatest();
    if (dest) go(dest, handle.props.variant);
  }

  return () => {
    const variant = handle.props.variant;
    const state = personalHistoryStore.getState();
    const account = personalHistoryStore.getSignedInAccount();

    if (!account || account.timeline.length === 0) {
      return (
        <section className="mx-auto max-w-xl py-16 text-center">
          <PageHeading
            title="Resume timeline"
            subtitle="Sign in with a magic link to view your saved Resume versions."
          />
          <div className="mt-6 flex justify-center gap-3">
            <ButtonLink href={withPrototypeVariant('/', variant)}>
              Back to Homepage
            </ButtonLink>
            <Button
              variant="outline"
              mix={on('click', () => {
                const res =
                  personalHistoryStore.requestSignInMagicLink(
                    'maya@example.com',
                  );
                if (res.ok && res.link) {
                  personalHistoryStore.openMagicLink(res.link.id);
                }
              })}
            >
              Quick sign-in as maya@example.com
            </Button>
          </div>
        </section>
      );
    }

    const versionsDesc = [...account.timeline].reverse();
    const latest = versionsDesc[0];
    if (!latest) return null;
    const selected: ResumeVersion =
      account.timeline.find((v) => v.id === state.selectedVersionId) ?? latest;

    // ------------------------------------------------------------------
    // VARIANT A: Vertical Chronological Feed with left timeline rail
    // ------------------------------------------------------------------
    if (variant === 'A') {
      return (
        <section className="mx-auto max-w-3xl pb-16">
          <div className="mb-8 flex flex-wrap items-end justify-between gap-4">
            <PageHeading
              title="Resume timeline"
              subtitle={`Signed in as ${account.email} · ${account.timeline.length} saved Resume version${account.timeline.length === 1 ? '' : 's'}`}
            />
            <Button mix={on('click', continueLatest)}>
              Continue editing latest version ({latest.id})
            </Button>
          </div>

          <ol className="relative space-y-6 border-l-2 border-slate-200 pl-6">
            {versionsDesc.map((version, idx) => {
              const isLatest = idx === 0;
              const isSelected = version.id === selected.id;
              const sections = completedSections(version.user);
              return (
                <li key={version.id} className="relative">
                  <span
                    className={`absolute top-4 -left-[33px] h-4 w-4 rounded-full border-2 border-white ${
                      isLatest ? 'bg-blue-600' : 'bg-slate-400'
                    }`}
                  />
                  <article
                    className={cardClass(
                      'outlined',
                      `p-5 ${isSelected ? 'border-blue-500 ring-1 ring-blue-200' : ''}`,
                    )}
                  >
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div className="flex items-center gap-2">
                        <h2 className="text-lg font-semibold text-slate-900">
                          {version.id}
                        </h2>
                        <span className="text-sm text-slate-500">
                          {version.savedAt}
                        </span>
                        {isLatest ? (
                          <span className="rounded-full bg-blue-100 px-2.5 py-0.5 text-xs font-semibold text-blue-800">
                            Latest
                          </span>
                        ) : null}
                      </div>
                      <button
                        type="button"
                        className="cursor-pointer text-xs font-medium text-blue-700 underline"
                        mix={on('click', () =>
                          personalHistoryStore.selectVersion(version.id),
                        )}
                      >
                        {isSelected ? 'Viewing details' : 'View sections'}
                      </button>
                    </div>
                    <p className="mt-2 text-sm text-slate-700">
                      {version.description}
                    </p>
                    <div className="mt-3 flex flex-wrap gap-1.5">
                      {ALL_SECTIONS.map((s) => (
                        <span
                          key={s}
                          className={`rounded px-2 py-0.5 text-xs font-medium ${
                            sections.includes(s)
                              ? 'bg-emerald-50 text-emerald-800 ring-1 ring-emerald-200'
                              : 'bg-slate-100 text-slate-400'
                          }`}
                        >
                          {SECTION_LABELS[s]}
                        </span>
                      ))}
                    </div>
                    {isSelected ? (
                      <div className="mt-4 border-t border-slate-200 pt-4 text-xs text-slate-600">
                        <p className="mb-2 font-semibold text-slate-800">
                          Snapshot summary (
                          {isResumeComplete(version.user)
                            ? 'Complete Resume'
                            : 'Incomplete Resume'}
                          ):
                        </p>
                        <p>
                          Contact:{' '}
                          {version.user.info
                            ? `${version.user.info.firstName} ${version.user.info.lastName} (${version.user.info.email})`
                            : 'Not added'}
                        </p>
                        <p>
                          Experience entries:{' '}
                          {version.user.experience?.length ?? 0} · Education
                          entries: {version.user.education?.length ?? 0}
                        </p>
                      </div>
                    ) : null}
                  </article>
                </li>
              );
            })}
          </ol>
        </section>
      );
    }

    // ------------------------------------------------------------------
    // VARIANT B: Two-Pane Master-Detail Workbench with live <Preview />
    // ------------------------------------------------------------------
    if (variant === 'B') {
      const outline = createOutline(selected.user);
      const isViewingLatest = selected.id === latest.id;
      return (
        <section className="mx-auto max-w-6xl pb-16">
          <div className="mb-6 flex flex-wrap items-center justify-between gap-4 border-b border-slate-200 pb-4">
            <div>
              <h1 className="text-3xl font-bold text-slate-900">
                Resume timeline
              </h1>
              <p className="text-sm text-slate-500">{account.email}</p>
            </div>
            <Button mix={on('click', continueLatest)}>
              Continue editing latest
            </Button>
          </div>

          <div className="grid grid-cols-1 gap-6 lg:grid-cols-[19rem_minmax(0,1fr)]">
            <aside className="space-y-2">
              {versionsDesc.map((version, idx) => {
                const isSelected = version.id === selected.id;
                const isLatest = idx === 0;
                return (
                  <button
                    key={version.id}
                    type="button"
                    className={`w-full cursor-pointer rounded-xl border p-3.5 text-left transition-colors ${
                      isSelected
                        ? 'border-blue-600 bg-blue-50/70 shadow-sm'
                        : 'border-slate-200 bg-white hover:border-slate-300'
                    }`}
                    mix={on('click', () =>
                      personalHistoryStore.selectVersion(version.id),
                    )}
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-sm font-semibold text-slate-900">
                        {version.savedAt}
                      </span>
                      {isLatest ? (
                        <span className="rounded bg-blue-600 px-2 py-0.5 text-[10px] font-bold text-white uppercase">
                          Latest
                        </span>
                      ) : null}
                    </div>
                    <p className="mt-1.5 text-xs text-slate-600">
                      {version.description}
                    </p>
                  </button>
                );
              })}
            </aside>

            <div className="space-y-3">
              <div className="flex items-center justify-between rounded-lg border border-slate-200 bg-slate-50 px-4 py-2 text-sm">
                <span className="font-medium text-slate-800">
                  {selected.savedAt}
                </span>
                <span
                  className={`rounded px-2 py-0.5 text-xs font-medium ${
                    isViewingLatest
                      ? 'bg-emerald-100 text-emerald-800'
                      : 'bg-slate-200 text-slate-700'
                  }`}
                >
                  {isViewingLatest ? 'Latest' : 'Earlier version'}
                </span>
              </div>
              <div className={cardClass('outlined', 'bg-white p-8')}>
                <Preview outline={outline} />
              </div>
            </div>
          </div>
        </section>
      );
    }

    // ------------------------------------------------------------------
    // VARIANT C: Focused Latest Hero Card + Horizontal Version Strip
    // ------------------------------------------------------------------
    const latestSections = completedSections(latest.user);
    return (
      <section className="mx-auto max-w-5xl space-y-8 pb-16">
        <div className="rounded-2xl border border-blue-200 bg-gradient-to-br from-blue-50 via-white to-white p-8 shadow-sm">
          <div className="flex flex-wrap items-start justify-between gap-6">
            <div className="space-y-2">
              <span className="inline-block rounded-full bg-blue-100 px-3 py-1 text-xs font-semibold text-blue-800">
                Latest Resume version · {latest.id}
              </span>
              <h1 className="text-3xl font-bold text-slate-900">
                Welcome back, {latest.user.info?.firstName ?? account.email}
              </h1>
              <p className="text-sm text-slate-600">
                Saved {latest.savedAt} — {latest.description}
              </p>
              <div className="flex flex-wrap gap-1.5 pt-2">
                {ALL_SECTIONS.map((s) => (
                  <span
                    key={s}
                    className={`rounded-full px-2.5 py-0.5 text-xs font-medium ${
                      latestSections.includes(s)
                        ? 'bg-emerald-100 text-emerald-800'
                        : 'bg-slate-100 text-slate-500'
                    }`}
                  >
                    {latestSections.includes(s) ? '✓ ' : ''}
                    {SECTION_LABELS[s]}
                  </span>
                ))}
              </div>
            </div>
            <div className="flex flex-col gap-2">
              <Button size="lg" mix={on('click', continueLatest)}>
                Continue editing latest version
              </Button>
              <span className="text-center text-xs text-slate-500">
                {isResumeComplete(latest.user)
                  ? 'Opens Preview so you can revisit Sections or export'
                  : 'Resumes at your next incomplete Section'}
              </span>
            </div>
          </div>
        </div>

        <div className="space-y-3">
          <div className="flex items-baseline justify-between">
            <h2 className="text-lg font-bold text-slate-900">
              Resume timeline ({account.timeline.length} versions)
            </h2>
            <span className="text-xs text-slate-500">
              Newest first · Click a card to inspect
            </span>
          </div>

          <div className="flex gap-4 overflow-x-auto pb-2">
            {versionsDesc.map((version, idx) => {
              const isSelected = version.id === selected.id;
              return (
                <button
                  key={version.id}
                  type="button"
                  className={`min-w-[16rem] max-w-[18rem] shrink-0 cursor-pointer rounded-xl border p-4 text-left ${
                    isSelected
                      ? 'border-blue-600 bg-blue-50/50 shadow-sm'
                      : 'border-slate-200 bg-white hover:border-slate-300'
                  }`}
                  mix={on('click', () =>
                    personalHistoryStore.selectVersion(version.id),
                  )}
                >
                  <div className="flex items-center justify-between">
                    <span className="font-bold text-slate-900">
                      {version.id}
                    </span>
                    <span className="text-xs text-slate-500">
                      {idx === 0 ? 'Latest' : version.savedAt}
                    </span>
                  </div>
                  <p className="mt-1 text-xs text-slate-500">
                    {version.savedAt}
                  </p>
                  <p className="mt-2 text-xs text-slate-700">
                    {version.description}
                  </p>
                  <div className="mt-3 flex flex-wrap gap-1">
                    {version.addedSections.map((s) => (
                      <span
                        key={s}
                        className="rounded bg-emerald-100 px-1.5 py-0.5 text-[11px] font-medium text-emerald-800"
                      >
                        +{SECTION_LABELS[s]}
                      </span>
                    ))}
                    {version.updatedSections.map((s) => (
                      <span
                        key={s}
                        className="rounded bg-blue-100 px-1.5 py-0.5 text-[11px] font-medium text-blue-800"
                      >
                        ~{SECTION_LABELS[s]}
                      </span>
                    ))}
                  </div>
                </button>
              );
            })}
          </div>

          <div className="rounded-xl border border-slate-200 bg-white p-6">
            <h3 className="mb-3 text-sm font-semibold text-slate-800">
              Selected snapshot: {selected.id} ({selected.savedAt})
            </h3>
            <Preview outline={createOutline(selected.user)} />
          </div>
        </div>
      </section>
    );
  };
}
