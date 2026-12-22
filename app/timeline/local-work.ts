import { submittedSections } from '../../shared/resumeDiff.ts';
import {
  type Envelope,
  type User,
  type UserStorage,
  userStorage,
} from '../user.ts';

export const BUILDER_FORM = 'form[data-builder-form]';

export interface LocalWork {
  resume: User;
  hasDrafts: boolean;
  unsentEdits: boolean;
}

type Page = Pick<
  Document,
  'querySelector' | 'querySelectorAll' | 'addEventListener'
>;

export interface FormEditsOptions {
  page?: () => Page;
  navigation?: () => EventTarget | undefined;
}

const TOUCHES = ['pointerdown', 'keydown', 'focusin'] as const;

export function createFormEdits({
  page = () => document,
  navigation = () => (window as { navigation?: EventTarget }).navigation,
}: FormEditsOptions = {}) {
  let untouched: string | undefined;
  let stopListening: (() => void) | undefined;

  function forms() {
    return JSON.stringify(
      [...page().querySelectorAll<HTMLFormElement>(BUILDER_FORM)].map((form) =>
        [...new FormData(form)].map(([name, value]) => [
          name,
          typeof value === 'string' ? value : value.name,
        ]),
      ),
    );
  }

  const touch = () => {
    untouched ??= forms();
  };
  const forget = () => {
    untouched = undefined;
  };

  return {
    start() {
      if (stopListening) return;
      const controller = new AbortController();
      const { signal } = controller;
      for (const type of TOUCHES)
        page().addEventListener(type, touch, { signal, capture: true });
      navigation()?.addEventListener('navigatesuccess', forget, { signal });
      stopListening = () => controller.abort();
    },
    stop() {
      stopListening?.();
      stopListening = undefined;
      forget();
    },
    forget,
    unsent() {
      return (
        page().querySelector(`${BUILDER_FORM} [aria-invalid="true"]`) !==
          null ||
        (untouched !== undefined && untouched !== forms())
      );
    },
  };
}

export type FormEdits = ReturnType<typeof createFormEdits>;
export const formEdits = createFormEdits();

export const localWork = (
  { user, drafts }: Envelope,
  unsentEdits: boolean,
): LocalWork => ({
  resume: user,
  hasDrafts: Object.keys(drafts).length > 0,
  unsentEdits,
});

export function readLocalWork(
  storage: Pick<UserStorage, 'read'> = userStorage,
  edits: Pick<FormEdits, 'unsent'> = formEdits,
): LocalWork {
  const stored = storage.read();
  const unsentEdits = edits.unsent();
  return stored.ok
    ? localWork(stored.value, unsentEdits)
    : { resume: {}, hasDrafts: false, unsentEdits };
}

export const hasUnsavedWork = (work: LocalWork, saved: boolean) =>
  work.hasDrafts ||
  work.unsentEdits ||
  (!saved && submittedSections(work.resume).length > 0);
