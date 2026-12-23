import { type Handle, on, ref } from 'remix/component';
import type { RemixNode } from 'remix/component/jsx-runtime';
import { Button } from '../ui/button.tsx';
import { classes } from '../ui/classes.ts';
import { controlClass } from '../ui/field.tsx';
import { Spinner } from '../ui/spinner.tsx';
import {
  canRetrySuggestions,
  SUGGESTION_FAILURE_MESSAGES,
  type Suggestions,
} from './suggestions.ts';

interface SuggestionPanelProps {
  title: string;
  suggestions: Pick<
    Suggestions<unknown>,
    'state' | 'failure' | 'retry' | 'value'
  >;
  onRegenerate?: () => void;
  children?: RemixNode;
}

export function SuggestionPanel(handle: Handle<SuggestionPanelProps>) {
  return () => {
    const { title, suggestions, children, onRegenerate } = handle.props;
    const { state, failure, value } = suggestions;
    const loaded = value !== undefined;
    const pending = state === 'loading' || state === 'idle';
    return (
      <div>
        <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
          <h2 className="text-base text-gray-900">{title}</h2>
          {onRegenerate && loaded && !failure ? (
            <Button
              variant="outline"
              className="gap-2"
              disabled={pending}
              mix={on('click', onRegenerate)}
            >
              {pending ? (
                <Spinner inline label="Regenerating…" />
              ) : (
                <>
                  <svg
                    aria-hidden="true"
                    className="h-4 w-4"
                    viewBox="0 0 24 24"
                    fill="none"
                    stroke="currentColor"
                    strokeWidth={2}
                    strokeLinecap="round"
                    strokeLinejoin="round"
                  >
                    <path d="M21 3v6h-6M3 21v-6h6M3 9a9 9 0 0 1 15-3l3 3M21 15a9 9 0 0 1-15 3l-3-3" />
                  </svg>
                  Regenerate
                </>
              )}
            </Button>
          ) : null}
        </div>
        {pending && !loaded ? (
          <Spinner label="Loading Suggestions…" className="h-80 items-start" />
        ) : null}
        {failure ? (
          <div className="mb-3 space-y-3 rounded-md border p-4">
            <p role="status" className="text-sm text-gray-600">
              {SUGGESTION_FAILURE_MESSAGES[failure]}
              {loaded
                ? ' Your previous suggestions are still available.'
                : null}
            </p>
            {canRetrySuggestions(failure) ? (
              <Button
                variant="outline"
                mix={on('click', () => suggestions.retry())}
              >
                Retry
              </Button>
            ) : null}
          </div>
        ) : null}
        {loaded ? children : null}
      </div>
    );
  };
}

export interface SuggestionGroup {
  title: string;
  items: readonly string[];
  pick: (text: string) => void;
}

interface SuggestionGroupsProps {
  groups: readonly SuggestionGroup[];
  disabled: (text: string) => boolean;
}

export function SuggestionGroups(handle: Handle<SuggestionGroupsProps>) {
  return () => {
    const { groups, disabled } = handle.props;
    return (
      <div className="space-y-2 rounded-md border p-4">
        {groups.map((group) => (
          <div key={group.title} className="space-y-2">
            <h3 className="mb-3 text-sm text-gray-900">{group.title}</h3>
            {Array.from(new Set(group.items)).map((text) => (
              <button
                key={text}
                type="button"
                data-suggestion-pick
                disabled={disabled(text)}
                className="block w-full cursor-pointer rounded-md border px-4 py-2 text-left text-sm text-gray-800 transition-colors hover:bg-gray-200 disabled:cursor-not-allowed disabled:opacity-50 disabled:hover:bg-transparent"
                mix={on('click', () => group.pick(text))}
              >
                + {text}
              </button>
            ))}
          </div>
        ))}
      </div>
    );
  };
}

interface PickedBoxProps {
  title: string;
  note?: string;
  emptyText: string;
  empty: boolean;
  className?: string;
  children?: RemixNode;
}

export function PickedBox(handle: Handle<PickedBoxProps>) {
  return () => {
    const { title, note, emptyText, empty, className, children } = handle.props;
    return (
      <div>
        <h2 className="mb-2 text-sm font-medium text-gray-900">{title}</h2>
        {note ? <p className="mb-3 text-sm text-gray-600">{note}</p> : null}
        <div className={classes('rounded-md border p-4 shadow-sm', className)}>
          {empty ? <p className="text-sm text-gray-500">{emptyText}</p> : null}
          {children}
        </div>
      </div>
    );
  };
}

interface ManualEntryProps {
  id: string;
  name: string;
  label: string;
  placeholder: string;
  onAdd: (text: string) => boolean;
  invalid?: boolean;
  describedBy?: string;
}

export function ManualEntry(handle: Handle<ManualEntryProps>) {
  let input: HTMLInputElement | undefined;
  return () => {
    const { id, name, label, placeholder, invalid, describedBy } = handle.props;
    return (
      <div>
        <label htmlFor={id} className="sr-only">
          {label}
        </label>
        <input
          id={id}
          name={name}
          type="text"
          placeholder={placeholder}
          aria-invalid={invalid ? 'true' : undefined}
          aria-describedby={describedBy}
          className={controlClass('input', Boolean(invalid))}
          mix={[
            ref((node) => {
              input = node;
            }),
            on('keydown', (event) => {
              if (event.key !== 'Enter' || !input) return;
              event.preventDefault();
              const text = input.value.trim();
              if (text && handle.props.onAdd(text)) input.value = '';
            }),
          ]}
        />
      </div>
    );
  };
}

export function LimitNotice(handle: Handle<{ max: number; noun: string }>) {
  return () => (
    <p role="status" className="text-sm text-yellow-700">
      You've added the maximum of {handle.props.max} {handle.props.noun}. Remove
      one to add another.
    </p>
  );
}
