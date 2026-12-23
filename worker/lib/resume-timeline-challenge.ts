import {
  type ResumeVersion,
  SESSION_IDLE_MS,
} from '../../shared/schemas/timeline.ts';
import { constantTimeEqual, hmacHex, randomToken, sha256Hex } from './hash.ts';
import {
  endChallenge,
  keepAlive,
  type SettleFn,
} from './resume-timeline-retention.ts';
import {
  type Challenge,
  CHALLENGE_MAX_FAILED_ATTEMPTS,
  CHALLENGE_TTL_MS,
  SESSION_LIMIT,
  type Session,
  type SessionCredentials,
  type TimelineHost,
  type TimelineStore,
  versionOf,
} from './resume-timeline-store.ts';

const CODE_SPACE = 1_000_000;

export type CodeRequest = { challengeId: string; code: string };
export type VerifyOutcome =
  | {
      status: 'verified';
      session: SessionCredentials;
      latest: ResumeVersion | null;
    }
  | { status: 'wrong' }
  | { status: 'invalid' };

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

export function createChallengeOperations(
  host: TimelineHost,
  store: TimelineStore,
  settle: SettleFn,
  { pepper, retentionMs }: { pepper: string; retentionMs: number },
) {
  return {
    async requestCode(): Promise<CodeRequest> {
      const code = generateVerificationCode();
      const id = crypto.randomUUID();
      const salt = randomToken();
      const hash = await codeHash(pepper, salt, code);
      return settle((now) => {
        store.putChallenge({
          id,
          salt,
          hash,
          attempts: 0,
          expiresAt: now + CHALLENGE_TTL_MS,
        } satisfies Challenge);
        return { wiped: false, value: { challengeId: id, code } };
      });
    },

    async discardChallenge(challengeId: string): Promise<void> {
      if (host.transaction(store.challenge)?.id !== challengeId) return;
      return settle(() => ({
        wiped:
          store.challenge()?.id === challengeId ? endChallenge(store) : false,
        value: undefined,
      }));
    },

    async verifyCode(
      email: string,
      challengeId: string,
      code: string,
    ): Promise<VerifyOutcome> {
      const pending = host.transaction(store.challenge);
      const candidate = await codeHash(pepper, pending?.salt ?? '', code);
      const session = { id: crypto.randomUUID(), secret: randomToken() };
      const secretHash = await sha256Hex(session.secret);
      return settle<VerifyOutcome>((now) => {
        const current = store.challenge();
        if (
          !current ||
          current.id !== pending?.id ||
          current.id !== challengeId
        )
          return { wiped: false, value: { status: 'invalid' } };
        if (!constantTimeEqual(current.hash, candidate)) {
          const attempts = current.attempts + 1;
          if (attempts >= CHALLENGE_MAX_FAILED_ATTEMPTS)
            return { wiped: endChallenge(store), value: { status: 'invalid' } };
          store.putChallenge({ ...current, attempts } satisfies Challenge);
          return { wiped: false, value: { status: 'wrong' } };
        }
        store.deleteChallenge();
        const verified = keepAlive(
          store.owner() ?? {
            email,
            versionCount: 0,
            nextSequence: 0,
          },
          now,
          retentionMs,
        );
        store.putOwner(verified);
        const active = store
          .sessions()
          .sort((a, b) => a.session.lastActiveAt - b.session.lastActiveAt);
        for (const { id } of active.slice(
          0,
          Math.max(0, active.length - SESSION_LIMIT + 1),
        ))
          store.deleteSession(id);
        store.putSession(session.id, {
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
  };
}
