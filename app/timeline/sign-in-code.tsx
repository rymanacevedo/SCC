import { type Handle, on, ref } from 'remix/component';
import type { RemixNode } from 'remix/component/jsx-runtime';
import { Alert } from '../ui/alert.tsx';
import { Button } from '../ui/button.tsx';

export interface SignInCodeViewProps {
  titleId: string;
  inputId: string;
  email: string | undefined;
  pending: boolean;
  codeSpent: boolean;
  wait: number;
  error: string;
  check: RemixNode;
  onCodeInputRef: (node: HTMLInputElement) => void;
  onSubmit: (event: Event) => void;
  onCancel: () => void;
  onResend: () => void;
}

export function SignInCodeView(handle: Handle<SignInCodeViewProps>) {
  return () => {
    const {
      titleId,
      inputId,
      email,
      pending,
      codeSpent,
      wait,
      error,
      check,
      onCodeInputRef,
      onSubmit,
      onCancel,
      onResend,
    } = handle.props;
    return (
      <div className="space-y-4">
        <h2 id={titleId} className="text-xl font-semibold">
          Enter your code
        </h2>
        <p className="text-sm text-slate-600">
          We sent a 6-digit code to {email}. It expires in 15 minutes.
        </p>
        <form
          noValidate
          className="space-y-4"
          aria-busy={pending}
          mix={on<HTMLFormElement>('submit', onSubmit)}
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
            mix={ref(onCodeInputRef)}
          />
          {error ? <Alert tone="error">{error}</Alert> : null}
          {check}
          <div className="flex flex-wrap justify-end gap-3">
            <Button variant="outline" mix={on('click', onCancel)}>
              Cancel
            </Button>
            <Button
              variant="outline"
              disabled={pending || wait > 0}
              mix={on('click', onResend)}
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
  };
}
