import { expect, test } from 'bun:test';
import { summaryUser } from '../../test/builder-fixtures.ts';
import { createSessionStorageMock } from '../../test/storage.ts';
import { createSyncStorage, SYNC_KEY } from './sync-state.ts';

test('an anonymous tab is not saved and keeps no sync metadata', () => {
  const storage = createSessionStorageMock();
  const sync = createSyncStorage(() => storage);
  expect(sync.status(summaryUser)).toBe('not-saved');
  expect(sync.signedIn()).toBe(false);
  expect(storage.getItem(SYNC_KEY)).toBeNull();
});

test('a signed-in tab is unsaved until a Resume version is confirmed', () => {
  const storage = createSessionStorageMock();
  const sync = createSyncStorage(() => storage);
  sync.signIn();
  expect(sync.signedIn()).toBe(true);
  expect(sync.status(summaryUser)).toBe('unsaved');

  sync.markSaved('version-1', summaryUser);
  expect(sync.baseVersionId()).toBe('version-1');
  expect(sync.status(summaryUser)).toBe('saved');
  expect(sync.status(structuredClone(summaryUser))).toBe('saved');
  expect(
    sync.status({ ...summaryUser, summary: { summary: 'A new summary.' } }),
  ).toBe('unsaved');
});

test('an edit that is undone reads as saved again', () => {
  const sync = createSyncStorage(createStorage());
  sync.markSaved('version-1', summaryUser);
  const edited = {
    ...summaryUser,
    skills: { expertRecommended: ['TypeScript', 'Rust'], other: [] },
  };
  expect(sync.status(edited)).toBe('unsaved');
  expect(sync.status({ ...edited, skills: summaryUser.skills })).toBe('saved');
});

test('sync metadata holds no Resume content', () => {
  const storage = createSessionStorageMock();
  const sync = createSyncStorage(() => storage);
  sync.markSaved('version-1', summaryUser);
  const raw = storage.getItem(SYNC_KEY) ?? '';
  expect(raw.length).toBeLessThan(120);
  for (const value of ['Ada', 'Lovelace', 'ada@example.com', 'Developer'])
    expect(raw).not.toContain(value);
});

test('unreadable sync metadata reads as not saved', () => {
  const storage = createSessionStorageMock();
  storage.setItem(SYNC_KEY, '{not json');
  expect(createSyncStorage(() => storage).status(summaryUser)).toBe(
    'not-saved',
  );
});

test('a storage failure reports that nothing was recorded', () => {
  const sync = createSyncStorage(() => {
    throw new Error('blocked');
  });
  expect(sync.signIn()).toBe(false);
  expect(sync.markSaved('version-1', summaryUser)).toBe(false);
  expect(sync.status(summaryUser)).toBe('not-saved');
});

test('rebasing clears the pending save so the next plan mints a fresh save id', () => {
  const sync = createSyncStorage(createStorage());
  sync.markSaved('version-1', summaryUser);
  const edited = { ...summaryUser, summary: { summary: 'Updated summary.' } };
  const first = sync.planSave(edited, () => 'save-1');
  expect(first).toMatchObject({ saveId: 'save-1', baseVersionId: 'version-1' });

  expect(sync.rebase('version-2')).toBe(true);
  const second = sync.planSave(edited, () => 'save-2');
  expect(second).toMatchObject({
    saveId: 'save-2',
    previousSaveId: undefined,
    supersededSaveIds: undefined,
    baseVersionId: 'version-2',
  });
});

test('planSave refuses to send an empty first save, even after an unconfirmed first save loses all Sections', () => {
  const storage = createSessionStorageMock();
  const sync = createSyncStorage(() => storage);
  sync.signIn();

  expect(sync.planSave({}, () => 'empty-0')).toBeUndefined();

  const first = sync.planSave(summaryUser, () => 'save-1');
  expect(first).toEqual(
    expect.objectContaining({ saveId: 'save-1', baseVersionId: undefined }),
  );
  const rawBefore = storage.getItem(SYNC_KEY);

  expect(sync.planSave({}, () => 'save-2')).toBeUndefined();
  expect(storage.getItem(SYNC_KEY)).toBe(rawBefore);
});

function createStorage() {
  const storage = createSessionStorageMock();
  return () => storage;
}
