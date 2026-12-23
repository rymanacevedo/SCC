import { afterEach, beforeEach, expect, test } from 'bun:test';
import { render } from 'remix/component/test';
import {
  interactions,
  jsonReply,
  modal,
  OWNER_TAG,
  stubApi,
} from '../../test/api-stub.ts';
import { info, summary, summaryUser } from '../../test/builder-fixtures.ts';
import { flags } from '../flags.ts';
import { createOutline } from '../resume/outline.ts';
import { syncRunner } from '../timeline/sync-runner.ts';
import { type User, userStorage } from '../user.ts';
import { ResumePage } from './resume.tsx';

let api: ReturnType<typeof stubApi>;
const cleanups: (() => void)[] = [];

async function serveJobSearch(on: boolean) {
  api.replies['/api/flags'] = [jsonReply({ flags: { jobSearchDemo: on } })];
  await flags.load();
}

beforeEach(async () => {
  api = stubApi();
  window.sessionStorage.clear();
  await serveJobSearch(true);
});
afterEach(async () => {
  for (const cleanup of cleanups.splice(0)) cleanup();
  syncRunner.stop();
  await serveJobSearch(false);
  api.restore();
  window.sessionStorage.clear();
});

function openPreview(user: User = summaryUser) {
  userStorage.replace(user);
  const view = render(<ResumePage outline={createOutline(user)} user={user} />);
  cleanups.push(() => view.cleanup());
  modal(view.container.querySelector('dialog')!);
  return {
    ...interactions(view),
    jobLinks: () => view.container.querySelectorAll('a[href="/jobs"]').length,
  };
}

test('a Resume with only Info does not offer job search', () => {
  expect(openPreview({ info }).jobLinks()).toBe(0);
});

for (const [label, section] of [
  ['Experience', { experience: summaryUser.experience }],
  ['Education', { education: summaryUser.education }],
  ['Skills', { skills: summaryUser.skills }],
  ['Summary', { summary: { summary } }],
] as const) {
  test(`a Resume with Info and ${label} offers job search`, () => {
    expect(openPreview({ info, ...section }).jobLinks()).toBe(1);
  });
}

const WITH_CALLOUT = 2;

function recordDownloads() {
  const createObjectURL = URL.createObjectURL.bind(URL);
  let downloads = 0;
  URL.createObjectURL = (blob: Blob) => {
    downloads += 1;
    return createObjectURL(blob);
  };
  cleanups.push(() => {
    URL.createObjectURL = createObjectURL;
  });
  return () => downloads;
}

async function exportAs(
  page: ReturnType<typeof openPreview>,
  format: 'PDF' | 'DOCX',
) {
  await page.click(`Export ${format}`);
  const deadline = Date.now() + 2_000;
  while (page.button(`Export ${format}`)?.disabled && Date.now() < deadline)
    await page.settle();
}

for (const format of ['PDF', 'DOCX'] as const) {
  test(`a completed ${format} Export reveals the job-search callout, and dismissing it lasts for the visit`, async () => {
    const downloads = recordDownloads();
    const page = openPreview();
    expect(page.jobLinks()).toBe(1);

    await exportAs(page, format);
    expect(downloads()).toBe(1);
    expect(page.jobLinks()).toBe(WITH_CALLOUT);

    await page.click('Dismiss');
    expect(page.jobLinks()).toBe(1);
    await exportAs(page, format);
    expect(downloads()).toBe(2);
    expect(page.jobLinks()).toBe(1);
  });
}

test('an Export that could not be created reveals no callout', async () => {
  const createObjectURL = URL.createObjectURL.bind(URL);
  cleanups.push(() => {
    URL.createObjectURL = createObjectURL;
  });
  URL.createObjectURL = () => {
    throw new Error('blocked');
  };
  const page = openPreview();
  await exportAs(page, 'PDF');
  expect(page.alerts()).toHaveLength(1);
  expect(page.jobLinks()).toBe(1);
});

test('an Export reveals no callout for a Resume with only Info', async () => {
  const downloads = recordDownloads();
  const page = openPreview({ info });
  await exportAs(page, 'PDF');
  expect(downloads()).toBe(1);
  expect(page.jobLinks()).toBe(0);
});

test('an Export reveals no callout while job search is off', async () => {
  await serveJobSearch(false);
  const downloads = recordDownloads();
  const page = openPreview();
  await exportAs(page, 'PDF');
  expect(downloads()).toBe(1);
  expect(page.jobLinks()).toBe(0);
});

const version = {
  id: 'version-1',
  createdAt: '2026-12-20T12:00:00.000Z',
  description: 'First version',
};

async function saveFirstVersion(
  page: ReturnType<typeof openPreview>,
  upload = jsonReply({ latest: version }, 201),
) {
  api.replies['/api/auth/request-code'] = [
    jsonReply({ challengeId: 'challenge-1' }),
  ];
  api.replies['/api/auth/verify-code'] = [
    jsonReply({ latest: null, owner: OWNER_TAG }),
  ];
  api.replies['/api/timeline/versions'] = [upload];
  await page.click('Save my progress');
  await page.submit('form[data-save-email]', 'email');
  await page.submit('dialog form', 'code', '123456');
  await page.settle();
}

test('an Export and a save finished before job search is offered reveal no callout later, but the next Export does', async () => {
  await serveJobSearch(false);
  recordDownloads();
  const page = openPreview();
  await exportAs(page, 'PDF');
  await saveFirstVersion(page);
  expect(page.text()).toContain('Saved');
  expect(page.jobLinks()).toBe(0);

  await serveJobSearch(true);
  await page.settle();
  expect(page.jobLinks()).toBe(1);

  await exportAs(page, 'PDF');
  expect(page.jobLinks()).toBe(WITH_CALLOUT);
});

test('saving the first Resume version reveals the callout once, and dismissing it lasts for the visit', async () => {
  recordDownloads();
  const page = openPreview();
  await saveFirstVersion(page);
  expect(page.text()).toContain('Saved');
  expect(page.jobLinks()).toBe(WITH_CALLOUT);

  await page.click('Dismiss');
  expect(page.jobLinks()).toBe(1);
  await exportAs(page, 'DOCX');
  expect(page.jobLinks()).toBe(1);
});

test('saving this tab as the latest version of an existing Resume timeline reveals the callout', async () => {
  const page = openPreview();
  api.replies['/api/auth/request-code'] = [
    jsonReply({ challengeId: 'challenge-1' }),
  ];
  api.replies['/api/auth/verify-code'] = [
    jsonReply({ latest: version, owner: OWNER_TAG }),
  ];
  api.replies['/api/timeline/versions'] = [
    jsonReply({ latest: { ...version, id: 'version-2' } }, 201),
  ];
  await page.click('Save my progress');
  await page.submit('form[data-save-email]', 'email');
  await page.submit('dialog form', 'code', '123456');
  expect(page.jobLinks()).toBe(1);

  await page.click('Save this resume as my latest version');
  await page.settle();
  expect(page.text()).toContain('Saved');
  expect(page.jobLinks()).toBe(WITH_CALLOUT);
});

test('a Resume version that fails to save reveals no callout until its Retry succeeds', async () => {
  const page = openPreview();
  await saveFirstVersion(page, jsonReply({ error: 'Unavailable' }, 503));
  expect(page.text()).toContain('Unsaved changes');
  expect(page.jobLinks()).toBe(1);

  api.replies['/api/timeline/versions'] = [jsonReply({ latest: version }, 201)];
  await page.click('Retry');
  expect(page.jobLinks()).toBe(WITH_CALLOUT);
});

test('saving reveals no callout for a Resume with only Info', async () => {
  const page = openPreview({ info });
  await saveFirstVersion(page);
  expect(page.text()).toContain('Saved');
  expect(page.jobLinks()).toBe(0);
});

test('a Resume already saved before the visit reveals no callout', async () => {
  const first = openPreview();
  await saveFirstVersion(first);
  for (const cleanup of cleanups.splice(0)) cleanup();

  const view = render(
    <ResumePage outline={createOutline(summaryUser)} user={summaryUser} />,
  );
  cleanups.push(() => view.cleanup());
  await interactions(view).settle();
  syncRunner.refresh();
  await interactions(view).settle();
  expect(view.container.textContent).toContain('Saved');
  expect(view.container.querySelectorAll('a[href="/jobs"]')).toHaveLength(1);
});
