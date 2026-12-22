import { DurableObject } from 'cloudflare:workers';
import { validateTimelineEnvironment } from './lib/environment.ts';
import { lazy } from './lib/lazy.ts';
import {
  createTimelineOwner,
  type ReadOptions,
  type SaveInput,
  type SessionCredentials,
} from './lib/resume-timeline.ts';

export class ResumeTimeline extends DurableObject {
  private owner = lazy(() => {
    const { storage } = this.ctx;
    const { emailHashPepper, retentionMs } = validateTimelineEnvironment(
      this.env,
    );
    return createTimelineOwner(
      {
        kv: storage.kv,
        transaction: (run) => storage.transactionSync(run),
        now: () => Date.now(),
        setAlarm: (at) => storage.setAlarm(at),
        deleteAll: async () => {
          await storage.deleteAlarm();
          await storage.deleteAll();
        },
      },
      { pepper: emailHashPepper, retentionMs },
    );
  });

  requestCode() {
    return this.owner().requestCode();
  }

  discardChallenge(challengeId: string) {
    return this.owner().discardChallenge(challengeId);
  }

  verifyCode(email: string, challengeId: string, code: string) {
    return this.owner().verifyCode(email, challengeId, code);
  }

  saveVersion(
    session: SessionCredentials,
    save: SaveInput,
    options?: ReadOptions,
  ) {
    return this.owner().saveVersion(session, save, options);
  }

  deleteVersion(
    session: SessionCredentials,
    versionId: string,
    baseVersionId: string | undefined,
  ) {
    return this.owner().deleteVersion(session, versionId, baseVersionId);
  }

  deleteTimeline(session: SessionCredentials) {
    return this.owner().deleteTimeline(session);
  }

  signOut(session: SessionCredentials) {
    return this.owner().signOut(session);
  }

  readTimeline(session: SessionCredentials, options: ReadOptions) {
    return this.owner().readTimeline(session, options);
  }

  readVersion(
    session: SessionCredentials,
    versionId: string,
    options: ReadOptions,
  ) {
    return this.owner().readVersion(session, versionId, options);
  }

  alarm() {
    return this.owner().alarm();
  }
}
