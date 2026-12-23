import { expect, test } from 'bun:test';
import { experience, info, summaryUser } from '../test/builder-fixtures.ts';
import { captureFetchBodies } from '../test/capture-fetch.ts';
import {
  expectNoSensitiveValues,
  SENSITIVE_URL,
} from '../test/sensitive-reports.ts';
import { createSessionStorageMock } from '../test/storage.ts';
import { openJobSearchTab } from './jobs/tab-state.ts';
import { JOB_SEARCH_KEY } from './jobs/tab-storage.ts';
import { COMPLETION_TIMER_KEY } from './resume/completion-timer.ts';
import {
  BACKUP_KEY,
  createUserStorage,
  STORAGE_KEY,
  serializePrompt,
} from './user.ts';

function setup() {
  const mock = createSessionStorageMock();
  const events: string[] = [];
  return {
    mock,
    events,
    storage: createUserStorage(
      () => mock,
      (message) => {
        events.push(message);
      },
    ),
  };
}
test('envelope round trip creates User on first write, keeps Drafts, and drops userId', () => {
  const { mock, storage } = setup();
  storage.write('info', { ...info, userId: 'old' } as typeof info);
  storage.write('experience', experience);
  storage.writeDraft('education', { schoolName: 'typed' });
  expect(storage.read()).toMatchObject({
    ok: true,
    value: {
      version: 1,
      user: { info, experience },
      drafts: { education: { schoolName: 'typed' } },
    },
  });
  expect(mock.getItem(STORAGE_KEY)).not.toContain('userId');
  expect(JSON.parse(mock.getItem(STORAGE_KEY)!).timestamp).toMatch(/^\d{4}-/);
});
test('salvage drops only invalid Sections and Drafts and reports once across repeated reads', () => {
  const { mock, storage, events } = setup();
  mock.setItem(
    STORAGE_KEY,
    JSON.stringify({
      version: 0,
      timestamp: new Date().toISOString(),
      user: { ...summaryUser, summary: { summary: 3 } },
      drafts: {
        experience: { jobTitle: 3 },
        education: { schoolName: 'kept' },
      },
    }),
  );
  expect(storage.read()).toMatchObject({
    value: { user: summaryUser, drafts: { education: { schoolName: 'kept' } } },
  });
  storage.read();
  expect(events).toHaveLength(1);
});
test('a valid stored User and Drafts read back unchanged without a report', () => {
  const { mock, storage, events } = setup();
  const timestamp = '2026-10-14T05:44:41.000Z';
  const user = {
    ...summaryUser,
    education: [
      {
        educationId: 'school-1',
        schoolName: 'College',
        educationLevel: 'Bachelors' as const,
        degree: 'BA',
        location: 'Austin',
        graduationDate: '2020',
        currentlyEnrolled: false,
      },
    ],
    skills: { expertRecommended: ['Typing'], other: [] },
  };
  const drafts = {
    experience: { jobId: 'job-2', jobTitle: 'typed' },
    education: { educationId: 'school-2', educationLevel: 'GED' as const },
  };
  const raw = JSON.stringify({ version: 1, timestamp, user, drafts });
  mock.setItem(STORAGE_KEY, raw);
  expect(storage.read()).toEqual({
    ok: true,
    value: { version: 1, timestamp, user, drafts },
  });
  expect(mock.getItem(STORAGE_KEY)).toBe(raw);
  expect(events).toHaveLength(0);
});
test('salvage drops a stored education with an unknown level', () => {
  const { mock, storage, events } = setup();
  mock.setItem(
    STORAGE_KEY,
    JSON.stringify({
      version: 1,
      timestamp: new Date().toISOString(),
      user: {
        info,
        education: [{ educationId: 'school-1', educationLevel: 'Nope' }],
      },
      drafts: {},
    }),
  );
  expect(storage.read()).toMatchObject({ value: { user: { info } } });
  expect(storage.read()).not.toMatchObject({
    value: { user: { education: expect.anything() } },
  });
  expect(events).toHaveLength(1);
});
test('an envelope without an ISO timestamp is backed up and replaced', () => {
  const { mock, storage, events } = setup();
  const raw = JSON.stringify({
    version: 1,
    timestamp: 'yesterday',
    user: { info },
    drafts: {},
  });
  mock.setItem(STORAGE_KEY, raw);
  expect(storage.read()).toMatchObject({ value: { user: {}, drafts: {} } });
  expect(mock.getItem(BACKUP_KEY)).toBe(raw);
  expect(events).toHaveLength(1);
});
test('unparseable envelope is backed up, replaced by a fresh User, and reported once without content', () => {
  const { mock, storage, events } = setup();
  const raw = '{private content';
  mock.setItem(STORAGE_KEY, raw);
  expect(storage.read()).toMatchObject({ value: { user: {}, drafts: {} } });
  expect(mock.getItem(BACKUP_KEY)).toBe(raw);
  storage.read();
  expect(events).toHaveLength(1);
  expect(events[0]).not.toContain(raw);
});
test('the default storage telemetry sends a route-pattern URL', async () => {
  const originalFetch = globalThis.fetch;
  const previousUrl = window.location.href;
  const { happyDOM } = window as unknown as {
    happyDOM: { setURL(url: string): void };
  };
  try {
    const bodies = captureFetchBodies();
    happyDOM.setURL(SENSITIVE_URL);
    const mock = createSessionStorageMock();
    mock.setItem(STORAGE_KEY, '{private content');
    createUserStorage(() => mock).read();
    await new Promise((done) => setTimeout(done, 0));
    expect(bodies).toHaveLength(1);
    expectNoSensitiveValues(bodies[0] ?? '');
    expect(JSON.parse(bodies[0] ?? '{}').url).toBe(
      'https://app.invalid/summary',
    );
  } finally {
    globalThis.fetch = originalFetch;
    happyDOM.setURL(previousUrl);
  }
});
test('quota or inaccessible storage returns a failed Result', () => {
  const { mock, storage } = setup();
  mock.setItem = () => {
    throw new Error('quota');
  };
  expect(storage.write('info', info)).toEqual({ ok: false, error: 'storage' });
  expect(mock.getItem(STORAGE_KEY)).toBeNull();
  expect(
    createUserStorage(() => {
      throw new Error('blocked');
    }).read(),
  ).toEqual({ ok: false, error: 'storage' });
});
test('prompt serializer uses stored experience and escapes answer markup', () => {
  expect(serializePrompt({})).toBeUndefined();
  expect(
    serializePrompt({
      experience: [{ ...experience[0], jobTitle: '<Developer & engineer>' }],
    }),
  ).toContain('<jobTitle>&lt;Developer &amp; engineer&gt;</jobTitle>');
  expect(serializePrompt(summaryUser)).toContain(
    '<detail1>Built reliable software</detail1>',
  );
});

test('entry commits use stable identity, keep other entries, and clear only their Draft', () => {
  const { storage } = setup();
  storage.writeEntry('experience', experience[0]);
  storage.writeEntry('experience', {
    ...experience[0],
    jobId: 'job-2',
    employer: 'Second',
  });
  storage.seedDraft('experience', 'job-1');
  storage.writeDraft('education', { schoolName: 'Unsaved school' });
  storage.writeEntry('experience', { ...experience[0], employer: 'Updated' });
  expect(storage.read()).toMatchObject({
    value: {
      user: {
        experience: [
          { jobId: 'job-1', employer: 'Updated' },
          { jobId: 'job-2', employer: 'Second' },
        ],
      },
      drafts: { education: { schoolName: 'Unsaved school' } },
    },
  });
  storage.writeEntry('education', {
    educationId: 'school-1',
    schoolName: 'First',
  });
  storage.writeEntry('education', {
    educationId: 'school-2',
    schoolName: 'Second',
  });
  storage.seedDraft('education', 'school-1');
  storage.writeEntry('education', {
    educationId: 'school-1',
    schoolName: 'Updated school',
  });
  expect(storage.read()).toMatchObject({
    value: {
      user: {
        education: [
          { educationId: 'school-1', schoolName: 'Updated school' },
          { educationId: 'school-2', schoolName: 'Second' },
        ],
      },
      drafts: {},
    },
  });
});
test('a failed entry commit preserves both the User and its Draft', () => {
  const { mock, storage } = setup();
  storage.writeEntry('experience', experience[0]);
  storage.seedDraft('experience', 'job-1');
  const before = mock.getItem(STORAGE_KEY);
  mock.setItem = () => {
    throw new Error('quota');
  };
  expect(
    storage.writeEntry('experience', { ...experience[0], employer: 'Updated' })
      .ok,
  ).toBe(false);
  expect(mock.getItem(STORAGE_KEY)).toBe(before);
});

test('education Draft survives reload, keeps its identity on edit, and clears only on a successful commit', () => {
  const { mock, storage } = setup();
  const educationId = crypto.randomUUID();
  storage.writeDraft('education', {
    educationId,
    educationLevel: 'Certificate',
    schoolName: 'Half finished',
  });
  const reloaded = createUserStorage(
    () => mock,
    () => {},
  );
  expect(reloaded.read()).toMatchObject({
    value: {
      drafts: { education: { educationId, schoolName: 'Half finished' } },
    },
  });
  storage.writeEntry('education', { educationId, schoolName: 'Committed' });
  let saved = storage.read();
  if (!saved.ok) throw Error('read');
  expect(saved.value.drafts.education).toBeUndefined();
  expect(storage.seedDraft('education', educationId).ok).toBe(true);
  expect(
    storage.writeEntry('education', { educationId, schoolName: 'Edited' }).ok,
  ).toBe(true);
  saved = storage.read();
  if (!saved.ok) throw Error('read');
  expect(saved.value.user.education).toEqual([
    { educationId, schoolName: 'Edited' },
  ]);
  storage.seedDraft('education', educationId);
  const before = mock.getItem(STORAGE_KEY);
  mock.setItem = () => {
    throw Error('quota');
  };
  expect(
    storage.writeEntry('education', { educationId, schoolName: 'Unsaved' }).ok,
  ).toBe(false);
  expect(mock.getItem(STORAGE_KEY)).toBe(before);
});
test('an entry commit past the Section cap is refused and preserves the User', () => {
  const { storage } = setup();
  const schools = ['a', 'b', 'c'].map((educationId) => ({ educationId }));
  storage.write('education', schools);
  expect(storage.writeEntry('education', { educationId: 'd' })).toEqual({
    ok: false,
    error: 'validation',
  });
  expect(storage.read()).toMatchObject({
    value: { user: { education: schools } },
  });
  expect(
    storage.writeEntry('education', { educationId: 'c', schoolName: 'C' }).ok,
  ).toBe(true);
});

test('replacing the User swaps every Section, drops the Drafts, and refuses an invalid User', () => {
  const { mock, storage } = setup();
  storage.write('info', info);
  storage.write('experience', experience);
  storage.writeDraft('education', { schoolName: 'typed' });

  const saved = {
    summary: { summary: 'x'.repeat(60) },
    skills: summaryUser.skills,
  };
  expect(storage.replace(saved)).toMatchObject({ ok: true });
  expect(storage.read()).toMatchObject({ ok: true, value: { drafts: {} } });
  expect(JSON.parse(mock.getItem(STORAGE_KEY)!).user).toEqual(saved);

  const before = mock.getItem(STORAGE_KEY);
  expect(storage.replace({ summary: { summary: 'x'.repeat(2_001) } })).toEqual({
    ok: false,
    error: 'validation',
  });
  expect(mock.getItem(STORAGE_KEY)).toBe(before);
});

test('a User stored before the caps keeps its over-cap Sections on read, and its entries stay editable and deletable', () => {
  const { mock, storage, events } = setup();
  const jobs = Array.from({ length: 16 }, (_, index) => ({
    ...experience[0],
    jobId: `job-${index}`,
  }));
  const schools = ['a', 'b', 'c', 'd'].map((educationId) => ({ educationId }));
  const summaryText = { summary: 'x'.repeat(2_001) };
  const raw = JSON.stringify({
    version: 1,
    timestamp: '2026-10-14T05:44:41.000Z',
    user: { experience: jobs, education: schools, summary: summaryText },
    drafts: {},
  });
  mock.setItem(STORAGE_KEY, raw);
  expect(storage.read()).toMatchObject({
    ok: true,
    value: {
      user: { experience: jobs, education: schools, summary: summaryText },
    },
  });
  expect(mock.getItem(STORAGE_KEY)).toBe(raw);
  expect(events).toHaveLength(0);
  expect(storage.writeEntry('education', { educationId: 'e' }).ok).toBe(false);
  expect(
    storage.writeEntry('education', { educationId: 'a', schoolName: 'A' }).ok,
  ).toBe(true);
  expect(storage.deleteEntry('experience', 'job-0').ok).toBe(true);
  expect(storage.read()).toMatchObject({
    value: {
      user: {
        experience: jobs.slice(1),
        education: [{ educationId: 'a', schoolName: 'A' }, ...schools.slice(1)],
      },
    },
  });
});

function openWorkbenchTab() {
  const tab = openJobSearchTab();
  return {
    canSave() {
      tab.save(tab.restored);
      const saved = window.sessionStorage.getItem(JOB_SEARCH_KEY) !== null;
      window.sessionStorage.removeItem(JOB_SEARCH_KEY);
      return saved;
    },
  };
}

test('clearing or replacing the User also wipes the job search, and a refused replacement or an edit keeps it', () => {
  const { mock, storage } = setup();
  const saved = { summary: { summary: 'x'.repeat(60) } };

  storage.write('info', info);
  mock.setItem(JOB_SEARCH_KEY, 'shortlist');
  mock.setItem(COMPLETION_TIMER_KEY, 'timer');
  storage.write('info', info);
  expect(storage.replace({ summary: { summary: 'x'.repeat(2_001) } }).ok).toBe(
    false,
  );
  expect(mock.getItem(JOB_SEARCH_KEY)).toBe('shortlist');

  expect(storage.replace(saved).ok).toBe(true);
  expect(mock.getItem(JOB_SEARCH_KEY)).toBeNull();
  expect(mock.getItem(COMPLETION_TIMER_KEY)).toBeNull();

  mock.setItem(JOB_SEARCH_KEY, 'shortlist');
  mock.setItem(COMPLETION_TIMER_KEY, 'timer');
  storage.clear();
  expect(mock.getItem(COMPLETION_TIMER_KEY)).toBeNull();
  expect(mock.getItem(JOB_SEARCH_KEY)).toBeNull();
  expect(mock.getItem(STORAGE_KEY)).toBeNull();
});

test.each([
  ['cannot be parsed', '{private content'],
  [
    'lost an invalid Section',
    JSON.stringify({
      version: 1,
      timestamp: '2026-10-14T05:44:41.000Z',
      user: { info, summary: { summary: 3 } },
      drafts: {},
    }),
  ],
  [
    'has another version',
    JSON.stringify({
      version: 0,
      timestamp: '2026-10-14T05:44:41.000Z',
      user: { info },
      drafts: {},
    }),
  ],
])(
  'a stored User that %s takes the job search with it, once, and keeps the completion timer',
  (_name, stored) => {
    const { mock, storage } = setup();
    mock.setItem(STORAGE_KEY, stored);
    mock.setItem(JOB_SEARCH_KEY, 'shortlist');
    mock.setItem(COMPLETION_TIMER_KEY, 'timer');
    const workbench = openWorkbenchTab();
    expect(storage.read().ok).toBe(true);
    expect(mock.getItem(JOB_SEARCH_KEY)).toBeNull();
    expect(mock.getItem(COMPLETION_TIMER_KEY)).toBe('timer');
    expect(workbench.canSave()).toBe(false);

    mock.setItem(JOB_SEARCH_KEY, 'new shortlist');
    storage.read();
    expect(mock.getItem(JOB_SEARCH_KEY)).toBe('new shortlist');
  },
);

test('reading a valid User keeps the job search', () => {
  const { mock, storage } = setup();
  storage.write('info', info);
  mock.setItem(JOB_SEARCH_KEY, 'shortlist');
  const workbench = openWorkbenchTab();
  storage.read();
  storage.write('info', info);
  expect(mock.getItem(JOB_SEARCH_KEY)).toBe('shortlist');
  expect(workbench.canSave()).toBe(true);
});

test('a job search left without its User is wiped by the next read, and an empty tab is left alone', () => {
  const { mock, storage } = setup();
  const workbench = openWorkbenchTab();
  storage.read();
  expect(workbench.canSave()).toBe(true);

  mock.setItem(JOB_SEARCH_KEY, 'shortlist');
  expect(storage.read()).toMatchObject({ ok: true, value: { user: {} } });
  expect(mock.getItem(JOB_SEARCH_KEY)).toBeNull();
  expect(workbench.canSave()).toBe(false);
  const next = openWorkbenchTab();
  storage.read();
  expect(next.canSave()).toBe(true);
});

test('clearing the User closes an open job search even when tab storage is blocked', () => {
  const storage = createUserStorage(() => {
    throw new DOMException('blocked', 'SecurityError');
  });
  const workbench = openWorkbenchTab();
  storage.clear();
  expect(workbench.canSave()).toBe(false);
});
