import { type Handle, on } from 'remix/component';
import type { SummaryRequest } from '../../shared/schemas/generation.ts';
import { createSummaries } from '../api.ts';
import {
  BuilderField,
  BuilderLayout,
  type BuilderPageProps,
} from '../builder/layout.tsx';
import { SuggestionPanel } from '../builder/suggestion-list.tsx';
import { loadSuggestions } from '../builder/suggestions.ts';
import { Alert } from '../ui/alert.tsx';
import { cardClass } from '../ui/card.tsx';

export function SummaryPage(handle: Handle<BuilderPageProps>) {
  let textarea: HTMLTextAreaElement | undefined;
  const suggestions = loadSuggestions(
    handle,
    (signal, previous: SummaryRequest['previous']) =>
      handle.props.prompt
        ? createSummaries({ prompt: handle.props.prompt, previous }, signal)
        : Promise.resolve({ ok: false, error: 'validation' }),
  );
  return () => (
    <BuilderLayout
      {...handle.props}
      step="summary"
      title="Create Your Professional Summary"
      subtitle="Give employers a quick picture of what you do and how you help."
      suggestions={
        <SuggestionPanel
          title="Example Summaries"
          onRegenerate={() => suggestions.regenerate()}
          suggestions={suggestions}
        >
          <div className="space-y-4">
            {suggestions.value?.map((suggestion) => (
              <button
                key={`${suggestion.title}:${suggestion.text}`}
                type="button"
                data-suggestion-pick
                className={cardClass(
                  'outlined',
                  'block w-full cursor-pointer text-left transition-colors hover:bg-gray-100',
                )}
                mix={on('click', () => {
                  if (textarea) {
                    textarea.value = suggestion.text;
                    textarea.focus();
                  }
                })}
              >
                <h3 className="mb-2 text-base text-gray-900">
                  {suggestion.title}
                </h3>
                <p className="text-sm text-gray-600">{suggestion.text}</p>
              </button>
            ))}
          </div>
        </SuggestionPanel>
      }
    >
      <div>
        <BuilderField
          name="summary"
          label="Professional Summary"
          textarea
          placeholder="Describe your role and what you do well..."
          capture={(node) => {
            textarea = node;
          }}
          values={handle.props.values}
          errors={handle.props.errors}
        />
        <p className="mt-2 text-sm text-gray-600">
          Aim for one or two short sentences.
        </p>
      </div>
      <Alert tone="tips" title="Writing Tips">
        <ul className="space-y-2">
          <li>Highlight strengths you can use in different jobs.</li>
          <li>Show how you use those strengths to help others.</li>
          <li>Keep it to two or three concise sentences.</li>
          <li>Save detailed duties for your experience section.</li>
        </ul>
      </Alert>
    </BuilderLayout>
  );
}
