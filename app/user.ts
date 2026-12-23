import { sanitizeErrorTelemetry } from '../shared/errorReporting.ts';
import { NO_ASSETS } from '../shared/reportAssets.ts';
import type { Result } from '../shared/result.ts';
import { USER_LIMITS } from '../shared/schemas/limits.ts';
import {
  type Drafts,
  draftSchemas,
  entrySchemas,
  uncappedSectionSchemas,
  type Section,
  sectionSchemas,
  type User,
  UserSchema,
} from '../shared/schemas/user.ts';
import { z } from '../shared/zod.ts';
import { reportError } from './api.ts';
import { clearJobSearch, clearOrphanedJobSearch } from './jobs/tab-storage.ts';
import { clearCompletionTimer } from './resume/completion-timer.ts';
import { clearResumeIdentifier } from './visitor.ts';

export type { Drafts, Section, User } from '../shared/schemas/user.ts';
export const STORAGE_KEY = 'scc:user';
export const BACKUP_KEY = 'scc:user:backup';
export const STORAGE_VERSION = 1;
export interface Envelope {
  version: number;
  timestamp: string;
  user: User;
  drafts: Drafts;
}
const envelopeSchema = z.object({
  version: z.int(),
  timestamp: z.iso.datetime(),
  user: z.record(z.string(), z.unknown()),
  drafts: z.record(z.string(), z.unknown()),
});
const createEnvelope = (): Envelope => ({
  version: STORAGE_VERSION,
  timestamp: new Date().toISOString(),
  user: {},
  drafts: {},
});

type StoredEntry =
  | NonNullable<User['experience']>[number]
  | NonNullable<User['education']>[number];

export function entryId(entry: StoredEntry): string {
  return 'jobId' in entry ? entry.jobId : entry.educationId;
}

export function createUserStorage(
  storage: () => Storage = () => window.sessionStorage,
  telemetry: (message: string) => void = (message) => {
    queueMicrotask(() => {
      void reportError(
        sanitizeErrorTelemetry(
          {
            message,
            timestamp: new Date().toISOString(),
            url: window.location.href,
          },
          { knownAssets: NO_ASSETS },
        ),
      );
    });
  },
) {
  function save(envelope: Envelope): Result<Envelope> {
    try {
      const saved = {
        ...envelope,
        version: STORAGE_VERSION,
        timestamp: new Date().toISOString(),
      };
      storage().setItem(STORAGE_KEY, JSON.stringify(saved));
      return { ok: true, value: saved };
    } catch {
      return { ok: false, error: 'storage' };
    }
  }
  function read(): Result<Envelope> {
    try {
      const raw = storage().getItem(STORAGE_KEY);
      if (raw === null) {
        clearOrphanedJobSearch(storage);
        return { ok: true, value: createEnvelope() };
      }
      let parsed: z.infer<typeof envelopeSchema>;
      try {
        parsed = envelopeSchema.parse(JSON.parse(raw));
      } catch {
        storage().setItem(BACKUP_KEY, raw);
        const result = save(createEnvelope());
        if (result.ok) {
          clearJobSearch(storage);
          telemetry(
            'Stored envelope could not be parsed; started a fresh User.',
          );
        }
        return result;
      }
      const value = createEnvelope();
      value.timestamp = parsed.timestamp;
      let changed = parsed.version !== STORAGE_VERSION;
      for (const section of Object.keys(sectionSchemas) as Section[]) {
        if (parsed.user[section] === undefined) continue;
        const result = uncappedSectionSchemas[section].safeParse(
          parsed.user[section],
        );
        if (result.success)
          Object.assign(value.user, { [section]: result.data });
        else changed = true;
      }
      for (const section of Object.keys(draftSchemas) as (keyof Drafts)[]) {
        if (parsed.drafts[section] === undefined) continue;
        const result = draftSchemas[section].safeParse(parsed.drafts[section]);
        if (result.success)
          Object.assign(value.drafts, { [section]: result.data });
        else changed = true;
      }
      if (changed) {
        const saved = save(value);
        if (saved.ok) {
          clearJobSearch(storage);
          telemetry(
            'Stored envelope salvaged after validation or version change.',
          );
        }
        return saved;
      }
      return { ok: true, value };
    } catch {
      return { ok: false, error: 'storage' };
    }
  }
  function change(update: (value: Envelope) => void): Result<Envelope> {
    const current = read();
    if (!current.ok) return current;
    update(current.value);
    return save(current.value);
  }
  function write<K extends Section>(
    section: K,
    value: NonNullable<User[K]>,
  ): Result<Envelope> {
    const parsed = sectionSchemas[section].safeParse(value);
    if (!parsed.success) return { ok: false, error: 'validation' };
    return change((envelope) => {
      Object.assign(envelope.user, { [section]: parsed.data });
    });
  }
  function writeDraft<K extends keyof Drafts>(
    section: K,
    value: NonNullable<Drafts[K]>,
  ): Result<Envelope> {
    const parsed = draftSchemas[section].safeParse(value);
    if (!parsed.success) return { ok: false, error: 'validation' };
    return change((envelope) => {
      Object.assign(envelope.drafts, { [section]: parsed.data });
    });
  }
  function writeEntry<K extends keyof Drafts>(
    section: K,
    entry: NonNullable<User[K]>[number],
  ): Result<Envelope> {
    const parsed = entrySchemas[section].safeParse(entry);
    if (!parsed.success) return { ok: false, error: 'validation' };
    const current = read();
    if (!current.ok) return current;
    const envelope = current.value;
    const entries: StoredEntry[] = [...(envelope.user[section] ?? [])];
    const index = entries.findIndex(
      (value) => entryId(value) === entryId(parsed.data),
    );
    if (index >= 0) entries[index] = parsed.data;
    else if (entries.length < USER_LIMITS[section].entries)
      entries.push(parsed.data);
    else return { ok: false, error: 'validation' };
    Object.assign(envelope.user, { [section]: entries });
    delete envelope.drafts[section];
    return save(envelope);
  }
  function deleteEntry(section: keyof Drafts, id: string): Result<Envelope> {
    return change((envelope) => {
      Object.assign(envelope.user, {
        [section]: (envelope.user[section] ?? []).filter(
          (entry) => entryId(entry) !== id,
        ),
      });
    });
  }
  function seedDraft<K extends keyof Drafts>(
    section: K,
    id: string,
  ): Result<Envelope> {
    const current = read();
    if (!current.ok) return current;
    const entry = current.value.user[section]?.find(
      (value) => entryId(value) === id,
    );
    if (!entry) return { ok: false, error: 'not-found' };
    Object.assign(current.value.drafts, { [section]: entry });
    return save(current.value);
  }
  function clearDrafts(section?: keyof Drafts): Result<Envelope> {
    const current = read();
    if (!current.ok || Object.keys(current.value.drafts).length === 0)
      return current;
    const drafts = { ...current.value.drafts };
    if (section) delete drafts[section];
    else {
      delete drafts.experience;
      delete drafts.education;
    }
    return save({ ...current.value, drafts });
  }
  function clearCompanions() {
    clearJobSearch(storage);
    try {
      clearCompletionTimer(storage());
    } catch {}
  }
  function replace(user: User): Result<Envelope> {
    const parsed = UserSchema.safeParse(user);
    if (!parsed.success) return { ok: false, error: 'validation' };
    const saved = save({ ...createEnvelope(), user: parsed.data });
    if (saved.ok) clearCompanions();
    return saved;
  }
  function clear() {
    try {
      storage().removeItem(STORAGE_KEY);
      storage().removeItem(BACKUP_KEY);
    } catch {}
    clearResumeIdentifier(storage);
    clearCompanions();
  }
  return {
    read,
    clear,
    replace,
    write,
    writeDraft,
    writeEntry,
    seedDraft,
    deleteEntry,
    clearDrafts,
  };
}
export const userStorage = createUserStorage();
export type UserStorage = ReturnType<typeof createUserStorage>;

const escapePromptText = (text: string) =>
  text.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;');
export function serializePrompt(user: User): string | undefined {
  if (!user.experience?.length) return undefined;
  return user.experience
    .map((job) => {
      const details = (job.details ?? [])
        .map((detail, index) => {
          const tag = `detail${index + 1}`;
          return `<${tag}>${escapePromptText(detail)}</${tag}>`;
        })
        .join('');
      return `<job><jobTitle>${escapePromptText(job.jobTitle)}</jobTitle><employer>${escapePromptText(job.employer)}</employer><details>${details}</details></job>`;
    })
    .join('');
}
