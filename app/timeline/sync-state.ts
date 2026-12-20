import { resumeContent } from '../../shared/resumeDiff.ts';
import type { User } from '../user.ts';

export const SYNC_KEY = 'scc:sync';

export type SaveStatus = 'not-saved' | 'saved' | 'unsaved';

interface SyncState {
  baseVersionId?: string;
  savedContent?: string;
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
) {
  function read(): SyncState | undefined {
    try {
      const raw = storage().getItem(SYNC_KEY);
      if (raw === null) return undefined;
      const parsed: unknown = JSON.parse(raw);
      if (!parsed || typeof parsed !== 'object') return undefined;
      const { baseVersionId, savedContent } = parsed as Record<string, unknown>;
      return {
        baseVersionId:
          typeof baseVersionId === 'string' ? baseVersionId : undefined,
        savedContent:
          typeof savedContent === 'string' ? savedContent : undefined,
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
    signIn: () => write(read() ?? {}),
    markSaved: (versionId: string, user: User) =>
      write({ baseVersionId: versionId, savedContent: contentDigest(user) }),
    status(user: User): SaveStatus {
      const state = read();
      if (!state) return 'not-saved';
      return state.savedContent === contentDigest(user) ? 'saved' : 'unsaved';
    },
  };
}

export const syncStorage = createSyncStorage();
export type SyncStorage = ReturnType<typeof createSyncStorage>;
