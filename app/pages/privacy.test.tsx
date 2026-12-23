import { expect, test } from 'bun:test';
import { renderToString } from 'remix/component/server';
import { render } from 'remix/component/test';
import { summaryUser } from '../../test/builder-fixtures.ts';
import { createSessionStorageMock } from '../../test/storage.ts';
import { createAppRouter } from '../router.tsx';
import { createUserStorage, STORAGE_KEY } from '../user.ts';
import { EducationSummaryPage } from './education-summary.tsx';
import { HomePage } from './home.tsx';
import { InfoPage } from './info.tsx';
import { PrivacyPage } from './privacy.tsx';
import { ResumePage } from './resume.tsx';

test('the Privacy page says who handles saved data, how long it is kept and how it is deleted', async () => {
  const html = await renderToString(<PrivacyPage />);
  for (const text of [
    'Privacy policy',
    'without signing in',
    'AI provider',
    'deliver sign-in codes',
    'period of inactivity',
    'last session ends',
    'Delete all saved data',
    'Backup copies',
  ])
    expect(html).toContain(text);
  expect(html).toContain('href="/"');
});

test('the Privacy page says what job search sends, where its links lead and what is counted', () => {
  const view = render(<PrivacyPage />);
  const topic = (title: string) =>
    [...view.container.querySelectorAll('h2')].find(
      ({ textContent }) => textContent === title,
    )?.parentElement?.textContent;
  const searching = topic('Searching for jobs');
  for (const text of [
    'only the Colorado area, work arrangement and any role focus',
    'never send them your resume text, personal details or IP address',
    'role ideas',
    'resume sections you select, without your contact details, to our AI provider',
    'job search choices, saved openings and role ideas only in this browser tab, until you close it, sign out or open a saved resume',
  ])
    expect(searching).toContain(text);
  const links = topic('Opening job and job board links');
  for (const text of [
    'third-party sites',
    'their own privacy policies',
    "don't send them your resume",
  ])
    expect(links).toContain(text);
  const counts = topic('Counting job search activity');
  for (const text of [
    'anonymous totals',
    'resume text, web addresses, employer names, emails or anything that identifies you',
    '30 days',
  ])
    expect(counts).toContain(text);
  expect(topic('Monitoring the service')).toContain(
    'individual monitoring records older than 30 days daily',
  );
  expect(topic('Monitoring the service')).toContain(
    'anonymous monthly usage statistics for up to 24 completed months plus the current month',
  );
  for (const text of [topic('Monitoring the service'), counts])
    expect(text).not.toContain('When monitoring is enabled');
  view.cleanup();
});

test('the Privacy page is served without a Resume', async () => {
  const storage = createSessionStorageMock();
  const router = createAppRouter(createUserStorage(() => storage));
  const response = await router.fetch(
    new Request('https://scc.example/privacy'),
  );
  expect(response.status).toBe(200);
  expect(storage.getItem(STORAGE_KEY)).toBeNull();
});

test('Builder pages, Hub pages and the Preview carry the save dock; the homepage does not', async () => {
  const url = new URL('https://scc.example/info');
  const pages = {
    builder: <InfoPage user={summaryUser} url={url} values={{}} />,
    hub: (
      <EducationSummaryPage
        user={summaryUser}
        url={new URL('https://scc.example/education-summary')}
        values={{}}
        entries={summaryUser.education ?? []}
      />
    ),
    preview: <ResumePage outline={[]} user={summaryUser} />,
  };
  for (const page of Object.values(pages)) {
    const html = await renderToString(page);
    expect(html).toContain('Not saved');
    expect(html).toContain('Save my progress');
  }
  const home = await renderToString(<HomePage />);
  expect(home).not.toContain('Save my progress');
  expect(home).toContain('Create My Resume');
  expect(home).toContain('Continue my resume');
});
