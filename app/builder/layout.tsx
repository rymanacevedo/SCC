import { type Handle, on, ref } from 'remix/component';
import type { RemixNode } from 'remix/component/jsx-runtime';
import type { FieldErrors } from '../../shared/fieldErrors.ts';
import { builderNav, type StepId, steps } from '../steps.ts';
import { SaveDock, SAVE_DOCK_CLEARANCE_CLASS } from '../timeline/save-dock.tsx';
import { Alert } from '../ui/alert.tsx';
import { Button, ButtonLink } from '../ui/button.tsx';
import { classes } from '../ui/classes.ts';
import { Field, type FieldConfig } from '../ui/field.tsx';
import { PageHeading } from '../ui/heading.tsx';
import type { User } from '../user.ts';
import { type FormValues, formPending } from './form.ts';
export interface BuilderPageProps {
  url: URL;
  values: FormValues;
  errors?: FieldErrors;
  prompt?: string;
  saveDraft?: (values: FormValues) => string | undefined;
  user: User;
}
interface LayoutProps extends BuilderPageProps {
  step: StepId;
  title: string;
  subtitle?: string;
  children: RemixNode;
  suggestions?: RemixNode;
  suggestionsOnLeft?: boolean;
  beforeForm?: RemixNode;
  hideSubmit?: boolean;
}
export function BuilderLayout(handle: Handle<LayoutProps>) {
  const pending = formPending(handle);
  let form: HTMLFormElement | undefined;
  let focusedErrors: FieldErrors | undefined;
  return () => {
    const { step, title, subtitle, url, errors, children, suggestions } =
      handle.props;
    if (errors && errors !== focusedErrors) {
      focusedErrors = errors;
      handle.queueTask(() => {
        requestAnimationFrame(() => {
          if (!handle.signal.aborted)
            form?.querySelector<HTMLElement>('[aria-invalid="true"]')?.focus();
        });
      });
    }
    const nav = builderNav(step, url, handle.props.user);
    let submitLabel = 'Next Step';
    if (step === 'finish-up') submitLabel = 'Preview Resume';
    else if (step.endsWith('-summary')) {
      const section = steps.find(({ path }) => path === nav.next)?.section;
      submitLabel = section
        ? `Continue to ${section[0].toUpperCase()}${section.slice(1)}`
        : 'Continue';
    }
    if (pending.pending) {
      submitLabel = 'Saving…';
    } else if (nav.returnUrl) {
      submitLabel = 'Resubmit';
    }
    return (
      <section
        className={classes('mx-auto max-w-4xl', SAVE_DOCK_CLEARANCE_CLASS)}
      >
        <PageHeading title={title} subtitle={subtitle} />
        {handle.props.beforeForm}
        <div
          className={
            suggestions ? 'grid grid-cols-1 gap-8 md:grid-cols-2' : undefined
          }
        >
          <form
            method="post"
            action={`${url.pathname}${url.search}`}
            data-rmx-history="push"
            data-rmx-reset-scroll="false"
            noValidate
            data-builder-form
            className="space-y-6"
            aria-busy={pending.pending}
            mix={[
              ref((node) => {
                form = node;
              }),
              on('submit', (event) => pending.submit(event)),
            ]}
          >
            {children}
            {errors?._form?.map((message) => (
              <Alert tone="error">{message}</Alert>
            ))}
            <nav className="flex items-center justify-between gap-4 pt-4">
              <ButtonLink
                href={nav.returnUrl ?? nav.previous}
                variant="secondary"
              >
                {nav.returnUrl ? 'Back without submitting' : 'Previous'}
              </ButtonLink>
              {handle.props.hideSubmit ? null : (
                <Button
                  type="submit"
                  disabled={pending.pending}
                  className="ml-auto"
                >
                  {submitLabel}
                </Button>
              )}
            </nav>
          </form>
          {suggestions ? (
            <aside
              aria-label="Suggestions"
              className={
                handle.props.suggestionsOnLeft ? 'md:order-first' : undefined
              }
              style={{ minHeight: '24rem' }}
            >
              {suggestions}
            </aside>
          ) : null}
        </div>
        <SaveDock user={handle.props.user} />
      </section>
    );
  };
}
type FieldProps = FieldConfig & {
  values: FormValues;
  errors?: FieldErrors;
};
export function BuilderField(handle: Handle<FieldProps>) {
  return () => {
    const { name, values, errors, ...field } = handle.props;
    const value = values[name];
    return (
      <Field
        {...field}
        name={name}
        value={typeof value === 'string' ? value : ''}
        errors={errors?.[name]}
      />
    );
  };
}
