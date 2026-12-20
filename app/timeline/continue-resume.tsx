import { type Handle, navigate as navigateTo, on } from 'remix/component';
import { signInEmailSchema } from '../../shared/schemas/timeline.ts';
import { stepPath } from '../steps.ts';
import { Alert } from '../ui/alert.tsx';
import { Button, ButtonLink } from '../ui/button.tsx';
import { userStorage } from '../user.ts';
import { TIMELINE_PAGE } from './paths.ts';
import { createSignIn, EMAIL_INVALID } from './sign-in.tsx';
import { syncStorage } from './sync-state.ts';

export interface ContinueResumeProps {
  navigate?: (path: string) => Promise<void>;
}

// The returning owner's door on the homepage: a Sign-in email, then the same
// Verification code popup as Save my progress. Whether the email owns a Resume
// timeline is only shown once its code is verified.
export function ContinueResume(handle: Handle<ContinueResumeProps>) {
  let pending = false;
  let emailError = '';
  let noHistory = false;

  const render = () => (handle.signal.aborted ? undefined : handle.update());

  const signIn = createSignIn(handle, async (result) => {
    if (result.kind === 'new') noHistory = true;
    else await (handle.props.navigate ?? navigateTo)(TIMELINE_PAGE);
  });

  async function submitEmail(event: Event) {
    event.preventDefault();
    if (pending) return;
    const form = event.currentTarget as HTMLFormElement;
    const parsed = signInEmailSchema.safeParse(new FormData(form).get('email'));
    if (!parsed.success) {
      emailError = EMAIL_INVALID;
      await render();
      return;
    }
    pending = true;
    emailError = '';
    await render();
    const stored = userStorage.read();
    emailError =
      (await signIn.request(parsed.data, {
        resume: stored.ok ? stored.value.user : {},
        hasDrafts: stored.ok && Object.keys(stored.value.drafts).length > 0,
      })) ?? '';
    pending = false;
    await render();
  }

  function content() {
    if (noHistory)
      return (
        <div className="mt-6 space-y-4">
          <p className="text-sm text-slate-700">
            No saved resume for this email yet.
          </p>
          <ButtonLink href={stepPath('info')} className="w-full">
            Start my resume
          </ButtonLink>
        </div>
      );
    if (syncStorage.signedIn())
      return (
        <div className="mt-6">
          <ButtonLink href={TIMELINE_PAGE} variant="dark" className="w-full">
            Open Resume timeline
          </ButtonLink>
        </div>
      );
    const emailId = `${handle.id}-email`;
    return (
      <form
        noValidate
        data-continue-email
        className="mt-6 space-y-4"
        aria-busy={pending}
        mix={on<HTMLFormElement>('submit', submitEmail)}
      >
        <div>
          <label
            htmlFor={emailId}
            className="block text-sm font-medium text-slate-700"
          >
            Email
          </label>
          <input
            id={emailId}
            name="email"
            type="email"
            autocomplete="email"
            placeholder="you@example.com"
            className="mt-1 block w-full rounded-md border border-slate-300 px-3 py-2.5 text-base shadow-sm"
          />
        </div>
        {emailError ? <Alert tone="error">{emailError}</Alert> : null}
        {signIn.check()}
        <Button
          type="submit"
          variant="dark"
          className="w-full"
          disabled={pending}
        >
          {pending ? 'Sending…' : 'Send code'}
        </Button>
      </form>
    );
  }

  return () => (
    <div>
      {content()}
      {signIn.popup()}
    </div>
  );
}
