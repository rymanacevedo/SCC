import { type Handle, navigate as navigateTo, on } from 'remix/component';
import { submittedSections } from '../../shared/resumeDiff.ts';
import type { ResumeVersion } from '../../shared/schemas/timeline.ts';
import { deleteVersion, readTimeline, readVersion } from '../api.ts';
import { editingPath, stepPath } from '../steps.ts';
import { adoptVersion, sessionGeneration } from '../timeline/adopt.ts';
import { hasUnsavedWork, readLocalWork } from '../timeline/local-work.ts';
import { ownerSession } from '../timeline/owner-session.ts';
import { SaveConflict } from '../timeline/save-conflict.tsx';
import { SignOut } from '../timeline/sign-out.tsx';
import { syncRunner } from '../timeline/sync-runner.ts';
import { syncStorage } from '../timeline/sync-state.ts';
import {
  ContinueLatestConfirmation,
  DeleteConfirmation,
  type Deletion,
  TimelineStatusMessage,
  TimelineVersionList,
  TimelineVersionPreview,
} from '../timeline/timeline-views.tsx';
import { Alert } from '../ui/alert.tsx';
import { Button, ButtonLink } from '../ui/button.tsx';
import { PageHeading } from '../ui/heading.tsx';
import type { User } from '../user.ts';

const TIMELINE_FAILED =
  "We couldn't load your Resume timeline. Please try again.";
const DELETE_FAILED = "We couldn't delete this version. Please try again.";
const DELETE_ALL_FAILED =
  "We couldn't delete your saved data. Please try again.";
const TIMELINE_CHANGED =
  'Your Resume timeline changed on another device. Check it and try again.';
const LATEST_ATTEMPTS = 3;

export interface TimelinePageProps {
  navigate?: (path: string) => Promise<void>;
}

export function TimelinePage(handle: Handle<TimelinePageProps>) {
  let state: 'loading' | 'ready' | 'signed-out' | 'failed' = 'loading';
  let versions: ResumeVersion[] = [];
  let selectedId: string | undefined;
  let selectedFailed = false;
  let confirming = false;
  let pending = false;
  let deletion: Deletion | undefined;
  let deleteError = '';
  const resumes = new Map<string, User>();

  const render = () => (handle.signal.aborted ? undefined : handle.update());

  async function resumeOf(versionId: string) {
    const cached = resumes.get(versionId);
    if (cached) return cached;
    const snapshot = await readVersion(versionId, handle.signal);
    if (!snapshot.ok) return undefined;
    resumes.set(versionId, snapshot.value.resume);
    return snapshot.value.resume;
  }

  async function select(versionId: string) {
    selectedId = versionId;
    selectedFailed = false;
    await render();
    const resume = await resumeOf(versionId);
    if (handle.signal.aborted || selectedId !== versionId) return undefined;
    selectedFailed = !resume;
    await render();
    return resume;
  }

  async function load(quiet = false) {
    if (!quiet) {
      state = 'loading';
      await render();
    }
    const timeline = await readTimeline({}, handle.signal);
    if (handle.signal.aborted) return;
    if (!timeline.ok) {
      if (quiet && timeline.status !== 401) return;
      state = timeline.status === 401 ? 'signed-out' : 'failed';
      await render();
      return;
    }
    versions = timeline.value.versions.toReversed();
    state = 'ready';
    const kept =
      quiet && versions.some(({ id }) => id === selectedId)
        ? selectedId
        : versions.at(0)?.id;
    if (kept) await select(kept);
    else await render();
  }

  const localState = () =>
    JSON.stringify([
      sessionGeneration() ?? null,
      syncStorage.baseVersionId() ?? null,
      syncRunner.status(),
      readLocalWork(),
    ]);

  async function chooseLatest(
    confirmed: boolean,
  ): Promise<User | 'ask' | 'stay'> {
    for (let attempt = 0; attempt < LATEST_ATTEMPTS; attempt += 1) {
      await syncRunner.settled(handle.signal);
      const before = localState();
      const timeline = await readTimeline({}, handle.signal);
      if (handle.signal.aborted) return 'stay';
      if (!timeline.ok) {
        if (timeline.status === 401) state = 'signed-out';
        else deleteError = TIMELINE_FAILED;
        return 'stay';
      }
      versions = timeline.value.versions.toReversed();
      const latest = versions.at(0);
      if (!latest) return 'stay';
      if (localState() !== before) continue;
      const work = readLocalWork();
      const saved = syncStorage.status(work.resume) === 'saved';
      if (
        saved &&
        syncStorage.baseVersionId() === latest.id &&
        (work.hasDrafts || submittedSections(work.resume).length > 0)
      )
        return work.resume;
      if (!confirmed && hasUnsavedWork(work, saved)) return 'ask';
      const resume = await select(latest.id);
      if (handle.signal.aborted) return 'stay';
      if (localState() !== before) {
        confirmed = false;
        continue;
      }
      if (!resume || !adoptVersion(latest.id, resume, sessionGeneration())) {
        selectedFailed = true;
        return 'stay';
      }
      return resume;
    }
    deleteError = TIMELINE_CHANGED;
    return 'stay';
  }

  async function continueLatest(confirmed: boolean) {
    if (pending || !versions.length) return;
    pending = true;
    confirming = false;
    deleteError = '';
    await render();
    const outcome = await chooseLatest(confirmed);
    pending = false;
    if (handle.signal.aborted) return;
    if (typeof outcome === 'object') {
      await (handle.props.navigate ?? navigateTo)(editingPath(outcome));
      return;
    }
    confirming = outcome === 'ask';
    await render();
  }

  function askDelete(next: Deletion | undefined) {
    if (pending) return;
    deletion = next;
    deleteError = '';
    void render();
  }

  async function askDeleteAll(only: boolean) {
    if (pending) return;
    pending = true;
    deleteError = '';
    await render();
    const unsaved = await ownerSession.unsavedInBrowser();
    pending = false;
    if (handle.signal.aborted) return;
    deletion = { kind: 'all', only, unsaved };
    await render();
  }

  async function deleteAll() {
    if (pending) return;
    pending = true;
    deleteError = '';
    await render();
    const deleted = await ownerSession.deleteAll(handle.props.navigate);
    pending = false;
    if (!deleted) deleteError = DELETE_ALL_FAILED;
    await render();
  }

  async function followPromoted(
    promoted: ResumeVersion,
    generation: string | undefined,
  ) {
    if (!syncStorage.signedIn()) return;
    const resume = await resumeOf(promoted.id);
    if (handle.signal.aborted || !resume) return;
    adoptVersion(promoted.id, resume, generation);
  }

  async function deleteOne(version: ResumeVersion) {
    const latest = versions.at(0);
    if (pending || !latest) return;
    pending = true;
    deleteError = '';
    await render();
    const generation = sessionGeneration();
    const deleted = await deleteVersion(version.id, latest.id, handle.signal);
    if (handle.signal.aborted) return;
    pending = false;
    if (!deleted.ok) {
      if ([404, 409, 412].includes(deleted.status ?? 0)) {
        deletion = undefined;
        await load();
        deleteError = TIMELINE_CHANGED;
      } else deleteError = DELETE_FAILED;
      await render();
      return;
    }
    deletion = undefined;
    versions = versions.filter(({ id }) => id !== version.id);
    resumes.delete(version.id);
    if (version.id === latest.id)
      await followPromoted(deleted.value.latest, generation);
    if (handle.signal.aborted) return;
    if (selectedId === version.id) await select(deleted.value.latest.id);
    else await render();
  }

  function forget() {
    resumes.clear();
    versions = [];
    selectedId = undefined;
    deletion = undefined;
    confirming = false;
    state = 'signed-out';
    void render();
  }

  handle.queueTask(() => {
    let previous = syncRunner.status();
    void load();
    handle.signal.addEventListener(
      'abort',
      ownerSession.subscribe(() => {
        if (!handle.signal.aborted && !syncStorage.signedIn()) forget();
      }),
    );
    handle.signal.addEventListener(
      'abort',
      syncRunner.subscribe(() => {
        if (handle.signal.aborted) return;
        const status = syncRunner.status();
        const landed =
          status === 'saved' &&
          (previous === 'saving' || previous === 'conflict');
        previous = status;
        if (landed && state === 'ready') void load(true);
        else void render();
      }),
    );
  });

  return () => {
    if (state === 'loading')
      return (
        <section className="mx-auto max-w-xl py-16 text-center">
          <PageHeading title="Resume timeline" />
          <p role="status" className="text-sm text-slate-600">
            Loading your Resume timeline…
          </p>
        </section>
      );
    if (state === 'signed-out')
      return (
        <TimelineStatusMessage
          text="Sign in to see your Resume timeline."
          action={<ButtonLink href="/">Continue my resume</ButtonLink>}
        />
      );
    if (state === 'failed')
      return (
        <section className="mx-auto max-w-xl space-y-4 py-16 text-center">
          <PageHeading title="Resume timeline" />
          <Alert tone="error">{TIMELINE_FAILED}</Alert>
          <Button mix={on('click', () => void load())}>Try again</Button>
        </section>
      );
    const latest = versions.at(0);
    if (!latest)
      return (
        <TimelineStatusMessage
          text="No saved resume yet."
          action={
            <ButtonLink href={stepPath('info')}>Start my resume</ButtonLink>
          }
        />
      );
    const selected =
      versions.find((version) => version.id === selectedId) ?? latest;
    const resume = resumes.get(selected.id);
    return (
      <section className="mx-auto max-w-6xl pb-16">
        <div className="mb-6 flex flex-wrap items-center justify-between gap-4 border-b border-slate-200 pb-4">
          <h1 className="text-3xl font-bold text-slate-900">Resume timeline</h1>
          <div className="flex flex-wrap items-center gap-3">
            <Button
              disabled={pending}
              mix={on('click', () => void continueLatest(false))}
            >
              Continue editing latest
            </Button>
            <SignOut navigate={handle.props.navigate} />
            <Button
              variant="outline"
              data-delete-all
              disabled={pending}
              mix={on('click', () => void askDeleteAll(false))}
            >
              Delete all saved data…
            </Button>
          </div>
        </div>
        {deleteError ? (
          <div className="mb-6">
            <Alert tone="error">{deleteError}</Alert>
          </div>
        ) : null}
        {deletion ? (
          <DeleteConfirmation
            deletion={deletion}
            latestId={latest.id}
            only={versions.length === 1}
            pending={pending}
            onDeleteVersion={(version) => void deleteOne(version)}
            onDeleteAll={() => void deleteAll()}
            onCancel={() => askDelete(undefined)}
          />
        ) : null}
        {syncRunner.status() === 'conflict' ? (
          <div className="mb-6 rounded-xl border border-amber-300 bg-amber-50 px-4 pb-4">
            <SaveConflict onTimeline reload={() => {}} />
          </div>
        ) : null}
        {confirming ? (
          <ContinueLatestConfirmation
            onContinue={() => void continueLatest(true)}
            onCancel={() => {
              confirming = false;
              void render();
            }}
          />
        ) : null}
        <div className="grid grid-cols-1 gap-6 lg:grid-cols-[19rem_minmax(0,1fr)]">
          <TimelineVersionList
            versions={versions}
            latestId={latest.id}
            selectedId={selected.id}
            pending={pending}
            onSelect={(versionId) => void select(versionId)}
            onRequestDelete={(version, only) =>
              only
                ? void askDeleteAll(true)
                : askDelete({ kind: 'version', version })
            }
          />
          <TimelineVersionPreview
            selected={selected}
            isLatest={selected.id === latest.id}
            failed={selectedFailed}
            resume={resume}
          />
        </div>
      </section>
    );
  };
}
