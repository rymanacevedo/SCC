import { submittedSections } from '../../shared/resumeDiff.ts';
import { type User, type UserStorage, userStorage } from '../user.ts';

export interface LocalWork {
  resume: User;
  hasDrafts: boolean;
}

export function readLocalWork(
  storage: Pick<UserStorage, 'read'> = userStorage,
): LocalWork {
  const stored = storage.read();
  return stored.ok
    ? {
        resume: stored.value.user,
        hasDrafts: Object.keys(stored.value.drafts).length > 0,
      }
    : { resume: {}, hasDrafts: false };
}

export const hasUnsavedWork = (work: LocalWork, saved: boolean) =>
  work.hasDrafts || (!saved && submittedSections(work.resume).length > 0);
