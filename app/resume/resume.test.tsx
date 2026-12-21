import { expect, test } from 'bun:test';
import { renderToString } from 'remix/component/server';
import { render } from 'remix/component/test';
import {
  builderRequest,
  info,
  summary,
  summaryUser,
} from '../../test/builder-fixtures.ts';
import { createSessionStorageMock } from '../../test/storage.ts';
import { ResumePage } from '../pages/resume.tsx';
import { builderPageIds, createAppRouter } from '../router.tsx';
import { guardInitialUrl } from '../steps.ts';
import { createUserStorage } from '../user.ts';
import { renderDocx } from './docx.ts';
import { createOutline } from './outline.ts';
import { renderPdf } from './pdf.ts';
import { Preview } from './preview.tsx';
import { exportReport } from './submission.ts';

const user = { ...summaryUser, summary: { summary } };
const outline = createOutline(user);
test('full User produces the ordered semantic Outline without styling', () => {
  expect(outline).toEqual([
    { section: 'info', kind: 'person-name', text: 'Ada Lovelace' },
    {
      section: 'info',
      kind: 'contact-line',
      text: 'ada@example.com | 123-456-7890',
    },
    { section: 'info', kind: 'spacer', text: '' },
    { section: 'summary', kind: 'section-title', text: 'SUMMARY' },
    { section: 'summary', kind: 'paragraph', text: summary },
    { section: 'summary', kind: 'spacer', text: '' },
    { section: 'skills', kind: 'section-title', text: 'SKILLS' },
    { section: 'skills', kind: 'paragraph', text: 'TypeScript' },
    { section: 'skills', kind: 'spacer', text: '' },
    { section: 'experience', kind: 'section-title', text: 'EXPERIENCE' },
    {
      section: 'experience',
      kind: 'job-heading',
      text: 'Developer | Company | Boston, MA',
    },
    {
      section: 'experience',
      kind: 'date-line',
      text: 'January 2020 - Present',
    },
    { section: 'experience', kind: 'bullet', text: 'Built reliable software' },
    { section: 'experience', kind: 'spacer', text: '' },
    { section: 'education', kind: 'section-title', text: 'EDUCATION' },
    { section: 'education', kind: 'paragraph', text: 'College' },
    { section: 'education', kind: 'date-line', text: 'Graduation: N/A' },
    { section: 'education', kind: 'spacer', text: '' },
  ]);
});
test('partial User includes only present content; education sorts without mutating User', () => {
  expect(createOutline({ summary: { summary } })).toEqual([
    { section: 'summary', kind: 'section-title', text: 'SUMMARY' },
    { section: 'summary', kind: 'paragraph', text: summary },
    { section: 'summary', kind: 'spacer', text: '' },
  ]);
  expect(createOutline({ experience: [], education: [] })).toEqual([]);
  const education = [
    { educationId: 'old', schoolName: 'Old', graduationDate: '2000' },
    { educationId: 'new', schoolName: 'New', graduationDate: '2020' },
    { educationId: 'current', schoolName: 'Current', currentlyEnrolled: true },
    { educationId: 'certificate', educationLevel: 'Certificate' as const },
  ];
  expect(
    createOutline({ education })
      .filter((block) => block.kind === 'paragraph')
      .map((block) => block.text),
  ).toEqual(['Current', 'New', 'Old', 'Certificate']);
  expect(education[0]!.schoolName).toBe('Old');
});
test('contact line passes an unexpected stored phone through unchanged and omits an empty one', () => {
  const contact = (phone: string) =>
    createOutline({ info: { ...summaryUser.info!, phone } })[1]!.text;
  expect(contact('555-12')).toBe('ada@example.com | 555-12');
  expect(contact('')).toBe('ada@example.com');
});
test('Preview contains every Block in order and one Edit link per Section that Revisits from the Preview', async () => {
  const html = await renderToString(<Preview outline={outline} />);
  const doc = new DOMParser().parseFromString(html, 'text/html');
  let position = -1;
  for (const block of outline) {
    if (!block.text) continue;
    const next = doc.body.textContent!.indexOf(block.text, position + 1);
    expect(next).toBeGreaterThan(position);
    position = next;
  }
  expect(
    Array.from(doc.querySelectorAll('a')).map((link) =>
      link.getAttribute('href'),
    ),
  ).toEqual([
    '/info?returnUrl=%2Fresume',
    '/summary?returnUrl=%2Fresume',
    '/skills?returnUrl=%2Fresume',
    '/experience-summary?returnUrl=%2Fresume',
    '/education-summary?returnUrl=%2Fresume',
  ]);
  expect(doc.querySelector('h1')!.textContent).toBe('Ada Lovelace');
  expect(doc.querySelectorAll('h2').length).toBe(4);
  expect(doc.querySelector('[contenteditable]')).toBeNull();
  expect(html).not.toContain('dark:');
  const partial = await renderToString(
    <Preview
      outline={createOutline({
        summary: { summary: '<script>alert(1)</script>' },
      })}
    />,
  );
  expect(partial).toContain('&lt;script&gt;');
  expect(partial).not.toContain('<script>');
  expect(partial.match(/href=/g)?.length).toBe(1);
});
test('a partial Preview links back to the first unfinished builder step', async () => {
  const partial = { info: user.info };
  const html = await renderToString(
    <ResumePage outline={createOutline(partial)} user={partial} />,
  );
  expect(html).toMatch(/<a [^>]*href="\/experience"[^>]*>Back to editing<\/a>/);
});

test('Preview toolbar offers primary Export buttons and blue Edit links without Start over', async () => {
  const html = await renderToString(<ResumePage outline={outline} />);
  const doc = new DOMParser().parseFromString(html, 'text/html');
  const buttons = Array.from(doc.querySelectorAll('button'));
  for (const label of ['Export PDF', 'Export DOCX']) {
    const button = buttons.find((node) => node.textContent === label)!;
    expect(button.className).toContain('bg-blue-600');
    expect(button.hasAttribute('disabled')).toBe(false);
  }
  expect(
    buttons.find((node) => node.textContent === 'Start over'),
  ).toBeUndefined();
  expect(html).not.toContain('Start over');
  for (const link of doc.querySelectorAll('article a'))
    expect(link.className).toContain('text-blue-600');
  const empty = new DOMParser().parseFromString(
    await renderToString(<ResumePage outline={[]} />),
    'text/html',
  );
  expect(empty.querySelectorAll('button[disabled]').length).toBe(2);
});
test('an Export failure shows a red alert and leaves the Export buttons usable', async () => {
  const createObjectURL = URL.createObjectURL.bind(URL);
  URL.createObjectURL = () => {
    throw new Error('blocked');
  };
  const view = render(<ResumePage outline={outline} />);
  try {
    const exportPdf = Array.from(view.$$('button')).find(
      (node) => node.textContent === 'Export PDF',
    ) as HTMLButtonElement;
    await view.act(async () => {
      exportPdf.click();
      await new Promise((done) => setTimeout(done, 0));
    });
    const alert = view.$('[role="alert"]') as HTMLElement;
    expect(alert.textContent).toBe(
      'The Export could not be created. Please try again.',
    );
    expect(alert.className).toContain('text-rose-700');
    expect(exportPdf.disabled).toBe(false);
  } finally {
    URL.createObjectURL = createObjectURL;
    view.cleanup();
  }
});
test('PDF and DOCX render the same Outline into non-empty documents, including long content', async () => {
  expect(renderPdf(outline).size).toBeGreaterThan(0);
  expect((await renderDocx(outline)).size).toBeGreaterThan(0);
  const long = createOutline({
    summary: { summary: 'Long paragraph '.repeat(2000) },
  });
  expect(renderPdf(long).size).toBeGreaterThan(renderPdf(outline).size);
});
test('Preview Controller accepts partial User and redirects absent User home on GET and initial reload', async () => {
  const storage = createUserStorage(
    () => createSessionStorageMock(),
    () => {},
  );
  const empty = createAppRouter(storage);
  const response = await empty.fetch(builderRequest('/resume'));
  expect(response.status).toBe(303);
  expect(response.headers.get('Location')).toBe('/');
  const mock = createSessionStorageMock();
  const saved = createUserStorage(
    () => mock,
    () => {},
  );
  saved.write('summary', { summary });
  const router = createAppRouter(saved);
  expect((await router.fetch(builderRequest('/resume'))).status).toBe(200);
  expect(
    guardInitialUrl(
      new URL('https://scc.example/resume'),
      { summary: { summary } },
      {},
      Object.values(builderPageIds),
    ),
  ).toBeUndefined();
  expect(
    guardInitialUrl(
      new URL('https://scc.example/resume'),
      {},
      {},
      Object.values(builderPageIds),
    ),
  ).toBe('/');
});
test('Preview is GET-only; POST /resume returns 405 and preserves User and Drafts', async () => {
  const mock = createSessionStorageMock();
  const storage = createUserStorage(
    () => mock,
    () => {},
  );
  const router = createAppRouter(storage);
  storage.write('summary', { summary });
  storage.writeDraft('experience', { jobTitle: 'Draft' });
  expect(
    (
      await router.fetch(
        builderRequest('/resume', { intent: 'start-over', confirm: 'yes' }),
      )
    ).status,
  ).toBe(405);
  expect(storage.read()).toMatchObject({
    value: {
      user: { summary: { summary } },
      drafts: { experience: { jobTitle: 'Draft' } },
    },
  });
});

test('export reports ignore file format and hidden resume fields and isolate visible edits by user and section', async () => {
  const secret = crypto.randomUUID();
  const first = await exportReport(outline, 'pdf', secret);
  const other = await exportReport(outline, 'pdf', crypto.randomUUID());
  expect(other.visitor).not.toBe(first.visitor);
  expect(other.sections.info).not.toBe(first.sections.info);
  const unchanged = await exportReport(
    createOutline({ ...user, info: { ...info, zipCode: '90001' } }),
    'docx',
    secret,
  );
  expect(unchanged.sections).toEqual(first.sections);
  expect(unchanged.visitor).toBe(first.visitor);
  const edited = await exportReport(
    createOutline({ ...user, summary: { summary: 'Changed' } }),
    'pdf',
    secret,
  );
  expect(edited.visitor).toBe(first.visitor);
  expect(edited.sections.summary).not.toBe(first.sections.summary);
  expect(edited.sections.info).toBe(first.sections.info);
  expect(JSON.stringify(first)).not.toContain(secret);
  expect(JSON.stringify(first)).not.toMatch(/Ada|Lovelace|@|Boston/);
});
