import { SESSION_IDLE_MS } from '../../shared/schemas/timeline.ts';
import { constantTimeEqual, sha256Hex } from './hash.ts';
import {
  type CodeRequest,
  createChallengeOperations,
  generateVerificationCode,
  type VerifyOutcome,
} from './resume-timeline-challenge.ts';
import { createSettler } from './resume-timeline-retention.ts';
import {
  CHALLENGE_MAX_FAILED_ATTEMPTS,
  CHALLENGE_TTL_MS,
  createTimelineStore,
  type ReadOptions,
  SAVE_RECORD_LIMIT,
  SAVE_RECORD_TTL_MS,
  SESSION_LIMIT,
  type SessionCredentials,
  type TimelineConfig,
  type TimelineHost,
  type TimelineKv,
  VERSION_LIMIT,
} from './resume-timeline-store.ts';
import {
  createVersionOperations,
  type DeleteVersionOutcome,
  type SaveInput,
  type SaveOutcome,
  type TimelineOutcome,
  type VersionOutcome,
} from './resume-timeline-versions.ts';

export {
  CHALLENGE_MAX_FAILED_ATTEMPTS,
  CHALLENGE_TTL_MS,
  type CodeRequest,
  type DeleteVersionOutcome,
  generateVerificationCode,
  type ReadOptions,
  SAVE_RECORD_LIMIT,
  SAVE_RECORD_TTL_MS,
  type SaveInput,
  type SaveOutcome,
  SESSION_LIMIT,
  type SessionCredentials,
  type TimelineConfig,
  type TimelineHost,
  type TimelineKv,
  type TimelineOutcome,
  VERSION_LIMIT,
  type VerifyOutcome,
  type VersionOutcome,
};

export type DeleteTimelineOutcome = { status: 'deleted' | 'unauthorized' };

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

export function createTimelineOwner(
  host: TimelineHost,
  config: TimelineConfig,
): TimelineOwner & { alarm(): Promise<void> } {
  const store = createTimelineStore(host.kv);
  const settle = createSettler(host, store);

  function authenticate(
    { id }: SessionCredentials,
    secretHash: string,
    now: number,
    slide = true,
  ) {
    const session = store.getSession(id);
    if (!session || !constantTimeEqual(session.secretHash, secretHash))
      return false;
    if (!slide) return true;
    store.putSession(id, {
      ...session,
      lastActiveAt: now,
      idleExpiresAt: now + SESSION_IDLE_MS,
    });
    return true;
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
        store.owner() && authenticate(session, secretHash, now, foreground)
          ? run()
          : { status: 'unauthorized' },
    }));
  }

  const challenges = createChallengeOperations(host, store, settle, config);
  const versions = createVersionOperations(
    store,
    settle,
    authenticate,
    read,
    config.retentionMs,
  );

  return {
    ...challenges,
    ...versions,

    async deleteTimeline(session) {
      const secretHash = await sha256Hex(session.secret);
      return settle<DeleteTimelineOutcome>((now) =>
        store.owner() && authenticate(session, secretHash, now, false)
          ? { wiped: store.wipe(), value: { status: 'deleted' } }
          : { wiped: false, value: { status: 'unauthorized' } },
      );
    },

    async signOut(session) {
      const secretHash = await sha256Hex(session.secret);
      return settle((now) => {
        if (authenticate(session, secretHash, now, false))
          store.deleteSession(session.id);
        return { wiped: false, value: undefined };
      });
    },

    alarm() {
      return settle(() => ({ wiped: false, value: undefined }));
    },
  };
}
