import { diffResume } from '../../shared/resumeDiff.ts';
import {
  type ResumeVersion,
  SESSION_IDLE_MS,
} from '../../shared/schemas/timeline.ts';
import type { User } from '../../shared/schemas/user.ts';
import { constantTimeEqual, hmacHex, randomToken, sha256Hex } from './hash.ts';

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
const CODE_SPACE = 1_000_000;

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

type Owner = {
  email: string;
  timelineExpiresAt?: number;
  versionCount: number;
  nextSequence: number;
  latest?: ResumeVersion & { sequence: number };
};
type Challenge = {
  id: string;
  salt: string;
  hash: string;
  attempts: number;
  expiresAt: number;
};
type Session = {
  secretHash: string;
  lastActiveAt: number;
  idleExpiresAt: number;
};
type StoredVersion = ResumeVersion & { resume: User };
type SaveRecord = { version?: ResumeVersion; savedAt: number };

export type SessionCredentials = { id: string; secret: string };
export type CodeRequest = { challengeId: string; code: string };
export type VerifyOutcome =
  | {
      status: 'verified';
      session: SessionCredentials;
      latest: ResumeVersion | null;
    }
  | { status: 'wrong' }
  | { status: 'invalid' };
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

export type ReadOptions = { foreground: boolean };
export type DeleteVersionOutcome =
  | { status: 'deleted'; latest: ResumeVersion }
  | { status: 'unauthorized' }
  | { status: 'missing' }
  | { status: 'conflict'; latest: ResumeVersion }
  | { status: 'last' };
export type DeleteTimelineOutcome = { status: 'deleted' | 'unauthorized' };
export type TimelineOutcome =
  | { status: 'found'; versions: ResumeVersion[] }
  | { status: 'unauthorized' };
export type VersionOutcome =
  | { status: 'found'; version: ResumeVersion; resume: User }
  | { status: 'unauthorized' }
  | { status: 'missing' };

export type TimelineOwner = {
  requestCode(): Promise<CodeRequest>;
  discardChallenge(challengeId: string): Promise<void>;
  verifyCode(
    email: string,
    challengeId: string,
    code: string,
  ): Promise<VerifyOutcome>;
  saveVersion(
    session: SessionCredentials,
    save: SaveInput,
    options?: ReadOptions,
  ): Promise<SaveOutcome>;
  deleteVersion(
    session: SessionCredentials,
    versionId: string,
    baseVersionId: string | undefined,
  ): Promise<DeleteVersionOutcome>;
  deleteTimeline(session: SessionCredentials): Promise<DeleteTimelineOutcome>;
  signOut(session: SessionCredentials): Promise<void>;
  readTimeline(
    session: SessionCredentials,
    options: ReadOptions,
  ): Promise<TimelineOutcome>;
  readVersion(
    session: SessionCredentials,
    versionId: string,
    options: ReadOptions,
  ): Promise<VersionOutcome>;
};
export type ResumeTimelineNamespace = {
  getByName(name: string): {
    [K in keyof TimelineOwner]: (
      ...args: Parameters<TimelineOwner[K]>
    ) => PromiseLike<Awaited<ReturnType<TimelineOwner[K]>>>;
  };
};

export function generateVerificationCode() {
  const limit = Math.floor(2 ** 32 / CODE_SPACE) * CODE_SPACE;
  const buffer = new Uint32Array(1);
  do crypto.getRandomValues(buffer);
  while (buffer[0] >= limit);
  return String(buffer[0] % CODE_SPACE).padStart(6, '0');
}

function codeHash(pepper: string, salt: string, code: string) {
  return hmacHex(pepper, `code:${salt}:${code}`);
}

function versionOf({ id, createdAt, description }: ResumeVersion) {
  return { id, createdAt, description };
}

export function createTimelineOwner(
  host: TimelineHost,
  { pepper, retentionMs }: TimelineConfig,
): TimelineOwner & { alarm(): Promise<void> } {
  const { kv } = host;
  const owner = () => kv.get(OWNER_KEY) as Owner | undefined;
  const challenge = () => kv.get(CHALLENGE_KEY) as Challenge | undefined;
  const sessions = () =>
    Array.from(kv.list({ prefix: SESSION_PREFIX })) as [string, Session][];

  const saveRecords = () =>
    Array.from(kv.list({ prefix: SAVE_PREFIX })) as [string, SaveRecord][];

  function pruneSaveRecords(now: number) {
    const kept = saveRecords().filter(([key, record]) =>
      record.savedAt + SAVE_RECORD_TTL_MS <= now ? !kv.delete(key) : true,
    );
    const excess = kept.length - SAVE_RECORD_LIMIT;
    if (excess <= 0) return;
    kept.sort(([, a], [, b]) => a.savedAt - b.savedAt);
    for (const [key] of kept.slice(0, excess)) kv.delete(key);
  }

  function wipe() {
    for (const [key] of Array.from(kv.list())) kv.delete(key);
    return true;
  }

  function expire(now: number) {
    const current = owner();
    if (
      current?.timelineExpiresAt !== undefined &&
      current.timelineExpiresAt <= now
    )
      return wipe();
    const pending = challenge();
    if (pending && pending.expiresAt <= now) kv.delete(CHALLENGE_KEY);
    for (const [key, session] of sessions())
      if (session.idleExpiresAt <= now) kv.delete(key);
    pruneSaveRecords(now);
    return !current && !challenge() ? wipe() : false;
  }

  function releaseUnsaved() {
    const current = owner();
    if (!current || current.versionCount > 0 || sessions().length) return false;
    const pending = challenge();
    wipe();
    if (!pending) return true;
    kv.put(CHALLENGE_KEY, pending);
    return false;
  }

  function endChallenge() {
    kv.delete(CHALLENGE_KEY);
    return owner() ? false : wipe();
  }

  function keepAlive(current: Owner, now: number): Owner {
    if (current.versionCount === 0) return current;
    return {
      ...current,
      timelineExpiresAt: Math.max(
        current.timelineExpiresAt ?? 0,
        now + retentionMs,
      ),
    };
  }

  function nextAlarm() {
    const times = [
      owner()?.timelineExpiresAt,
      challenge()?.expiresAt,
      ...sessions().map(([, session]) => session.idleExpiresAt),
      ...saveRecords().map(([, record]) => record.savedAt + SAVE_RECORD_TTL_MS),
    ].filter((time) => time !== undefined);
    return times.length ? Math.min(...times) : undefined;
  }

  async function settle<T>(run: (now: number) => { wiped: boolean; value: T }) {
    const { wiped, value, alarm } = host.transaction(() => {
      const now = host.now();
      const expired = expire(now);
      const result = run(now);
      const released = result.wiped ? false : releaseUnsaved();
      const wiped = expired || result.wiped || released;
      return { ...result, wiped, alarm: nextAlarm() };
    });
    if (wiped && alarm === undefined) await host.deleteAll();
    else if (alarm !== undefined) await host.setAlarm(alarm);
    return value;
  }

  function authenticate(
    { id }: SessionCredentials,
    secretHash: string,
    now: number,
    slide = true,
  ) {
    const key = `${SESSION_PREFIX}${id}`;
    const session = kv.get(key) as Session | undefined;
    if (!session || !constantTimeEqual(session.secretHash, secretHash))
      return false;
    if (!slide) return true;
    kv.put(key, {
      ...session,
      lastActiveAt: now,
      idleExpiresAt: now + SESSION_IDLE_MS,
    } satisfies Session);
    return true;
  }

  function versions() {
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
  }

  async function read<T extends { status: string }>(
    session: SessionCredentials,
    { foreground }: ReadOptions,
    run: () => T,
  ) {
    const secretHash = await sha256Hex(session.secret);
    return settle<T | { status: 'unauthorized' }>((now) => ({
      wiped: false,
      value:
        owner() && authenticate(session, secretHash, now, foreground)
          ? run()
          : { status: 'unauthorized' },
    }));
  }

  return {
    async requestCode() {
      const code = generateVerificationCode();
      const id = crypto.randomUUID();
      const salt = randomToken();
      const hash = await codeHash(pepper, salt, code);
      return settle((now) => {
        kv.put(CHALLENGE_KEY, {
          id,
          salt,
          hash,
          attempts: 0,
          expiresAt: now + CHALLENGE_TTL_MS,
        } satisfies Challenge);
        return { wiped: false, value: { challengeId: id, code } };
      });
    },

    async discardChallenge(challengeId) {
      if (host.transaction(challenge)?.id !== challengeId) return;
      return settle(() => ({
        wiped: challenge()?.id === challengeId ? endChallenge() : false,
        value: undefined,
      }));
    },

    async verifyCode(email, challengeId, code) {
      const pending = host.transaction(challenge);
      const candidate = await codeHash(pepper, pending?.salt ?? '', code);
      const session = { id: crypto.randomUUID(), secret: randomToken() };
      const secretHash = await sha256Hex(session.secret);
      return settle<VerifyOutcome>((now) => {
        const current = challenge();
        if (
          !current ||
          current.id !== pending?.id ||
          current.id !== challengeId
        )
          return { wiped: false, value: { status: 'invalid' } };
        if (!constantTimeEqual(current.hash, candidate)) {
          const attempts = current.attempts + 1;
          if (attempts >= CHALLENGE_MAX_FAILED_ATTEMPTS)
            return { wiped: endChallenge(), value: { status: 'invalid' } };
          kv.put(CHALLENGE_KEY, { ...current, attempts } satisfies Challenge);
          return { wiped: false, value: { status: 'wrong' } };
        }
        kv.delete(CHALLENGE_KEY);
        const verified = keepAlive(
          owner() ?? {
            email,
            versionCount: 0,
            nextSequence: 0,
          },
          now,
        );
        kv.put(OWNER_KEY, verified);
        const active = sessions().sort(
          ([, a], [, b]) => a.lastActiveAt - b.lastActiveAt,
        );
        for (const [key] of active.slice(
          0,
          Math.max(0, active.length - SESSION_LIMIT + 1),
        ))
          kv.delete(key);
        kv.put(`${SESSION_PREFIX}${session.id}`, {
          secretHash,
          lastActiveAt: now,
          idleExpiresAt: now + SESSION_IDLE_MS,
        } satisfies Session);
        return {
          wiped: false,
          value: {
            status: 'verified',
            session,
            latest: verified.latest ? versionOf(verified.latest) : null,
          },
        };
      });
    },

    async saveVersion(
      session,
      { resume, saveId, previousSaveId, supersededSaveIds = [], baseVersionId },
      { foreground } = { foreground: true },
    ) {
      const secretHash = await sha256Hex(session.secret);
      return settle<SaveOutcome>((now) => {
        const current = owner();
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
        const saved = kv.get(`${SAVE_PREFIX}${saveId}`) as
          | SaveRecord
          | undefined;
        if (saved?.version) {
          kv.put(OWNER_KEY, keepAlive(current, now));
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
          .map(
            (id) =>
              [
                id,
                kv.get(`${SAVE_PREFIX}${id}`) as SaveRecord | undefined,
              ] as const,
          );
        const continuesTimedOut =
          latest !== undefined &&
          superseded.some(([, record]) => record?.version?.id === latest.id);
        if (!continuesTimedOut && baseVersionId !== latest?.id) return conflict;
        const previous = latest
          ? (kv.get(`${VERSION_PREFIX}${latest.sequence}`) as StoredVersion)
          : undefined;
        const diff = diffResume(previous?.resume, resume);
        const writeNeverArrived = () => {
          const neverArrived = superseded.filter(([, record]) => !record);
          for (const [id] of neverArrived)
            kv.put(`${SAVE_PREFIX}${id}`, {
              savedAt: now,
            } satisfies SaveRecord);
          return neverArrived.length > 0;
        };
        if (diff.empty) {
          if (!latest) return { wiped: false, value: { status: 'empty' } };
          if (writeNeverArrived()) pruneSaveRecords(now);
          kv.put(OWNER_KEY, keepAlive(current, now));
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
        kv.put(`${VERSION_PREFIX}${sequence}`, {
          ...version,
          resume,
        } satisfies StoredVersion);
        kv.put(`${VERSION_META_PREFIX}${sequence}`, version);
        kv.put(`${SAVE_PREFIX}${saveId}`, {
          version,
          savedAt: now,
        } satisfies SaveRecord);
        pruneSaveRecords(now);
        kv.put(
          OWNER_KEY,
          keepAlive(
            {
              ...current,
              versionCount: current.versionCount + 1,
              nextSequence: sequence + 1,
              latest: { ...version, sequence },
            },
            now,
          ),
        );
        return { wiped: false, value: { status: 'created', latest: version } };
      });
    },

    readTimeline(session, options) {
      return read<TimelineOutcome>(session, options, () => ({
        status: 'found',
        versions: versions().map(({ version }) => version),
      }));
    },

    readVersion(session, versionId, options) {
      return read<VersionOutcome>(session, options, () => {
        const found = versions().find(
          ({ version }) => version.id === versionId,
        );
        if (!found) return { status: 'missing' };
        const { resume } = kv.get(
          `${VERSION_PREFIX}${found.sequence}`,
        ) as StoredVersion;
        return { status: 'found', version: found.version, resume };
      });
    },

    deleteVersion(session, versionId, baseVersionId) {
      return read<DeleteVersionOutcome>(session, { foreground: true }, () => {
        const current = owner() as Owner;
        const all = versions();
        const index = all.findIndex(({ version }) => version.id === versionId);
        const latest = current.latest;
        if (index < 0 || !latest) return { status: 'missing' };
        const isLatest = latest.id === versionId;
        if (isLatest && baseVersionId !== latest.id)
          return { status: 'conflict', latest: versionOf(latest) };
        if (all.length === 1) return { status: 'last' };
        const { sequence } = all[index];
        kv.delete(`${VERSION_PREFIX}${sequence}`);
        kv.delete(`${VERSION_META_PREFIX}${sequence}`);
        for (const [key, record] of saveRecords())
          if (record.version?.id === versionId)
            kv.put(key, { savedAt: record.savedAt } satisfies SaveRecord);
        const promoted = isLatest
          ? { ...all[index - 1].version, sequence: all[index - 1].sequence }
          : latest;
        kv.put(OWNER_KEY, {
          ...current,
          versionCount: all.length - 1,
          latest: promoted,
        } satisfies Owner);
        return { status: 'deleted', latest: versionOf(promoted) };
      });
    },

    async deleteTimeline(session) {
      const secretHash = await sha256Hex(session.secret);
      return settle<DeleteTimelineOutcome>((now) =>
        owner() && authenticate(session, secretHash, now, false)
          ? { wiped: wipe(), value: { status: 'deleted' } }
          : { wiped: false, value: { status: 'unauthorized' } },
      );
    },

    async signOut(session) {
      const secretHash = await sha256Hex(session.secret);
      return settle((now) => {
        if (authenticate(session, secretHash, now, false))
          kv.delete(`${SESSION_PREFIX}${session.id}`);
        return { wiped: false, value: undefined };
      });
    },

    alarm() {
      return settle(() => ({ wiped: false, value: undefined }));
    },
  };
}
