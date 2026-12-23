import { afterEach, beforeEach, expect, test } from 'bun:test';
import { render } from 'remix/component/test';
import type { MatchedOpening } from '../../shared/schemas/jobs.ts';
import {
  interactions,
  jsonReply,
  type Reply,
  stubApi,
  stubTurnstile,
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
    leave: () => view.cleanup(),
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
  expect(role.value).toBe('Developer');
  const described = page.container.querySelector(
    `#${role.getAttribute('aria-describedby')}`,
  );
  expect(described?.textContent).toBe(
    'We send this to job boards as your search term. Leave it blank to search all jobs.',
  );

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

const [developer] = summaryUser.experience!;
const past = { ...developer, currentlyEmployed: false };
const LONG_TITLE = `${'Senior '.repeat(17)}Warehouse Associate`;
test.each<[string, Partial<User>, string]>([
  [
    'the current job title',
    {
      experience: [
        { ...past, jobTitle: 'Cook' },
        { ...developer, jobTitle: 'Driver' },
      ],
      skills: { expertRecommended: ['Welding'], other: [] },
    },
    'Driver',
  ],
  ['a past job title', { experience: [{ ...past, jobTitle: 'Cook' }] }, 'Cook'],
  [
    'a recommended skill',
    {
      skills: { expertRecommended: ['Welding'], other: ['Typing'] },
      education: [{ educationId: 'a', degree: 'Nursing' }],
    },
    'Welding',
  ],
  [
    'another skill',
    { skills: { expertRecommended: [], other: ['Typing'] } },
    'Typing',
  ],
  [
    'a degree',
    { education: [{ educationId: 'a', degree: 'Nursing' }] },
    'Nursing',
  ],
  ['nothing', { summary: { summary } }, ''],
  [
    'only the characters job boards are sent',
    { experience: [{ ...developer, jobTitle: 'Cook (Line)\t2nd' }] },
    'Cook Line 2nd',
  ],
  [
    'the next candidate when a title has no letters or digits',
    {
      experience: [{ ...developer, jobTitle: '???' }],
      skills: { expertRecommended: ['Welding'], other: [] },
    },
    'Welding',
  ],
  [
    'a long title cut at a word to the role limit',
    { experience: [{ ...developer, jobTitle: LONG_TITLE }] },
    'Senior '.repeat(17).trim(),
  ],
])(
  'the role starts as %s, and that is the term sent',
  async (_name, sections, role) => {
    const page = openWorkbench({
      user: { info: summaryUser.info, ...sections },
    });
    const { value } = page.field<HTMLInputElement>('Role focus (optional)');
    expect(value).toBe(role);
    await page.search(found());
    expect(api.calls[0].body?.targetRole).toBe(role || undefined);
  },
);

test('the starting role follows the Sections turned on until the user types or clears it', async () => {
  const page = openWorkbench();
  const role = () =>
    page.field<HTMLInputElement>('Role focus (optional)').value;
  await page.press(page.toggle('Experience'));
  expect(role()).toBe('TypeScript');
  await page.press(page.toggle('Skills'));
  expect(role()).toBe('');
  await page.press(page.toggle('Experience'));
  expect(role()).toBe('Developer');

  await page.fill('Role focus (optional)', '');
  await page.press(page.toggle('Skills'));
  await page.press(page.toggle('Experience'));
  expect(role()).toBe('');
  await page.fill('Role focus (optional)', 'Driver');
  await page.press(page.toggle('Experience'));
  expect(role()).toBe('Driver');

  await page.fill('Role focus (optional)', '');
  await page.search(found());
  expect(api.calls[0].body).not.toHaveProperty('targetRole');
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
    /On-site|Remote|Hybrid|Telework|unknown|Posted|Closes|undefined/i,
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

test('the apply link of an open card explains the external site and the Export', async () => {
  const page = openWorkbench();
  await page.search(found(matchedOpening(), second));
  const help =
    'Opens an external site in a new tab. Export your Resume above if you need a file to upload.';
  const [first, last] = page.openings();
  const describedBy = first
    .querySelector('a')!
    .getAttribute('aria-describedby');
  expect(describedBy).toBeTruthy();
  expect(first.querySelector(`[id="${describedBy}"]`)?.textContent).toBe(help);
  expect(last.textContent).not.toContain(help);
  await page.press(last.querySelector('button')!);
  expect(last.textContent).toContain(help);
});

test('a telework-eligible Opening says so and is not called hybrid', async () => {
  const page = openWorkbench();
  await page.search(found(matchedOpening({ workMode: 'telework' })));
  expect(page.openings()[0].textContent).toContain('Telework eligible');
  expect(page.openings()[0].textContent).not.toContain('Hybrid');
  expect(page.button('Telework eligible')).toBeUndefined();
});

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

const saveButton = (card: HTMLElement) =>
  card.querySelector<HTMLButtonElement>('button[aria-pressed]')!;
const link = (scope: Element, label: string) =>
  [...scope.querySelectorAll('a')].find(
    ({ textContent }) => textContent === label,
  );

test('saved Matched openings stay saved across searches, and leaving clears them', async () => {
  const page = openWorkbench();
  await page.search(found(matchedOpening(), second));
  expect(page.text()).not.toContain('saved');
  const [first, last] = page.openings();
  expect(saveButton(first).textContent).toContain('Save Records Clerk');
  await page.press(saveButton(first));
  await page.press(saveButton(last));
  expect(page.text()).toContain('2 saved');
  await page.press(saveButton(last));
  expect(page.text()).toContain('1 saved');
  expect(page.openings().map(expanded)).toEqual(['true', 'false']);

  await page.search(found(second));
  expect(page.text()).toContain('1 saved');
  await page.search(found(second, matchedOpening()));
  expect(
    page
      .openings()
      .map((card) => saveButton(card).getAttribute('aria-pressed')),
  ).toEqual(['false', 'true']);

  const reopened = openWorkbench();
  await reopened.search(found(matchedOpening()));
  expect(reopened.text()).not.toContain('saved');
});

const savedOpenings = (container: Element) =>
  [...container.querySelectorAll('h2')]
    .find(({ textContent }) => textContent === 'Saved from earlier searches')
    ?.closest('section');

test('a saved Matched opening missing from the latest results can still be read, opened and unsaved', async () => {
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
  for (const card of page.openings()) await page.press(saveButton(card));
  expect(savedOpenings(page.container)).toBeUndefined();

  await page.search(found(matchedOpening()));
  expect(page.openings()).toHaveLength(1);
  expect(page.text()).toContain('2 saved');
  const saved = savedOpenings(page.container)!;
  const cards = [...saved.querySelectorAll('li')];
  expect(cards).toHaveLength(1);
  expect(cards[0].textContent).toContain('Office Assistant');
  await page.press(cards[0].querySelector('button')!);
  expect(cards[0].textContent).toContain('Your office work carries over.');
  expect(link(saved, 'View on Jooble ↗')?.getAttribute('href')).toBe(
    'https://jooble.org/desc/2',
  );
  expect(link(saved, 'Jooble')?.getAttribute('href')).toBe(
    'https://jooble.org',
  );

  await page.press(saveButton(cards[0]));
  expect(savedOpenings(page.container)).toBeUndefined();
  expect(page.text()).toContain('1 saved');
  expect(JSON.stringify(api.calls)).not.toContain('Office Assistant');
  const { sessionStorage: storage } = window;
  const stored = Array.from({ length: storage.length }, (_, index) =>
    storage.getItem(storage.key(index) ?? ''),
  );
  expect(stored.join()).not.toMatch(/jooble|Office Assistant/);
});

test('saved Matched openings stay readable when the next search fails', async () => {
  const page = openWorkbench();
  await page.search(found(matchedOpening()));
  await page.press(saveButton(page.openings()[0]));
  await page.search(refused(502));
  expect(page.alerts()).toHaveLength(1);
  expect(savedOpenings(page.container)?.textContent).toContain('Records Clerk');
});

test('a save button says in words whether its Matched opening is saved', async () => {
  const page = openWorkbench();
  await page.search(found(matchedOpening()));
  const button = saveButton(page.openings()[0]);
  expect(button.textContent).toBe('☆ Save Records Clerk');
  expect(button.getAttribute('aria-pressed')).toBe('false');
  await page.press(button);
  expect(button.textContent).toBe('★ Saved Records Clerk');
  expect(button.getAttribute('aria-pressed')).toBe('true');
});

for (const [gapActionSection, label, path] of [
  ['experience', 'Experience', '/experience-summary'],
  ['education', 'Education', '/education-summary'],
  ['skills', 'Skills', '/skills'],
  ['summary', 'Summary', '/summary'],
] as const) {
  test(`a gap the ${label} Section can address links there and back`, async () => {
    const page = openWorkbench();
    await page.search(found(matchedOpening({ match: { gapActionSection } })));
    expect(
      link(page.openings()[0], `Edit ${label} on Resume →`)?.getAttribute(
        'href',
      ),
    ).toBe(`${path}?returnUrl=%2Fjobs`);
  });
}

const enrichment = (page: ReturnType<typeof openWorkbench>) =>
  page.container.querySelector('[aria-label="Improve your matches"]');
const enrichmentLinks = (page: ReturnType<typeof openWorkbench>) =>
  [...(enrichment(page)?.querySelectorAll('a') ?? [])].map((anchor) => [
    anchor.textContent,
    anchor.getAttribute('href'),
  ]);

for (const [name, missing, links] of [
  [
    'Skills',
    { skills: undefined },
    [['Add Skills', '/skills?returnUrl=%2Fjobs']],
  ],
  [
    'Experience',
    { experience: [] },
    [['Add Experience', '/experience?returnUrl=%2Fjobs']],
  ],
  [
    'Experience and Skills',
    { experience: [], skills: undefined },
    [
      ['Add Experience', '/experience?returnUrl=%2Fjobs'],
      ['Add Skills', '/skills?returnUrl=%2Fjobs'],
    ],
  ],
  [
    'Skills while Education is unanswered',
    { skills: undefined, education: undefined },
    [['Add Education, then Skills', '/education-level?returnUrl=%2Fjobs']],
  ],
] as const) {
  test(`a Resume missing ${name} gets a hint with Revisit links, and can still search`, async () => {
    const page = openWorkbench({
      user: { ...user, ...missing } as User,
    });
    expect(enrichment(page)?.textContent).toContain('transferable skills');
    expect(enrichmentLinks(page)).toEqual(
      links.map(([label, href]) => [label, href]),
    );
    await page.search(found(matchedOpening()));
    expect(page.openings()).toHaveLength(1);
  });
}

test('a Resume with Experience and Skills gets no hint', () => {
  expect(enrichment(openWorkbench())).toBeNull();
});

test('gaps without a Section to edit get no link, and no gaps is said plainly', async () => {
  const page = openWorkbench();
  await page.search(found(matchedOpening(), second));
  const [gaps, none] = page.openings();
  expect(gaps.textContent).toContain('Gaps to keep in mind');
  expect(gaps.textContent).not.toMatch(/on Resume →|No gaps spotted/);
  await page.press(none.querySelector('button')!);
  expect(none.textContent).toContain('No gaps spotted');
  expect(none.textContent).not.toContain('Gaps to keep in mind');
});

test('missing sources are noted beside the results, only when some are missing', async () => {
  const notice = "Some job sources couldn't be searched";
  const page = openWorkbench();
  await page.search(found(matchedOpening()));
  expect(page.text()).not.toContain(notice);
  for (const results of [[matchedOpening()], []]) {
    await page.search(
      jsonReply({ ...jobSearchReply(results), partialSources: true }),
    );
    expect(page.text()).toContain(notice);
    expect(page.alerts()).toEqual([]);
    expect(page.openings()).toHaveLength(results.length);
  }
});

test('the rail says results are not pre-verified as fair-chance, and links to boards without passing anything on', async () => {
  const page = openWorkbench();
  await page.fill('Colorado area', 'pueblo');
  await page.fill('Role focus (optional)', 'Driver');
  expect(page.text()).toContain(
    'Colorado search results here come from general job boards and are not pre-verified as fair-chance.',
  );
  for (const [label, href] of [
    ['Honest Jobs', 'https://www.honestjobs.com'],
    ['Connecting Colorado', 'https://www.connectingcolorado.gov'],
  ]) {
    const board = link(page.container, `${label} ↗`)!;
    expect(board.getAttribute('href')).toBe(href);
    expect(board.target).toBe('_blank');
    expect(board.rel).toBe('noopener noreferrer');
  }
});

const pinged = () => api.pings.map(({ body }) => body);

test('opening the workbench counts one visit, however often it updates', async () => {
  const page = openWorkbench();
  await page.settle();
  expect(pinged()).toEqual([{ event: 'visit' }]);
  await page.fill('Colorado area', 'pueblo');
  await page.search(found(matchedOpening()));
  expect(pinged()).toEqual([{ event: 'visit' }]);
  expect(api.pings[0].init).toMatchObject({
    method: 'POST',
    credentials: 'omit',
    referrerPolicy: 'no-referrer',
    keepalive: true,
  });
});

test('saving counts the fit level, and unsaving counts nothing', async () => {
  const page = openWorkbench();
  await page.search(found(matchedOpening(), second));
  const [first, last] = page.openings();
  await page.press(saveButton(first));
  await page.press(saveButton(first));
  await page.press(saveButton(last));
  expect(pinged()).toEqual([
    { event: 'visit' },
    { event: 'shortlist_save', fitLevel: 'strong' },
    { event: 'shortlist_save', fitLevel: 'stretch' },
  ]);
});

test('following an apply link counts its fit level, and a board link counts the board', async () => {
  const page = openWorkbench();
  await page.search(found(matchedOpening({ match: { fitLevel: 'good' } })));
  const follow = async (label: string) => {
    const target = link(page.container, label)!;
    const click = new MouseEvent('click', { bubbles: true, cancelable: true });
    let prevented = true;
    // Runs after the page's own handlers; happy-dom must not really navigate.
    const stop = (event: Event) => {
      prevented = event.defaultPrevented;
      event.preventDefault();
    };
    window.addEventListener('click', stop, { once: true });
    target.dispatchEvent(click);
    await page.settle();
    expect(prevented).toBe(false);
  };
  await follow('Apply on USAJOBS ↗');
  await follow('Honest Jobs ↗');
  await follow('Connecting Colorado ↗');
  expect(pinged()).toEqual([
    { event: 'visit' },
    { event: 'apply_click', fitLevel: 'good' },
    { event: 'fair_chance_click', board: 'honest-jobs' },
    { event: 'fair_chance_click', board: 'connecting-colorado' },
  ]);
});

for (const [name, reply] of [
  ['refused', () => new Response(null, { status: 404 })],
  [
    'lost',
    () => {
      throw new TypeError('Failed to fetch');
    },
  ],
  ['never answered', () => new Promise<Response>(() => {})],
] as [string, Reply][]) {
  test(`a ${name} count leaves searching and saving working, and is not retried`, async () => {
    api.answerPings(reply);
    const page = openWorkbench();
    await page.search(found(matchedOpening()));
    await page.press(saveButton(page.openings()[0]));
    expect(page.text()).toContain('1 saved');
    expect(page.alerts()).toEqual([]);
    expect(pinged()).toEqual([
      { event: 'visit' },
      { event: 'shortlist_save', fitLevel: 'strong' },
    ]);
  });
}

test('an empty result names the filters searched, and one press widens them and searches again', async () => {
  const page = openWorkbench();
  await page.fill('Colorado area', 'pueblo');
  await page.fill('Role focus (optional)', 'Records Clerk');
  await page.click('Hybrid');
  await page.search(found());
  const filters = () =>
    page.container.querySelector('[aria-label="Filters searched"]')
      ?.textContent;
  expect(page.text()).toContain('0 matching openings');
  expect(filters()).toContain('Pueblo');
  expect(filters()).toContain('Hybrid');
  expect(filters()).toContain('Records Clerk');
  expect(page.alerts()).toEqual([]);

  await page.fill('Colorado area', 'grand-junction');
  expect(filters()).toContain('Pueblo');
  await page.fill('Colorado area', 'pueblo');

  api.replies[SEARCH] = [found()];
  await page.click('Widen search');
  expect(api.calls).toHaveLength(2);
  expect(api.calls[1].body).toMatchObject({ area: 'pueblo', workMode: 'any' });
  expect(api.calls[1].body).not.toHaveProperty('targetRole');
  expect(page.button('Any')?.getAttribute('aria-pressed')).toBe('true');
  expect(page.field<HTMLInputElement>('Role focus (optional)').value).toBe('');
  expect(filters()).not.toMatch(/Hybrid|Records Clerk/);
  expect(page.button('Widen search')).toBeUndefined();
});

const UNAFFECTED = "Your Resume and Exports aren't affected.";
const refused =
  (status: number, code?: string): Reply =>
  () =>
    Response.json({ error: 'sensitive', code }, { status });

for (const [name, reply, message] of [
  ['provider failure', refused(502), "couldn't be completed"],
  ['timeout', refused(504), "couldn't be completed"],
  [
    'lost connection',
    async () => {
      throw new TypeError('Failed to fetch');
    },
    'Check your internet connection',
  ],
  ['unreadable reply', jsonReply({ results: 'none' }), "couldn't be completed"],
  ['dismissed verification', refused(401), 'verify'],
] as [string, Reply, string][]) {
  test(`a ${name} reassures the user and Retry search runs it again`, async () => {
    const page = openWorkbench();
    await page.search(reply, found(matchedOpening()));
    expect(page.alerts()).toHaveLength(1);
    expect(page.alerts()[0]).toContain(message);
    expect(page.alerts()[0]).toContain(UNAFFECTED);
    expect(page.text()).not.toContain('sensitive');
    await page.click('Retry search');
    expect(page.alerts()).toEqual([]);
    expect(page.openings()).toHaveLength(1);
    expect(api.calls[1].body).toEqual(api.calls[0].body);
  });
}

const retryNotice = (page: ReturnType<typeof openWorkbench>) => {
  const id = page.button('Retry search')?.getAttribute('aria-describedby');
  return id && page.container.querySelector(`#${id}`)?.textContent;
};

test('Retry search keeps the failed preferences but leaves out a Section deselected since, and says so', async () => {
  const page = openWorkbench();
  await page.fill('Role focus (optional)', 'Records Clerk');
  await page.search(refused(502), found(matchedOpening()));
  expect(retryNotice(page)).toBeFalsy();
  await page.press(page.toggle('Experience'));
  expect(retryNotice(page)).toBe(
    'Retry search looks for “Records Clerk”. Colorado area: All Colorado. Work arrangement: Any. Matching with: Skills, Education, Summary.',
  );
  await page.fill('Colorado area', 'pueblo');
  await page.fill('Role focus (optional)', 'Driver');
  await page.click('Retry search');

  expect(page.openings()).toHaveLength(1);
  expect(api.calls).toHaveLength(2);
  const { resume: sent, ...preferences } = api.calls[0].body as {
    resume: Record<string, unknown>;
  };
  const { experience, ...kept } = sent;
  expect(experience).toBeDefined();
  expect(api.calls[1].body).toEqual({ ...preferences, resume: kept });
  expect(page.field<HTMLSelectElement>('Colorado area').value).toBe('pueblo');
});

test('Retry search sends nothing while every Section is deselected, and works once one is back', async () => {
  const page = openWorkbench();
  await page.search(refused(502), found(matchedOpening()));
  for (const section of ['Experience', 'Skills', 'Education', 'Summary'])
    await page.press(page.toggle(section));
  expect(page.button('Retry search')?.disabled).toBe(true);
  expect(retryNotice(page)).toBe(
    "Retry search can't be sent yet. Select at least one Section to search.",
  );
  await page.click('Retry search');
  expect(api.calls).toHaveLength(1);

  await page.press(page.toggle('Summary'));
  await page.click('Retry search');
  expect(api.calls).toHaveLength(2);
  expect(api.calls[1].body?.resume).toEqual({ summary: { summary } });
});

test('Retry search never sends a Section deselected while the failing search was in flight', async () => {
  const page = openWorkbench();
  const reply = Promise.withResolvers<Response>();
  await page.search(() => reply.promise, found());
  await page.press(page.toggle('Experience'));
  reply.resolve(Response.json({ error: 'down' }, { status: 502 }));
  await page.settle();
  await page.settle();
  expect(retryNotice(page)).toContain('Matching with: Skills, Education');
  await page.click('Retry search');
  expect(api.calls[1].body?.resume).not.toHaveProperty('experience');
});

test('Retry search says what it repeats when only the form preferences have changed', async () => {
  const page = openWorkbench();
  await page.fill('Role focus (optional)', '');
  await page.search(refused(502), found());
  await page.fill('Colorado area', 'pueblo');
  expect(retryNotice(page)).toBe(
    'Retry search looks for all jobs. Colorado area: All Colorado. Work arrangement: Any. Matching with: Experience, Skills, Education, Summary.',
  );
  await page.click('Retry search');
  expect(api.calls[1].body).toEqual(api.calls[0].body);
});

for (const [name, reply, message] of [
  ['request limit', refused(429), 'limit reached'],
  ['region restriction', refused(403), "isn't available in your region"],
  ['filtered input', refused(400, 'filtered'), 'Edit your role focus'],
  ['rejected input', refused(400), 'Check your search options'],
] as [string, Reply, string][]) {
  test(`a ${name} says why and offers no Retry`, async () => {
    const page = openWorkbench();
    await page.search(reply);
    expect(page.alerts()).toHaveLength(1);
    expect(page.alerts()[0]).toContain(message);
    expect(page.alerts()[0]).toContain(UNAFFECTED);
    expect(page.button('Retry search')).toBeUndefined();
  });
}

test('a changed search replaces the one in flight, and the late reply is ignored', async () => {
  const page = openWorkbench();
  const early = Promise.withResolvers<Response>();
  const late = Promise.withResolvers<Response>();
  await page.search(
    () => early.promise,
    () => late.promise,
  );
  await page.fill('Colorado area', 'pueblo');
  await page.click('Find matching jobs');
  expect(api.calls.map(({ body }) => body?.area)).toEqual([
    'all-colorado',
    'pueblo',
  ]);
  expect(api.signals.map((signal) => signal?.aborted)).toEqual([true, false]);

  early.resolve(Response.json(jobSearchReply()));
  await page.settle();
  await page.settle();
  expect(page.openings()).toEqual([]);
  expect(page.button('Searching…')?.disabled).toBe(true);

  late.resolve(Response.json(jobSearchReply([second])));
  await page.settle();
  await page.settle();
  expect(page.openings()).toHaveLength(1);
  expect(page.openings()[0].textContent).toContain('Office Assistant');
  expect(page.alerts()).toEqual([]);
});

test('leaving the workbench aborts the search in flight', async () => {
  const page = openWorkbench();
  const reply = Promise.withResolvers<Response>();
  await page.search(() => reply.promise);
  expect(api.signals[0]?.aborted).toBe(false);
  page.leave();
  expect(api.signals[0]?.aborted).toBe(true);
  reply.resolve(Response.json(jobSearchReply()));
  await reply.promise;
});

const challenged: Reply = () =>
  Response.json(
    { error: 'Verification required.' },
    { status: 401, headers: { 'X-SCC-Turnstile': 'public' } },
  );
const verification = () =>
  document.querySelector<HTMLDialogElement>('body > dialog');

test('a challenged search asks to verify in job-search words, and skipping it offers Retry search', async () => {
  const pending = stubTurnstile('pending');
  cleanups.push(() => pending.restore());
  const page = openWorkbench();
  await page.search(challenged);
  const dialog = verification()!;
  expect(dialog.getAttribute('aria-label')).toBe('Verify to search for jobs');
  expect(dialog.textContent).toContain('Verify to search for jobs');
  expect(dialog.textContent).not.toMatch(/suggestion/i);
  expect(pending.renders.map(({ action }) => action)).toEqual(['suggestions']);

  dialog.querySelector('button')!.click();
  await page.settle();
  await page.settle();
  expect(verification()).toBeNull();
  expect(page.alerts()[0]).toContain('verify');
  expect(page.button('Retry search')).toBeDefined();
});

test('a job search reuses the verified session Suggestions started', async () => {
  window.sessionStorage.setItem('scc:suggestion-resume', 'verified-resume');
  const proof = stubTurnstile();
  cleanups.push(() => proof.restore());
  const page = openWorkbench();
  await page.search(challenged, found(matchedOpening()));
  expect(
    api.headers.map((headers) => [
      headers.get('X-SCC-Resume'),
      headers.get('X-SCC-Turnstile'),
    ]),
  ).toEqual([
    ['verified-resume', null],
    ['verified-resume', 'proof-1'],
  ]);
  expect(page.openings()).toHaveLength(1);
});

test('leaving while the verification dialog is open closes it', async () => {
  const pending = stubTurnstile('pending');
  cleanups.push(() => pending.restore());
  const page = openWorkbench();
  await page.search(challenged);
  page.leave();
  await new Promise((done) => setTimeout(done, 0));
  expect(verification()).toBeNull();
  expect(pending.live()).toBe(0);
  expect(api.calls).toHaveLength(1);
});
