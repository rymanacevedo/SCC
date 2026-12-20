import { resumeContent, submittedSections } from '../../shared/resumeDiff.ts';
import {
  SESSION_IDLE_MS,
  SUPERSEDED_SAVE_ID_LIMIT,
} from '../../shared/schemas/timeline.ts';
import type { User } from '../user.ts';
import { createOwnerTag } from './owner-tag.ts';

export const SYNC_KEY = 'scc:sync';
export const UNSTORED = 'unstored';

export type SaveStatus = 'not-saved' | 'saved' | 'unsaved';

interface ActiveSave {
  id: string;
  supersededIds?: string[];
  content: string;
  revision: number;
}

interface SyncState {
  baseVersionId?: string;
  savedContent?: string;
  localRevision: number;
  save?: ActiveSave;
  idleDeadline?: number;
}

const UNCONFIRMED_SAVE_ID_LIMIT = 1 + SUPERSEDED_SAVE_ID_LIMIT;

export interface SavePlan {
  saveId: string;
  previousSaveId?: string;
  supersededSaveIds?: string[];
  baseVersionId?: string;
  content: string;
}

const text = (value: unknown) =>
  typeof value === 'string' ? value : undefined;
const count = (value: unknown) =>
  typeof value === 'number' && Number.isSafeInteger(value) && value >= 0
    ? value
    : 0;

function activeSave(value: unknown): ActiveSave | undefined {
  if (!value || typeof value !== 'object') return undefined;
  const { id, supersededIds, content, revision } = value as Record<
    string,
    unknown
  >;
  return typeof id === 'string' && typeof content === 'string'
    ? {
        id,
        supersededIds: Array.isArray(supersededIds)
          ? supersededIds
              .filter((saveId) => typeof saveId === 'string')
              .slice(0, UNCONFIRMED_SAVE_ID_LIMIT)
          : undefined,
        content,
        revision: count(revision),
      }
    : undefined;
}

function contentDigest(user: User) {
  const text = resumeContent(user);
  let high = 0xdeadbeef;
  let low = 0x41c6ce57;
  for (let index = 0; index < text.length; index += 1) {
    const unit = text.charCodeAt(index);
    high = Math.imul(high ^ unit, 2654435761);
    low = Math.imul(low ^ unit, 1597334677);
  }
  high =
    Math.imul(high ^ (high >>> 16), 2246822507) ^
    Math.imul(low ^ (low >>> 13), 3266489909);
  low =
    Math.imul(low ^ (low >>> 16), 2246822507) ^
    Math.imul(high ^ (high >>> 13), 3266489909);
  return `${text.length}:${(low >>> 0).toString(36)}${(high >>> 0).toString(36)}`;
}

export function createSyncStorage(
  storage: () => Storage = () => window.sessionStorage,
  now: () => number = Date.now,
) {
  const owner = createOwnerTag(storage, now);
  function read(): SyncState | undefined {
    try {
      const raw = storage().getItem(SYNC_KEY);
      if (raw === null) return undefined;
      const parsed: unknown = JSON.parse(raw);
      if (!parsed || typeof parsed !== 'object') return undefined;
      const state = parsed as Record<string, unknown>;
      return {
        baseVersionId: text(state.baseVersionId),
        savedContent: text(state.savedContent),
        localRevision: count(state.localRevision),
        save: activeSave(state.save),
        idleDeadline:
          typeof state.idleDeadline === 'number'
            ? state.idleDeadline
            : undefined,
      };
    } catch {
      return undefined;
    }
  }
  function write(state: SyncState) {
    try {
      storage().setItem(SYNC_KEY, JSON.stringify(state));
      return true;
    } catch {
      return false;
    }
  }
  return {
    signedIn: () => read() !== undefined,
    baseVersionId: () => read()?.baseVersionId,
    signIn: () =>
      write(
        read() ?? { localRevision: 0, idleDeadline: now() + SESSION_IDLE_MS },
      ),
    markSaved(versionId: string, user: User) {
      const state = read();
      return write({
        baseVersionId: versionId,
        savedContent: contentDigest(user),
        localRevision: state?.localRevision ?? 0,
        idleDeadline: state ? state.idleDeadline : now() + SESSION_IDLE_MS,
      });
    },
    idleDeadline: () => read()?.idleDeadline,
    keepActive(idleDeadline: number) {
      const state = read();
      return state ? write({ ...state, idleDeadline }) : false;
    },
    owner: () => owner.read(),
    held: () => owner.held(),
    holdOwner: (tag: string) => owner.hold(tag),
    clear() {
      try {
        storage().removeItem(SYNC_KEY);
      } catch {}
      owner.clear();
    },
    status(user: User): SaveStatus {
      const state = read();
      if (!state) return 'not-saved';
      return !state.save && state.savedContent === contentDigest(user)
        ? 'saved'
        : 'unsaved';
    },
    rebase(versionId: string | undefined) {
      const state = read();
      return state
        ? write({ ...state, baseVersionId: versionId, savedContent: undefined })
        : false;
    },
    planSave(
      user: User,
      newId: () => string,
    ): SavePlan | typeof UNSTORED | undefined {
      const state = read();
      if (!state) return undefined;
      const content = contentDigest(user);
      let { save } = state;
      if (!save) {
        if (state.savedContent === content) return undefined;
        if (!state.baseVersionId && submittedSections(user).length === 0)
          return undefined;
      }
      if (save?.content !== content) {
        const revision = state.localRevision + 1;
        save = {
          id: newId(),
          supersededIds: save
            ? [save.id, ...(save.supersededIds ?? [])].slice(
                0,
                UNCONFIRMED_SAVE_ID_LIMIT,
              )
            : undefined,
          content,
          revision,
        };
        if (!write({ ...state, localRevision: revision, save }))
          return UNSTORED;
      }
      const [previousSaveId, ...older] = save.supersededIds ?? [];
      return {
        saveId: save.id,
        previousSaveId,
        supersededSaveIds: older.length ? older : undefined,
        baseVersionId: state.baseVersionId,
        content,
      };
    },
    confirmSave(plan: SavePlan, versionId: string) {
      const state = read();
      if (!state) return false;
      return write({
        baseVersionId: versionId,
        savedContent: plan.content,
        localRevision: state.localRevision,
        save: state.save?.id === plan.saveId ? undefined : state.save,
        idleDeadline: state.idleDeadline,
      });
    },
  };
}

export const syncStorage = createSyncStorage();
export type SyncStorage = ReturnType<typeof createSyncStorage>;
