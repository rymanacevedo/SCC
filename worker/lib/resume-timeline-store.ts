import type { ResumeVersion } from '../../shared/schemas/timeline.ts';
import type { User } from '../../shared/schemas/user.ts';

export const CHALLENGE_TTL_MS = 15 * 60_000;
export const CHALLENGE_MAX_FAILED_ATTEMPTS = 5;
export const SESSION_LIMIT = 10;
export const VERSION_LIMIT = 200;
export const SAVE_RECORD_TTL_MS = 24 * 60 * 60_000;
export const SAVE_RECORD_LIMIT = 500;

const OWNER_KEY = 'owner';
const CHALLENGE_KEY = 'challenge';
const SESSION_PREFIX = 'session:';
const VERSION_PREFIX = 'version:';
const VERSION_META_PREFIX = 'meta:';
const SAVE_PREFIX = 'save:';

export type TimelineKv = {
  get(key: string): unknown;
  put(key: string, value: unknown): void;
  delete(key: string): boolean;
  list(options?: { prefix?: string }): Iterable<[string, unknown]>;
};

export type TimelineHost = {
  kv: TimelineKv;
  transaction<T>(run: () => T): T;
  now(): number;
  setAlarm(at: number): Promise<void>;
  deleteAll(): Promise<void>;
};

export type TimelineConfig = { pepper: string; retentionMs: number };

export type Owner = {
  email: string;
  timelineExpiresAt?: number;
  versionCount: number;
  nextSequence: number;
  latest?: ResumeVersion & { sequence: number };
};
export type Challenge = {
  id: string;
  salt: string;
  hash: string;
  attempts: number;
  expiresAt: number;
};
export type Session = {
  secretHash: string;
  lastActiveAt: number;
  idleExpiresAt: number;
};
export type StoredVersion = ResumeVersion & { resume: User };
export type SaveRecord = { version?: ResumeVersion; savedAt: number };

export type SessionCredentials = { id: string; secret: string };
export type ReadOptions = { foreground: boolean };

export type VersionEntry = { sequence: number; version: ResumeVersion };
export type SessionEntry = { id: string; session: Session };
export type SaveRecordEntry = { saveId: string; record: SaveRecord };

export function versionOf({ id, createdAt, description }: ResumeVersion) {
  return { id, createdAt, description };
}

export function createTimelineStore(kv: TimelineKv) {
  const owner = () => kv.get(OWNER_KEY) as Owner | undefined;
  const challenge = () => kv.get(CHALLENGE_KEY) as Challenge | undefined;
  const sessions = (): SessionEntry[] =>
    (
      Array.from(kv.list({ prefix: SESSION_PREFIX })) as [string, Session][]
    ).map(([key, session]) => ({
      id: key.slice(SESSION_PREFIX.length),
      session,
    }));
  const saveRecords = (): SaveRecordEntry[] =>
    (
      Array.from(kv.list({ prefix: SAVE_PREFIX })) as [string, SaveRecord][]
    ).map(([key, record]) => ({
      saveId: key.slice(SAVE_PREFIX.length),
      record,
    }));

  return {
    owner,
    putOwner(value: Owner) {
      kv.put(OWNER_KEY, value);
    },
    challenge,
    putChallenge(value: Challenge) {
      kv.put(CHALLENGE_KEY, value);
    },
    deleteChallenge() {
      kv.delete(CHALLENGE_KEY);
    },
    sessions,
    getSession(id: string) {
      return kv.get(`${SESSION_PREFIX}${id}`) as Session | undefined;
    },
    putSession(id: string, value: Session) {
      kv.put(`${SESSION_PREFIX}${id}`, value);
    },
    deleteSession(id: string) {
      kv.delete(`${SESSION_PREFIX}${id}`);
    },
    saveRecords,
    getSaveRecord(saveId: string) {
      return kv.get(`${SAVE_PREFIX}${saveId}`) as SaveRecord | undefined;
    },
    putSaveRecord(saveId: string, value: SaveRecord) {
      kv.put(`${SAVE_PREFIX}${saveId}`, value);
    },
    deleteSaveRecord(saveId: string) {
      return kv.delete(`${SAVE_PREFIX}${saveId}`);
    },
    versions(): VersionEntry[] {
      return (
        Array.from(kv.list({ prefix: VERSION_META_PREFIX })) as [
          string,
          ResumeVersion,
        ][]
      )
        .map(([key, version]) => ({
          sequence: Number(key.slice(VERSION_META_PREFIX.length)),
          version,
        }))
        .sort((a, b) => a.sequence - b.sequence);
    },
    getVersionData(sequence: number) {
      return kv.get(`${VERSION_PREFIX}${sequence}`) as StoredVersion;
    },
    putVersion(sequence: number, version: ResumeVersion, resume: User) {
      kv.put(`${VERSION_PREFIX}${sequence}`, {
        ...version,
        resume,
      } satisfies StoredVersion);
      kv.put(`${VERSION_META_PREFIX}${sequence}`, version);
    },
    deleteVersion(sequence: number) {
      kv.delete(`${VERSION_PREFIX}${sequence}`);
      kv.delete(`${VERSION_META_PREFIX}${sequence}`);
    },
    wipe() {
      for (const [key] of Array.from(kv.list())) kv.delete(key);
      return true;
    },
    nextAlarm() {
      const times = [
        owner()?.timelineExpiresAt,
        challenge()?.expiresAt,
        ...sessions().map(({ session }) => session.idleExpiresAt),
        ...saveRecords().map(
          ({ record }) => record.savedAt + SAVE_RECORD_TTL_MS,
        ),
      ].filter((time) => time !== undefined);
      return times.length ? Math.min(...times) : undefined;
    },
  };
}

export type TimelineStore = ReturnType<typeof createTimelineStore>;
