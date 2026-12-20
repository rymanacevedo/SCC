import { submittedSections } from '../../shared/resumeDiff.ts';
import {
  type Envelope,
  type User,
  type UserStorage,
  userStorage,
} from '../user.ts';

export interface LocalWork {
  resume: User;
  hasDrafts: boolean;
}

export const localWork = ({ user, drafts }: Envelope): LocalWork => ({
  resume: user,
  hasDrafts: Object.keys(drafts).length > 0,
});

export function readLocalWork(
  storage: Pick<UserStorage, 'read'> = userStorage,
): LocalWork {
  const stored = storage.read();
  return stored.ok ? localWork(stored.value) : { resume: {}, hasDrafts: false };
}

export const hasUnsavedWork = (work: LocalWork, saved: boolean) =>
  work.hasDrafts || (!saved && submittedSections(work.resume).length > 0);
