import { type Handle, navigate as navigateTo, on } from 'remix/component';
import type { RemixNode } from 'remix/component/jsx-runtime';
import { submittedSections } from '../../shared/resumeDiff.ts';
import type { ResumeVersion } from '../../shared/schemas/timeline.ts';
import { deleteVersion, readTimeline, readVersion } from '../api.ts';
import { createOutline } from '../resume/outline.ts';
import { Preview } from '../resume/preview.tsx';
import { editingPath, stepPath } from '../steps.ts';
import { adoptVersion, sessionGeneration } from '../timeline/adopt.ts';
import { hasUnsavedWork, readLocalWork } from '../timeline/local-work.ts';
import {
  ownerSession,
  UNSAVED_ELSEWHERE,
  type UnsavedInBrowser,
} from '../timeline/owner-session.ts';
import { SaveConflict } from '../timeline/save-conflict.tsx';
import { SavedAt } from '../timeline/saved-at.tsx';
import { SignOut } from '../timeline/sign-out.tsx';
import { syncRunner } from '../timeline/sync-runner.ts';
import { syncStorage } from '../timeline/sync-state.ts';
import { Alert } from '../ui/alert.tsx';
import { Button, ButtonLink } from '../ui/button.tsx';
import { cardClass } from '../ui/card.tsx';
import { PageHeading } from '../ui/heading.tsx';
import type { User } from '../user.ts';

const TIMELINE_FAILED =
  "We couldn't load your Resume timeline. Please try again.";
const VERSION_FAILED =
  "We couldn't load this Resume version. Please try again.";
const DELETE_FAILED = "We couldn't delete this version. Please try again.";
const DELETE_ALL_FAILED =
  "We couldn't delete your saved data. Please try again.";
const TIMELINE_CHANGED =
  'Your Resume timeline changed on another device. Check it and try again.';
const LATEST_ATTEMPTS = 3;
const DELETE_ALL_WARNING =
  'This permanently deletes your Resume timeline, every saved version and your sign-in email, signs you out on every device, and clears your resume from this browser. It cannot be undone.';

const UNSAVED_HERE =
  'This tab has work that is not saved yet, such as an unfinished entry or a field you have not submitted, and it is lost too.';

type Deletion =
  | { kind: 'version'; version: ResumeVersion }
  | { kind: 'all'; only: boolean; unsaved?: UnsavedInBrowser };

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

  function unsavedWarning(found: UnsavedInBrowser | undefined) {
    if (!found) return '';
    return [
      found.here ? UNSAVED_HERE : '',
      found.elsewhere === 'none' ? '' : UNSAVED_ELSEWHERE[found.elsewhere],
    ]
      .filter(Boolean)
      .map((line) => `${line} `)
      .join('');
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

  function confirmation(only: boolean) {
    if (!deletion) return null;
    const all = deletion.kind === 'all';
    const version = deletion.kind === 'version' ? deletion.version : undefined;
    return (
      <div
        role="group"
        aria-label={all ? 'Delete all saved data' : 'Delete version'}
        data-confirm-delete={all ? 'all' : version?.id}
        className="mb-6 space-y-3 rounded-xl border border-rose-300 bg-rose-50 p-4"
      >
        <p className="text-sm text-slate-900">
          {deletion.kind === 'all' && deletion.only
            ? 'This is your only saved version, so it cannot be deleted on its own. You can delete all saved data instead. '
            : ''}
          {deletion.kind === 'all' ? unsavedWarning(deletion.unsaved) : ''}
          {all
            ? DELETE_ALL_WARNING
            : version?.id === versions.at(0)?.id
              ? 'Delete your latest version? The version before it becomes Latest and this tab goes back to it, so changes made since are lost. It cannot be undone.'
              : 'Delete this version? Latest and what you are editing stay as they are. It cannot be undone.'}
        </p>
        <div className="flex flex-wrap gap-3">
          <Button
            variant="dark"
            disabled={pending}
            mix={on('click', () =>
              version ? void deleteOne(version) : void deleteAll(),
            )}
          >
            {all ? 'Delete all saved data' : 'Delete version'}
          </Button>
          <Button
            variant="outline"
            disabled={pending}
            mix={on('click', () => askDelete(undefined))}
          >
            {only && all ? 'Keep my saved data' : 'Cancel'}
          </Button>
        </div>
      </div>
    );
  }

  function message(text: string, action: RemixNode) {
    return (
      <section className="mx-auto max-w-xl py-16 text-center">
        <PageHeading title="Resume timeline" subtitle={text} />
        <div className="mt-6 flex justify-center">{action}</div>
      </section>
    );
  }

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
      return message(
        'Sign in to see your Resume timeline.',
        <ButtonLink href="/">Continue my resume</ButtonLink>,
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
      return message(
        'No saved resume yet.',
        <ButtonLink href={stepPath('info')}>Start my resume</ButtonLink>,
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
        {confirmation(versions.length === 1)}
        {syncRunner.status() === 'conflict' ? (
          <div className="mb-6 rounded-xl border border-amber-300 bg-amber-50 px-4 pb-4">
            <SaveConflict onTimeline reload={() => {}} />
          </div>
        ) : null}
        {confirming ? (
          <div
            data-confirm-continue
            className="mb-6 space-y-3 rounded-xl border border-amber-300 bg-amber-50 p-4"
          >
            <p className="text-sm text-slate-800">
              This tab has changes that are not saved. Continuing replaces them
              with your latest saved version.
            </p>
            <div className="flex flex-wrap gap-3">
              <Button
                variant="dark"
                mix={on('click', () => void continueLatest(true))}
              >
                Replace and continue
              </Button>
              <Button
                variant="outline"
                mix={on('click', () => {
                  confirming = false;
                  void render();
                })}
              >
                Keep my changes
              </Button>
            </div>
          </div>
        ) : null}
        <div className="grid grid-cols-1 gap-6 lg:grid-cols-[19rem_minmax(0,1fr)]">
          <ol aria-label="Resume versions" className="space-y-2">
            {versions.map((version) => {
              const isSelected = version.id === selected.id;
              return (
                <li key={version.id} className="relative">
                  <button
                    type="button"
                    data-version={version.id}
                    aria-pressed={isSelected ? 'true' : 'false'}
                    className={`w-full cursor-pointer rounded-xl border p-3.5 text-left transition-colors focus-visible:ring-2 focus-visible:ring-blue-500 focus-visible:outline-none ${
                      isSelected
                        ? 'border-blue-600 bg-blue-50/70 shadow-sm'
                        : 'border-slate-200 bg-white hover:border-slate-300'
                    }`}
                    mix={on('click', () => void select(version.id))}
                  >
                    <span className="flex items-center justify-between gap-2">
                      <span className="text-sm font-semibold text-slate-900">
                        <SavedAt createdAt={version.createdAt} />
                      </span>
                      {version.id === latest.id ? (
                        <span
                          data-latest
                          className="rounded bg-blue-600 px-2 py-0.5 text-xs font-bold text-white"
                        >
                          Latest
                        </span>
                      ) : null}
                    </span>
                    <span className="mt-1.5 block pr-14 text-xs text-slate-600">
                      {version.description}
                    </span>
                  </button>
                  <button
                    type="button"
                    data-delete-version={version.id}
                    disabled={pending}
                    className="absolute right-3 bottom-3 cursor-pointer rounded text-xs font-medium text-rose-700 underline-offset-2 hover:underline focus-visible:ring-2 focus-visible:ring-rose-500 focus-visible:outline-none"
                    mix={on('click', () =>
                      versions.length === 1
                        ? void askDeleteAll(true)
                        : askDelete({ kind: 'version', version }),
                    )}
                  >
                    Delete
                    <span className="sr-only">
                      {' '}
                      version saved <SavedAt createdAt={version.createdAt} />
                    </span>
                  </button>
                </li>
              );
            })}
          </ol>
          <div className="space-y-3">
            <div className="flex items-center justify-between rounded-lg border border-slate-200 bg-slate-50 px-4 py-2 text-sm">
              <span className="font-medium text-slate-800">
                <SavedAt createdAt={selected.createdAt} />
              </span>
              <span
                data-viewing
                className="rounded bg-slate-200 px-2 py-0.5 text-xs font-medium text-slate-700"
              >
                {selected.id === latest.id ? 'Latest' : 'Earlier version'}
              </span>
            </div>
            {selectedFailed ? (
              <Alert tone="error">{VERSION_FAILED}</Alert>
            ) : resume ? (
              <div className={cardClass('outlined', 'bg-white p-8')}>
                <Preview outline={createOutline(resume)} readOnly />
              </div>
            ) : (
              <p role="status" className="text-sm text-slate-600">
                Loading this Resume version…
              </p>
            )}
          </div>
        </div>
      </section>
    );
  };
}
