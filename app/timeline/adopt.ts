import { navigate } from 'remix/component';
import { type User, type UserStorage, userStorage } from '../user.ts';
import { type SyncRunner, syncRunner } from './sync-runner.ts';
import { type SyncStorage, syncStorage } from './sync-state.ts';

export interface AdoptOptions {
  storage?: Pick<UserStorage, 'replace'>;
  sync?: Pick<SyncStorage, 'markSaved' | 'held'>;
  runner?: Pick<SyncRunner, 'trigger'>;
}

export const sessionGeneration = (
  sync: Pick<SyncStorage, 'held'> = syncStorage,
) => sync.held()?.generation;

export function adoptVersion(
  versionId: string,
  resume: User,
  generation: string | undefined,
  {
    storage = userStorage,
    sync = syncStorage,
    runner = syncRunner,
  }: AdoptOptions = {},
) {
  if (sessionGeneration(sync) !== generation) return false;
  if (!storage.replace(resume).ok) return false;
  sync.markSaved(versionId, resume);
  runner.trigger();
  return true;
}

export const reloadPage = () =>
  navigate(`${window.location.pathname}${window.location.search}`, {
    history: 'replace',
    resetScroll: false,
  });
