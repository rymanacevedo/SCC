import { spyOn, expect, test } from 'bun:test';
import { renderToString } from 'remix/component/server';
import { summaryUser } from '../../test/builder-fixtures.ts';
import { createSessionStorageMock } from '../../test/storage.ts';
import { flags } from '../flags.ts';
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
  const flag = spyOn(flags, 'current').mockReturnValue({
    adminDashboard: false,
    jobSearchDemo: false,
    personalHistory: true,
  });
  try {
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
  } finally {
    flag.mockRestore();
  }
});

test('with personal history off, visitors can start a resume without sign-in controls', async () => {
  const home = await renderToString(<HomePage />);
  expect(home).toContain('Create My Resume');
  expect(home).not.toContain('Continue my resume');
  const preview = await renderToString(
    <ResumePage outline={[]} user={summaryUser} />,
  );
  expect(preview).not.toContain('Save my progress');
});
