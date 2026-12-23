import { afterEach, beforeEach, expect, test } from 'bun:test';
import { render } from 'remix/component/test';
import type { MatchedOpening } from '../../shared/schemas/jobs.ts';
import {
  interactions,
  jsonReply,
  type Reply,
  stubApi,
} from '../../test/api-stub.ts';
import { summary, summaryUser } from '../../test/builder-fixtures.ts';
import { jobSearchReply, matchedOpening } from '../../test/matched-openings.ts';
import type { User } from '../user.ts';
import { JobsPage } from './jobs.tsx';

const SEARCH = '/api/jobs/search';
const user: User = { ...summaryUser, summary: { summary } };

let api: ReturnType<typeof stubApi>;
const cleanups: (() => void)[] = [];

beforeEach(() => {
  api = stubApi();
});
afterEach(() => {
  for (const cleanup of cleanups.splice(0)) cleanup();
  api.restore();
  window.sessionStorage.clear();
});

function openWorkbench(props: { user: User } = { user }) {
  const view = render(<JobsPage {...props} />);
  cleanups.push(() => view.cleanup());
  const act = interactions(view);
  const field = <T extends HTMLElement>(label: string) => {
    const found = [...view.container.querySelectorAll('label')].find(
      ({ textContent }) => textContent === label,
    );
    return view.container.querySelector<T>(`#${found?.htmlFor}`)!;
  };
  return {
    ...act,
    container: view.container,
    toggle: (label: string) =>
      [...view.container.querySelectorAll('button')].find((button) =>
        button.textContent?.endsWith(label),
      )!,
    async press(target: HTMLElement) {
      await view.act(async () => target.click());
    },
    field,
    async fill(label: string, value: string) {
      const control = field<HTMLInputElement | HTMLSelectElement>(label);
      await view.act(async () => {
        control.value = value;
        for (const type of ['input', 'change'])
          control.dispatchEvent(new Event(type, { bubbles: true }));
      });
    },
    async search(...replies: Reply[]) {
      api.replies[SEARCH] = replies;
      await act.click('Find matching jobs');
    },
    openings: () => [
      ...view.container.querySelectorAll<HTMLElement>('ol > li'),
    ],
  };
}

const found = (...results: MatchedOpening[]) =>
  jsonReply(jobSearchReply(results));

test('a search sends the chosen preferences and only the submitted Sections, without Info or entry ids', async () => {
  const page = openWorkbench();
  const area = page.field<HTMLSelectElement>('Colorado area');
  expect([...area.options].map(({ textContent }) => textContent)).toEqual([
    'All Colorado',
    'Denver Metro',
    'Boulder / Broomfield',
    'Colorado Springs',
    'Fort Collins / Northern CO',
    'Pueblo',
    'Grand Junction',
  ]);
  const role = page.field<HTMLInputElement>('Role focus (optional)');
  expect(role.maxLength).toBe(120);
  expect(role.placeholder).toBe('e.g. Developer');

  await page.fill('Colorado area', 'pueblo');
  await page.fill('Role focus (optional)', '  Records Clerk ');
  await page.click('Hybrid');
  expect(page.button('Hybrid')?.getAttribute('aria-pressed')).toBe('true');
  expect(page.button('Any')?.getAttribute('aria-pressed')).toBe('false');
  await page.search(found(matchedOpening()));

  expect(api.calls).toEqual([
    {
      method: 'POST',
      path: SEARCH,
      body: {
        area: 'pueblo',
        workMode: 'hybrid',
        targetRole: 'Records Clerk',
        resume: {
          experience: [
            {
              jobTitle: 'Developer',
              employer: 'Company',
              city: 'Boston',
              state: 'MA',
              startDate: '2020-01-01T00:00:00.000Z',
              currentlyEmployed: true,
              details: ['Built reliable software'],
            },
          ],
          skills: { expertRecommended: ['TypeScript'], other: [] },
          education: [{ schoolName: 'College' }],
          summary: { summary },
        },
      },
    },
  ]);
  expect(JSON.stringify(api.calls)).not.toMatch(/Ada|Lovelace|02110|@/);
});

test('Section toggles choose what is sent, and a search needs at least one', async () => {
  const page = openWorkbench({
    user: { info: summaryUser.info, skills: user.skills, summary: { summary } },
  });
  expect(page.toggle('Experience').disabled).toBe(true);
  expect(page.toggle('Education').disabled).toBe(true);
  await page.press(page.toggle('Skills'));
  expect(page.toggle('Skills').getAttribute('aria-pressed')).toBe('false');
  await page.press(page.toggle('Summary'));
  expect(page.button('Find matching jobs')?.disabled).toBe(true);
  expect(page.text()).toContain('Select at least one Section to search.');

  await page.press(page.toggle('Summary'));
  expect(page.text()).not.toContain('Select at least one Section to search.');
  await page.search(found(matchedOpening()));
  expect(api.calls.map(({ body }) => body)).toEqual([
    { area: 'all-colorado', workMode: 'any', resume: { summary: { summary } } },
  ]);
});

test('a stored Section over the search limit is named instead of sent', async () => {
  const page = openWorkbench({
    user: { ...user, summary: { summary: 'x'.repeat(2_001) } },
  });
  expect(page.button('Find matching jobs')?.disabled).toBe(true);
  expect(page.text()).toContain('Your Summary is too long to search with.');
  await page.press(page.toggle('Summary'));
  expect(page.button('Find matching jobs')?.disabled).toBe(false);
});

const second = matchedOpening({
  id: 'jooble:0000000000000002',
  title: 'Office Assistant',
  provider: 'jooble',
  source: 'Jooble',
  sourceUrl: 'https://jooble.org/desc/2',
  urlType: 'vendor_redirect',
  workMode: 'unknown',
  match: {
    fitLevel: 'stretch',
    whyItFits: 'Your office work carries over.',
    matchedSkills: [],
    qualificationGaps: [],
  },
});
const expanded = (card: HTMLElement) =>
  card.querySelector('button')!.getAttribute('aria-expanded');

test('new results open the first Matched opening, in the order received, and any card toggles', async () => {
  const page = openWorkbench();
  await page.search(found(matchedOpening(), second));
  const [first, last] = page.openings();
  expect(page.openings().map(expanded)).toEqual(['true', 'false']);
  expect(first.textContent).toContain('Records Clerk');
  expect(first.textContent).toContain('Strong fit');
  expect(first.textContent).toContain('Veterans Health Administration');
  expect(first.textContent).toContain('Denver, Colorado');
  expect(first.textContent).toContain(
    'Your records work lines up with this role.',
  );
  expect(first.textContent).toContain('Filing');
  expect(first.textContent).toContain('One year of scanning experience');
  expect(last.textContent).toContain('Stretch fit');
  expect(last.textContent).not.toContain('Your office work carries over.');

  await page.press(last.querySelector('button')!);
  expect(page.openings().map(expanded)).toEqual(['false', 'true']);
  expect(last.textContent).toContain('Your office work carries over.');
  await page.press(last.querySelector('button')!);
  expect(page.openings().map(expanded)).toEqual(['false', 'false']);

  await page.search(found(second, matchedOpening()));
  expect(page.openings().map(expanded)).toEqual(['true', 'false']);
  expect(page.openings()[0].textContent).toContain('Office Assistant');
});

test('a card shows pay, dates and work mode only when the Opening states them, with dates in UTC', async () => {
  const page = openWorkbench();
  await page.search(
    found(
      matchedOpening({
        compensation: '$41,000 - $53,000 a year',
        postedAt: '2026-12-01T00:00:00.000Z',
        closesAt: '2027-01-20T00:00:00.000Z',
      }),
      second,
    ),
  );
  const [stated, bare] = page.openings();
  expect(stated.textContent).toContain('On-site');
  expect(stated.textContent).toContain('$41,000 - $53,000 a year');
  expect(stated.textContent).toContain('Posted Dec 1, 2026');
  expect(stated.textContent).toContain('Closes Jan 20, 2027');
  expect(bare.textContent).not.toMatch(
    /On-site|Remote|Hybrid|unknown|Posted|Closes|undefined/i,
  );
});

for (const [provider, urlType, label] of [
  ['usajobs', 'direct_employer', 'Apply on USAJOBS ↗'],
  ['jsearch', 'direct_employer', 'Apply directly ↗'],
  ['jsearch', 'vendor_redirect', 'View opening ↗'],
  ['jooble', 'vendor_redirect', 'View on Jooble ↗'],
] as const) {
  test(`a ${provider} ${urlType} link says "${label}" and opens the source listing`, async () => {
    const page = openWorkbench();
    await page.search(
      found(
        matchedOpening({
          provider,
          urlType,
          sourceUrl: 'https://jobs.example/1',
        }),
      ),
    );
    const link = page.openings()[0].querySelector('a')!;
    expect(link.textContent).toBe(label);
    expect(link.getAttribute('href')).toBe('https://jobs.example/1');
    expect(link.target).toBe('_blank');
    expect(link.rel).toContain('noopener');
  });
}

test('contributing Job providers are credited with a link', async () => {
  const page = openWorkbench();
  await page.search(
    jsonReply({
      ...jobSearchReply([matchedOpening(), second]),
      attributions: [
        { provider: 'usajobs', label: 'USAJOBS', url: 'https://usajobs.gov' },
        { provider: 'jooble', label: 'Jooble', url: 'https://jooble.org' },
      ],
    }),
  );
  const credits = [
    ...page.container.querySelectorAll('[data-attributions] a'),
  ].map((link) => [link.textContent, link.getAttribute('href')]);
  expect(credits).toEqual([
    ['USAJOBS', 'https://usajobs.gov'],
    ['Jooble', 'https://jooble.org'],
  ]);
});

test('a failed search says so and can be sent again', async () => {
  const page = openWorkbench();
  await page.search(
    jsonReply({ error: 'Failed to search jobs' }, 502),
    found(matchedOpening()),
  );
  expect(page.alerts()).toHaveLength(1);
  expect(page.openings()).toEqual([]);
  await page.click('Find matching jobs');
  expect(page.alerts()).toEqual([]);
  expect(page.openings()).toHaveLength(1);
});

test('a search in flight shows a loading state and cannot be sent twice', async () => {
  const page = openWorkbench();
  const reply = Promise.withResolvers<Response>();
  await page.search(() => reply.promise);
  expect(page.button('Searching…')?.disabled).toBe(true);
  expect(page.text()).toContain('Matching Colorado jobs to your Resume…');
  reply.resolve(Response.json(jobSearchReply()));
  await page.settle();
  await page.settle();
  expect(page.openings()).toHaveLength(1);
  expect(page.text()).not.toContain('Matching Colorado jobs to your Resume…');
});
