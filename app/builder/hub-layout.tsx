import type { Handle } from 'remix/component';
import type { RemixNode } from 'remix/component/jsx-runtime';
import {
  currentHrefWithValidatedReturn,
  hrefWithReturn,
  type StepId,
  validatedReturnUrl,
} from '../steps.ts';
import { ButtonLink } from '../ui/button.tsx';
import { cardClass } from '../ui/card.tsx';
import { BuilderLayout, type BuilderPageProps } from './layout.tsx';

export interface HubEntry {
  id: string;
  title: string;
  details?: RemixNode;
}
interface HubLayoutProps extends BuilderPageProps {
  step: StepId;
  title: string;
  idField: string;
  entries: HubEntry[];
  entryPath: string;
  addLabel: string;
}

const actionClass = 'cursor-pointer underline hover:text-blue-700';

export function HubLayout(handle: Handle<HubLayoutProps>) {
  return () => {
    const { idField, entries, entryPath, addLabel, ...layout } = handle.props;
    const { url } = layout;
    const hubHref = currentHrefWithValidatedReturn(url);
    const addHref = validatedReturnUrl(url)
      ? hrefWithReturn(entryPath, hubHref)
      : entryPath;
    return (
      <BuilderLayout
        {...layout}
        beforeForm={entries.map((entry, index) => (
          <article
            key={entry.id}
            className={cardClass('outlined', 'relative mb-4 py-3 pr-10 pl-14')}
          >
            <span className="absolute top-0 left-0 rounded border border-t-0 border-l-0 px-4 py-2">
              {index + 1}
            </span>
            <h2 className="text-2xl text-gray-900">{entry.title}</h2>
            {entry.details}
            <div className="mt-4 flex gap-3">
              <a
                href={hrefWithReturn(entryPath, hubHref, {
                  [idField]: entry.id,
                })}
                aria-label={`Edit ${entry.title}`}
                className={actionClass}
              >
                Edit
              </a>
              <form method="post" action={hubHref}>
                <input type="hidden" name="intent" value="delete" />
                <input type="hidden" name={idField} value={entry.id} />
                <button
                  type="submit"
                  aria-label={`Delete ${entry.title}`}
                  className={actionClass}
                >
                  Delete
                </button>
              </form>
            </div>
          </article>
        ))}
      >
        <ButtonLink href={addHref} variant="add" className="min-h-14 w-full">
          <svg
            aria-hidden="true"
            className="size-6 shrink-0 rounded-full bg-blue-600 text-white"
            viewBox="0 0 24 24"
          >
            <path d="M7 12h10M12 7v10" stroke="currentColor" strokeWidth="2" />
          </svg>
          {addLabel}
        </ButtonLink>
      </BuilderLayout>
    );
  };
}
