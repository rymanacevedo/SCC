import { diffResume } from '../../shared/resumeDiff.ts';
import type { ResumeVersion } from '../../shared/schemas/timeline.ts';
import type { User } from '../../shared/schemas/user.ts';
import { sha256Hex } from './hash.ts';
import {
  keepAlive,
  pruneSaveRecords,
  type SettleFn,
} from './resume-timeline-retention.ts';
import {
  type Owner,
  type ReadOptions,
  type SaveRecord,
  type SessionCredentials,
  type TimelineStore,
  VERSION_LIMIT,
  versionOf,
} from './resume-timeline-store.ts';

export type SaveInput = {
  resume: User;
  saveId: string;
  previousSaveId?: string;
  supersededSaveIds?: string[];
  baseVersionId?: string;
};
export type SaveOutcome =
  | { status: 'created' | 'confirmed' | 'unchanged'; latest: ResumeVersion }
  | { status: 'unauthorized' }
  | { status: 'conflict'; latest: ResumeVersion | null }
  | { status: 'empty' }
  | { status: 'full' };

export type DeleteVersionOutcome =
  | { status: 'deleted'; latest: ResumeVersion }
  | { status: 'unauthorized' }
  | { status: 'missing' }
  | { status: 'conflict'; latest: ResumeVersion }
  | { status: 'last' };
export type TimelineOutcome =
  | { status: 'found'; versions: ResumeVersion[] }
  | { status: 'unauthorized' };
export type VersionOutcome =
  | { status: 'found'; version: ResumeVersion; resume: User }
  | { status: 'unauthorized' }
  | { status: 'missing' };

type AuthenticateFn = (
  session: SessionCredentials,
  secretHash: string,
  now: number,
  slide?: boolean,
) => boolean;

type ReadFn = <T extends { status: string }>(
  session: SessionCredentials,
  options: ReadOptions,
  run: () => T,
) => Promise<T | { status: 'unauthorized' }>;

export function createVersionOperations(
  store: TimelineStore,
  settle: SettleFn,
  authenticate: AuthenticateFn,
  read: ReadFn,
  retentionMs: number,
) {
  return {
    async saveVersion(
      session: SessionCredentials,
      {
        resume,
        saveId,
        previousSaveId,
        supersededSaveIds = [],
        baseVersionId,
      }: SaveInput,
      { foreground }: ReadOptions = { foreground: true },
    ): Promise<SaveOutcome> {
      const secretHash = await sha256Hex(session.secret);
      return settle<SaveOutcome>((now) => {
        const current = store.owner();
        if (!current || !authenticate(session, secretHash, now, foreground))
          return { wiped: false, value: { status: 'unauthorized' } };
        const latest = current.latest;
        const conflict = {
          wiped: false,
          value: {
            status: 'conflict',
            latest: latest ? versionOf(latest) : null,
          },
        } as const;
        const saved = store.getSaveRecord(saveId);
        if (saved?.version) {
          store.putOwner(keepAlive(current, now, retentionMs));
          return {
            wiped: false,
            value: { status: 'confirmed', latest: saved.version },
          };
        }
        if (saved) return conflict;
        const superseded = [
          ...new Set(
            previousSaveId === undefined
              ? supersededSaveIds
              : [previousSaveId, ...supersededSaveIds],
          ),
        ]
          .filter((id) => id !== saveId)
          .map((id) => [id, store.getSaveRecord(id)] as const);
        const continuesTimedOut =
          latest !== undefined &&
          superseded.some(([, record]) => record?.version?.id === latest.id);
        if (!continuesTimedOut && baseVersionId !== latest?.id) return conflict;
        const previous = latest
          ? store.getVersionData(latest.sequence)
          : undefined;
        const diff = diffResume(previous?.resume, resume);
        const writeNeverArrived = () => {
          const neverArrived = superseded.filter(([, record]) => !record);
          for (const [id] of neverArrived)
            store.putSaveRecord(id, { savedAt: now } satisfies SaveRecord);
          return neverArrived.length > 0;
        };
        if (diff.empty) {
          if (!latest) return { wiped: false, value: { status: 'empty' } };
          if (writeNeverArrived()) pruneSaveRecords(store, now);
          store.putOwner(keepAlive(current, now, retentionMs));
          return {
            wiped: false,
            value: { status: 'unchanged', latest: versionOf(latest) },
          };
        }
        if (current.versionCount >= VERSION_LIMIT)
          return { wiped: false, value: { status: 'full' } };
        writeNeverArrived();
        const version: ResumeVersion = {
          id: crypto.randomUUID(),
          createdAt: new Date(now).toISOString(),
          description: diff.description,
        };
        const sequence = current.nextSequence;
        store.putVersion(sequence, version, resume);
        store.putSaveRecord(saveId, {
          version,
          savedAt: now,
        } satisfies SaveRecord);
        pruneSaveRecords(store, now);
        store.putOwner(
          keepAlive(
            {
              ...current,
              versionCount: current.versionCount + 1,
              nextSequence: sequence + 1,
              latest: { ...version, sequence },
            },
            now,
            retentionMs,
          ),
        );
        return { wiped: false, value: { status: 'created', latest: version } };
      });
    },

    readTimeline(
      session: SessionCredentials,
      options: ReadOptions,
    ): Promise<TimelineOutcome> {
      return read<TimelineOutcome>(session, options, () => ({
        status: 'found',
        versions: store.versions().map(({ version }) => version),
      }));
    },

    readVersion(
      session: SessionCredentials,
      versionId: string,
      options: ReadOptions,
    ): Promise<VersionOutcome> {
      return read<VersionOutcome>(session, options, () => {
        const found = store
          .versions()
          .find(({ version }) => version.id === versionId);
        if (!found) return { status: 'missing' };
        const { resume } = store.getVersionData(found.sequence);
        return { status: 'found', version: found.version, resume };
      });
    },

    deleteVersion(
      session: SessionCredentials,
      versionId: string,
      baseVersionId: string | undefined,
    ): Promise<DeleteVersionOutcome> {
      return read<DeleteVersionOutcome>(session, { foreground: true }, () => {
        const current = store.owner() as Owner;
        const all = store.versions();
        const index = all.findIndex(({ version }) => version.id === versionId);
        const latest = current.latest;
        if (index < 0 || !latest) return { status: 'missing' };
        const isLatest = latest.id === versionId;
        if (isLatest && baseVersionId !== latest.id)
          return { status: 'conflict', latest: versionOf(latest) };
        if (all.length === 1) return { status: 'last' };
        const { sequence } = all[index];
        store.deleteVersion(sequence);
        for (const { saveId, record } of store.saveRecords())
          if (record.version?.id === versionId)
            store.putSaveRecord(saveId, {
              savedAt: record.savedAt,
            } satisfies SaveRecord);
        const promoted = isLatest
          ? { ...all[index - 1].version, sequence: all[index - 1].sequence }
          : latest;
        store.putOwner({
          ...current,
          versionCount: all.length - 1,
          latest: promoted,
        } satisfies Owner);
        return { status: 'deleted', latest: versionOf(promoted) };
      });
    },
  };
}
