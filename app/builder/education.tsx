import {
  BaseEducationSchema,
  EducationLevelSchema,
} from '../../shared/schemas/education.ts';
import { z } from '../../shared/zod.ts';
import { findEducationEntry, normalizeEducationEntry } from '../education.ts';
import { EducationSummaryPage } from '../pages/education-summary.tsx';
import {
  EDUCATION_NONE_OPTION,
  EducationEntryPage,
  EducationLevelPage,
  EducationPage,
} from '../pages/education.tsx';
import { guardStep, hrefWithReturn, validatedReturnUrl } from '../steps.ts';
import type { Envelope, UserStorage } from '../user.ts';
import { createBuilderController, SAVE_ERROR } from './controller.tsx';
import { ENTRY_CAP_ERRORS, withEntryCap } from './entry-cap.ts';
import { entryFormValues, type FormValues, isChecked } from './form.ts';
import { createEntryHub } from './hub.tsx';

export const EDUCATION_CAP_ERROR = ENTRY_CAP_ERRORS.education;
function findEducation(envelope: Envelope, url: URL) {
  return findEducationEntry(
    envelope.user,
    envelope.drafts,
    url.searchParams.get('educationId'),
  );
}
export function educationControllers(storage: UserStorage) {
  const guard = (envelope: Envelope, url: URL) => {
    const target = guardStep('education-level', envelope.user);
    if (target) return target;
    if (url.searchParams.has('educationId') && !findEducation(envelope, url))
      return '/education-summary';
  };
  const prepare = (url: URL) => {
    const stored = storage.read();
    const id = url.searchParams.get('educationId');
    if (
      !stored.ok ||
      !id ||
      guard(stored.value, url) ||
      stored.value.drafts.education?.educationId === id
    )
      return stored;
    return storage.seedDraft('education', id);
  };
  const pageProps = {
    saveDraft: (typed: FormValues) => {
      const stored = storage.read();
      if (!stored.ok) return SAVE_ERROR;
      const previous = stored.value.drafts.education;
      if (!previous?.educationId || typed.educationId !== previous.educationId)
        return SAVE_ERROR;
      const saved = storage.writeDraft('education', {
        ...previous,
        ...typed,
        currentlyEnrolled:
          'graduationDate' in typed
            ? isChecked(typed.currentlyEnrolled)
            : previous.currentlyEnrolled,
      });
      return saved.ok ? undefined : SAVE_ERROR;
    },
  };
  const next = (path: string, url: URL, id: string) =>
    hrefWithReturn(path, validatedReturnUrl(url), { educationId: id });
  const level = createBuilderController({
    route: 'education-level',
    schema: (envelope, url) => {
      const entry = findEducation(envelope, url);
      const canSkip = (envelope.user.education?.length ?? 0) === 0;
      return z.pipe(
        z
          .object({
            educationLevel: z.union([
              z.literal(EDUCATION_NONE_OPTION),
              EducationLevelSchema,
            ]),
          })
          .check(
            z.superRefine((typed, ctx) => {
              if (typed.educationLevel === EDUCATION_NONE_OPTION && !canSkip)
                ctx.addIssue({
                  code: 'custom',
                  path: ['educationLevel'],
                  message:
                    'Remove your saved education entries before choosing None / N/A.',
                });
            }),
          ),
        z.transform((typed) =>
          typed.educationLevel === EDUCATION_NONE_OPTION
            ? { skip: true as const }
            : {
                ...entry,
                educationLevel: typed.educationLevel,
                educationId: entry?.educationId ?? crypto.randomUUID(),
              },
        ),
      );
    },
    page: EducationLevelPage,
    read: storage.read,
    prepare,
    guard,
    select: (envelope, url) =>
      entryFormValues(findEducation(envelope, url) ?? {}),
    write: (typed) => {
      if ('skip' in typed) {
        const cleared = storage.clearDrafts('education');
        if (!cleared.ok) return cleared;
        return storage.write('education', []);
      }
      return storage.writeDraft('education', typed);
    },
    next: (url, typed) =>
      'skip' in typed
        ? (validatedReturnUrl(url) ?? '/skills')
        : next('/education', url, typed.educationId),
  });
  const draftGuard = (envelope: Envelope, url: URL) => {
    const target = guard(envelope, url);
    if (target) return target;
    const entry = findEducation(envelope, url);
    if (!entry?.educationLevel || !entry.educationId) return '/education-level';
  };
  const withEducationCap = <T extends z.ZodMiniType>(
    schema: T,
    envelope: Envelope,
    url: URL,
  ) =>
    withEntryCap(
      schema,
      'education',
      envelope,
      findEducation(envelope, url)?.educationId,
    );
  const education = createBuilderController({
    route: 'education',
    schema: (envelope, url) => {
      const entry = findEducation(envelope, url)!;
      return withEducationCap(
        z.pipe(
          z.object({ schoolName: BaseEducationSchema.shape.schoolName }),
          z.transform((typed) => ({
            ...entry,
            ...typed,
            educationId: entry.educationId!,
          })),
        ),
        envelope,
        url,
      );
    },
    page: EducationPage,
    read: storage.read,
    prepare,
    guard: draftGuard,
    pageProps,
    select: (envelope, url) => entryFormValues(findEducation(envelope, url)!),
    write: (typed) => storage.writeDraft('education', typed),
    next: (url, typed) => next('/education-entry', url, typed.educationId),
  });
  const entry = createBuilderController({
    route: 'education-entry',
    schema: (envelope, url) =>
      withEducationCap(
        z.pipe(
          z.transform((typed: unknown): unknown =>
            normalizeEducationEntry({
              ...findEducation(envelope, url),
              ...(typed as object),
              currentlyEnrolled: isChecked(
                (typed as FormValues).currentlyEnrolled,
              ),
            }),
          ),
          BaseEducationSchema.check(
            z.superRefine((value, ctx) => {
              if (!value.degree.trim())
                ctx.addIssue({
                  code: 'custom',
                  path: ['degree'],
                  message: 'Degree is required.',
                });
              if (
                value.educationLevel !== 'Certificate' &&
                !value.location.trim()
              )
                ctx.addIssue({
                  code: 'custom',
                  path: ['location'],
                  message: 'Location is required.',
                });
            }),
          ),
        ),
        envelope,
        url,
      ),
    page: EducationEntryPage,
    read: storage.read,
    prepare,
    guard: (envelope, url) => {
      const target = draftGuard(envelope, url);
      if (target) return target;
      const entry = findEducation(envelope, url)!;
      if (!entry.schoolName) return next('/education', url, entry.educationId!);
    },
    pageProps,
    select: (envelope, url) => entryFormValues(findEducation(envelope, url)!),
    write: (typed, url, envelope) =>
      storage.writeEntry('education', {
        ...typed,
        educationId: findEducation(envelope, url)!.educationId!,
      }),
    next: '/education-summary',
  });
  return [
    level,
    education,
    entry,
    createEntryHub(
      storage,
      'education',
      'education-summary',
      'educationId',
      EducationSummaryPage,
    ),
  ];
}
