import {
  type Owner,
  SAVE_RECORD_LIMIT,
  SAVE_RECORD_TTL_MS,
  type TimelineHost,
  type TimelineStore,
} from './resume-timeline-store.ts';

export function pruneSaveRecords(store: TimelineStore, now: number) {
  const kept = store
    .saveRecords()
    .filter(({ saveId, record }) =>
      record.savedAt + SAVE_RECORD_TTL_MS <= now
        ? !store.deleteSaveRecord(saveId)
        : true,
    );
  const excess = kept.length - SAVE_RECORD_LIMIT;
  if (excess <= 0) return;
  kept.sort((a, b) => a.record.savedAt - b.record.savedAt);
  for (const { saveId } of kept.slice(0, excess))
    store.deleteSaveRecord(saveId);
}

export function expireState(store: TimelineStore, now: number) {
  const current = store.owner();
  if (
    current?.timelineExpiresAt !== undefined &&
    current.timelineExpiresAt <= now
  )
    return store.wipe();
  const pending = store.challenge();
  if (pending && pending.expiresAt <= now) store.deleteChallenge();
  for (const { id, session } of store.sessions())
    if (session.idleExpiresAt <= now) store.deleteSession(id);
  pruneSaveRecords(store, now);
  return !current && !store.challenge() ? store.wipe() : false;
}

export function releaseUnsaved(store: TimelineStore) {
  const current = store.owner();
  if (!current || current.versionCount > 0 || store.sessions().length)
    return false;
  const pending = store.challenge();
  store.wipe();
  if (!pending) return true;
  store.putChallenge(pending);
  return false;
}

export function endChallenge(store: TimelineStore) {
  store.deleteChallenge();
  return store.owner() ? false : store.wipe();
}

export function keepAlive(
  current: Owner,
  now: number,
  retentionMs: number,
): Owner {
  if (current.versionCount === 0) return current;
  return {
    ...current,
    timelineExpiresAt: Math.max(
      current.timelineExpiresAt ?? 0,
      now + retentionMs,
    ),
  };
}

export type SettleFn = <T>(
  run: (now: number) => { wiped: boolean; value: T },
) => Promise<T>;

export function createSettler(
  host: TimelineHost,
  store: TimelineStore,
): SettleFn {
  return async function settle<T>(
    run: (now: number) => { wiped: boolean; value: T },
  ) {
    const { wiped, value, alarm } = host.transaction(() => {
      const now = host.now();
      const expired = expireState(store, now);
      const result = run(now);
      const released = result.wiped ? false : releaseUnsaved(store);
      const wiped = expired || result.wiped || released;
      return { ...result, wiped, alarm: store.nextAlarm() };
    });
    if (wiped && alarm === undefined) await host.deleteAll();
    else if (alarm !== undefined) await host.setAlarm(alarm);
    return value;
  };
}
