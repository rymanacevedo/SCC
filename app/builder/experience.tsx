import { BaseExperienceSchema } from '../../shared/schemas/experience.ts';
import { draftSchemas } from '../../shared/schemas/user.ts';
import { z } from '../../shared/zod.ts';
import { ExperienceEntryPage } from '../pages/experience-entry.tsx';
import { ExperienceSummaryPage } from '../pages/experience-summary.tsx';
import { ExperiencePage } from '../pages/experience.tsx';
import { guardStep, hrefWithReturn, validatedReturnUrl } from '../steps.ts';
import { type Envelope, serializePrompt, type UserStorage } from '../user.ts';
import { createBuilderController, SAVE_ERROR } from './controller.tsx';
import { detailsFormSchema } from './details.ts';
import { ENTRY_CAP_ERRORS, withEntryCap } from './entry-cap.ts';
import {
  checkbox,
  entryFormValues,
  type FormValues,
  isChecked,
} from './form.ts';
import { createEntryHub } from './hub.tsx';

export const EXPERIENCE_CAP_ERROR = ENTRY_CAP_ERRORS.experience;
const experienceHubPath = '/experience-summary';
function findExperience(envelope: Envelope, id: string | null) {
  const draft = envelope.drafts.experience;
  if (!id || draft?.jobId === id) return draft;
  return envelope.user.experience?.find((job) => job.jobId === id);
}
export function experienceControllers(storage: UserStorage) {
  const guard = (envelope: Envelope) => guardStep('experience', envelope.user);
  function prepare(url: URL) {
    const stored = storage.read();
    const id = url.searchParams.get('jobId');
    if (
      !stored.ok ||
      !id ||
      guard(stored.value) ||
      stored.value.drafts.experience?.jobId === id
    )
      return stored;
    return stored.value.user.experience?.some((job) => job.jobId === id)
      ? storage.seedDraft('experience', id)
      : stored;
  }
  const pageProps = {
    saveDraft: (typed: FormValues) => {
      const stored = storage.read();
      if (!stored.ok) return SAVE_ERROR;
      const previous = findExperience(stored.value, String(typed.jobId));
      const draft = draftSchemas.experience.safeParse({
        ...previous,
        ...typed,
        currentlyEmployed: isChecked(typed.currentlyEmployed),
        details:
          typeof typed.details === 'string'
            ? [typed.details]
            : (typed.details ?? previous?.details),
      });
      return draft.success && storage.writeDraft('experience', draft.data).ok
        ? undefined
        : SAVE_ERROR;
    },
  };
  const serializeExperienceDates = z.transform(
    (job: z.infer<typeof BaseExperienceSchema>) => ({
      ...job,
      startDate: job.startDate.toISOString(),
      endDate: job.endDate?.toISOString(),
    }),
  );
  const experienceFormSchema = z.pipe(
    z.extend(BaseExperienceSchema, { currentlyEmployed: checkbox() }),
    serializeExperienceDates,
  );
  const experienceEntrySchema = z.pipe(
    BaseExperienceSchema,
    serializeExperienceDates,
  );
  const capped = <T extends z.ZodMiniType>(
    schema: T,
    envelope: Envelope,
    url: URL,
  ) =>
    withEntryCap(schema, 'experience', envelope, url.searchParams.get('jobId'));
  const experience = createBuilderController({
    route: 'experience',
    schema: (envelope, url) => capped(experienceFormSchema, envelope, url),
    page: ExperiencePage,
    pageProps,
    read: () => storage.read(),
    prepare,
    guard,
    select: (envelope, url) => {
      const id = url.searchParams.get('jobId');
      const entry = findExperience(envelope, id);
      if (id && !entry) return experienceHubPath;
      return entryFormValues(entry ?? { jobId: crypto.randomUUID() });
    },
    write: (job, url, envelope) => {
      const id = url.searchParams.get('jobId');
      if (id && (!findExperience(envelope, id) || job.jobId !== id))
        return { ok: false, error: 'not-found' };
      return storage.writeDraft('experience', {
        ...job,
        details: findExperience(envelope, job.jobId)?.details,
      });
    },
    next: (url, job) =>
      hrefWithReturn('/experience-entry', validatedReturnUrl(url), {
        jobId: job.jobId,
      }),
  });
  const entry = createBuilderController({
    route: 'experience-entry',
    schema: (envelope, url) => capped(detailsFormSchema, envelope, url),
    page: ExperienceEntryPage,
    read: () => storage.read(),
    prepare,
    guard: (envelope, url) => {
      const target = guard(envelope);
      if (target !== undefined) return target;
      const id = url.searchParams.get('jobId');
      if (!id || !findExperience(envelope, id)) return experienceHubPath;
      return undefined;
    },
    select: (envelope, url) => {
      const job = findExperience(envelope, url.searchParams.get('jobId'))!;
      return {
        ...entryFormValues(job),
        jobId: job.jobId!,
        prompt:
          serializePrompt({
            experience: [
              job as NonNullable<typeof envelope.user.experience>[number],
            ],
          }) ?? '',
      };
    },
    pageProps,
    write: (typed, url, envelope) => {
      const id = url.searchParams.get('jobId');
      const job = findExperience(envelope, id);
      if (!job || typed.jobId !== id) return { ok: false, error: 'not-found' };
      const parsed = experienceEntrySchema.safeParse({
        ...job,
        details: typed.details,
      });
      return parsed.success
        ? storage.writeEntry('experience', parsed.data)
        : { ok: false, error: 'validation' };
    },
    next: experienceHubPath,
  });
  const hub = createEntryHub(
    storage,
    'experience',
    'experience-summary',
    'jobId',
    ExperienceSummaryPage,
  );
  return [experience, entry, hub];
}
