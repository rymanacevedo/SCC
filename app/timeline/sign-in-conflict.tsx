import { type Handle, on } from 'remix/component';
import { submittedSections } from '../../shared/resumeDiff.ts';
import type { ResumeVersion } from '../../shared/schemas/timeline.ts';
import { resumeLimitErrors } from '../builder/entry-cap.ts';
import { Alert } from '../ui/alert.tsx';
import { Button } from '../ui/button.tsx';
import type { LocalWork } from './local-work.ts';
import { SavedAt } from './saved-at.tsx';

export interface SignInConflict {
  latest: ResumeVersion | null;
  local: LocalWork;
  saveId: string;
  confirming: boolean;
}

export const canSaveLocal = (local: LocalWork) =>
  submittedSections(local.resume).length > 0 &&
  resumeLimitErrors(local.resume).length === 0;

function LimitAlerts(handle: Handle<{ local: LocalWork }>) {
  return () =>
    resumeLimitErrors(handle.props.local.resume).map((limit) => (
      <Alert key={limit} tone="error">
        {limit}
      </Alert>
    ));
}

export interface SignInNewOwnerViewProps {
  conflict: SignInConflict;
  titleId: string;
  pending: boolean;
  error: string;
  onKeepAsNew: () => void;
  onCancel: () => void;
}

export function SignInNewOwnerView(handle: Handle<SignInNewOwnerViewProps>) {
  return () => {
    const { conflict, titleId, pending, error, onKeepAsNew, onCancel } =
      handle.props;
    return (
      <div data-sign-in-new className="space-y-4" aria-busy={pending}>
        <h2 id={titleId} className="text-xl font-semibold">
          No saved resume for this email yet
        </h2>
        <p className="text-sm text-slate-600">
          This tab has a resume that is not saved. Nothing has been saved yet.
          Choose whether to save it under this email.
        </p>
        {error ? <Alert tone="error">{error}</Alert> : null}
        <LimitAlerts local={conflict.local} />
        <div className="flex flex-col gap-3">
          {canSaveLocal(conflict.local) ? (
            <Button
              variant="dark"
              disabled={pending}
              mix={on('click', onKeepAsNew)}
            >
              Save this resume under this email
            </Button>
          ) : null}
          <Button
            variant="outline"
            disabled={pending}
            mix={on('click', onCancel)}
          >
            Keep working here without saving
          </Button>
        </div>
      </div>
    );
  };
}

export interface SignInConflictViewProps {
  conflict: SignInConflict & { latest: ResumeVersion };
  titleId: string;
  pending: boolean;
  error: string;
  onConfirm: (confirming: boolean) => void;
  onUseSaved: () => void;
  onSaveLocal: () => void;
  onCancel: () => void;
}

export function SignInConflictView(handle: Handle<SignInConflictViewProps>) {
  return () => {
    const {
      conflict,
      titleId,
      pending,
      error,
      onConfirm,
      onUseSaved,
      onSaveLocal,
      onCancel,
    } = handle.props;
    const { latest } = conflict;
    return (
      <div data-sign-in-conflict className="space-y-4" aria-busy={pending}>
        <h2 id={titleId} className="text-xl font-semibold">
          You already have a saved resume
        </h2>
        <p className="text-sm text-slate-600">
          Saved <SavedAt createdAt={latest.createdAt} /> · {latest.description}
        </p>
        <p className="text-sm text-slate-600">
          {conflict.confirming
            ? 'This replaces the resume in this tab. Work here that is not saved will be lost.'
            : 'Nothing has changed yet. Choose which resume to keep working on.'}
        </p>
        {error ? <Alert tone="error">{error}</Alert> : null}
        {conflict.confirming ? null : <LimitAlerts local={conflict.local} />}
        {conflict.confirming ? (
          <div className="flex flex-wrap justify-end gap-3">
            <Button
              variant="outline"
              disabled={pending}
              mix={on('click', () => onConfirm(false))}
            >
              Back
            </Button>
            <Button
              variant="dark"
              disabled={pending}
              mix={on('click', onUseSaved)}
            >
              Replace the resume in this tab
            </Button>
          </div>
        ) : (
          <div className="flex flex-col gap-3">
            {canSaveLocal(conflict.local) ? (
              <Button
                variant="dark"
                disabled={pending}
                mix={on('click', onSaveLocal)}
              >
                Save this resume as my latest version
              </Button>
            ) : null}
            <Button
              variant="outline"
              disabled={pending}
              mix={on('click', () => onConfirm(true))}
            >
              Use my saved resume
            </Button>
            <Button
              variant="outline"
              disabled={pending}
              mix={on('click', onCancel)}
            >
              Keep working here
            </Button>
          </div>
        )}
      </div>
    );
  };
}
