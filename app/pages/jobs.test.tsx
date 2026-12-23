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
import { roleIdea, roleIdeas } from '../../test/role-ideas.ts';
import { createSessionStorageMock } from '../../test/storage.ts';
import { type User, userStorage } from '../user.ts';
import { JobsPage } from './jobs.tsx';

const SEARCH = '/api/jobs/search';
const ROLE_IDEAS = '/api/jobs/role-ideas';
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

function openWorkbench(props: { user: User; error?: string } = { user }) {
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
    reload: (reloaded: User) =>
      view.act(() => view.root.render(<JobsPage user={reloaded} />)),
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
    async brainstorm(...replies: Reply[]) {
      api.replies[ROLE_IDEAS] = replies;
      await act.click('Generate role ideas');
    },
    ideas: () => [
      ...view.container.querySelectorAll<HTMLElement>(
        '[aria-label="Role ideas"] li',
      ),
    ],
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
  expect(role.value).toBe('');
  expect(role.placeholder).toBe(
    'Optional — leave blank to search all openings, or brainstorm below',
  );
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

test('the role starts blank whatever the Resume says, and a blank one searches all jobs', async () => {
  const page = openWorkbench();
  const role = () =>
    page.field<HTMLInputElement>('Role focus (optional)').value;
  expect(role()).toBe('');
  await page.press(page.toggle('Experience'));
  expect(role()).toBe('');
  await page.fill('Role focus (optional)', 'Driver');
  await page.press(page.toggle('Experience'));
  expect(role()).toBe('Driver');

  await page.fill('Role focus (optional)', '');
  await page.search(found());
  expect(api.calls).toHaveLength(1);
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

test('saved Matched openings stay saved across searches', async () => {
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
    'Experience and Skills before either was answered',
    { experience: undefined, skills: undefined },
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
    [['Add Education', '/education-level?returnUrl=%2Fjobs']],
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

test('a page that could not read the User counts no visit until it opens', async () => {
  const page = openWorkbench({ user: {}, error: 'Unavailable' });
  await page.settle();
  expect(page.alerts()).toEqual(['Unavailable']);
  expect(pinged()).toEqual([]);
  await page.reload(user);
  await page.settle();
  expect(pinged()).toEqual([{ event: 'visit' }]);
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

test('opening a link with the middle button counts it once, and a right-click counts nothing', async () => {
  const page = openWorkbench();
  await page.search(found(matchedOpening({ match: { fitLevel: 'good' } })));
  const press = async (label: string, button: number) => {
    link(page.container, label)!.dispatchEvent(
      new MouseEvent('auxclick', { bubbles: true, cancelable: true, button }),
    );
    await page.settle();
  };
  for (const label of ['Apply on USAJOBS ↗', 'Honest Jobs ↗']) {
    await press(label, 2);
    await press(label, 1);
  }
  expect(pinged()).toEqual([
    { event: 'visit' },
    { event: 'apply_click', fitLevel: 'good' },
    { event: 'fair_chance_click', board: 'honest-jobs' },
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

const BRAINSTORM = 'Brainstorm role ideas';
const INTERESTS = 'Interests (optional)';
const brainstormToggle = (page: ReturnType<typeof openWorkbench>) =>
  page.toggle(BRAINSTORM);

test('the brainstorm starts collapsed and sends nothing until asked', async () => {
  const page = openWorkbench();
  const toggle = brainstormToggle(page);
  expect(toggle.getAttribute('aria-expanded')).toBe('false');
  expect(page.field(INTERESTS)).toBeNull();
  expect(page.button('Generate role ideas')).toBeUndefined();
  await page.press(toggle);
  expect(toggle.getAttribute('aria-expanded')).toBe('true');
  expect(page.field<HTMLInputElement>(INTERESTS).maxLength).toBe(200);
  expect(page.text()).toContain('not live openings');
  expect(api.calls).toEqual([]);
});

test('a brainstorm sends only the chosen Sections and optional interests', async () => {
  const page = openWorkbench();
  await page.press(brainstormToggle(page));
  for (const section of ['Experience', 'Education', 'Summary'])
    await page.press(page.toggle(section));
  await page.brainstorm(jsonReply({ ideas: roleIdeas(3) }));
  await page.fill(INTERESTS, '  working on cars ');
  await page.brainstorm(jsonReply({ ideas: roleIdeas(5) }));
  const resume = { skills: user.skills };
  expect(api.calls).toEqual([
    { method: 'POST', path: ROLE_IDEAS, body: { resume } },
    {
      method: 'POST',
      path: ROLE_IDEAS,
      body: { interests: 'working on cars', resume },
    },
  ]);
  expect(page.ideas()).toHaveLength(5);
});

test('Role ideas stay apart from Openings, and picking one only fills Role focus', async () => {
  const page = openWorkbench();
  await page.search(found(matchedOpening()));
  await page.press(brainstormToggle(page));
  await page.brainstorm(
    jsonReply({
      ideas: [roleIdea({ title: 'Automotive Technician' }), ...roleIdeas(2)],
    }),
  );
  const [first] = page.ideas();
  expect(page.ideas()).toHaveLength(3);
  expect(first.textContent).toContain('Automotive Technician');
  expect(first.textContent).toContain('Your floor machine repairs');
  expect(page.openings()).toHaveLength(1);
  expect(page.openings()[0].contains(first)).toBe(false);

  await page.press(first.querySelector('button')!);
  const role = page.field<HTMLInputElement>('Role focus (optional)');
  expect(role.value).toBe('Automotive Technician');
  expect(document.activeElement).toBe(role);
  expect(api.paths()).toEqual([SEARCH, ROLE_IDEAS]);

  await page.fill('Role focus (optional)', 'Automotive Helper');
  await page.search(found());
  expect(api.calls[2].body?.targetRole).toBe('Automotive Helper');
});

test('Enter in the interests field brainstorms instead of searching', async () => {
  const page = openWorkbench();
  await page.press(brainstormToggle(page));
  api.replies[ROLE_IDEAS] = [jsonReply({ ideas: roleIdeas(3) })];
  const enter = new KeyboardEvent('keydown', {
    key: 'Enter',
    bubbles: true,
    cancelable: true,
  });
  page.field(INTERESTS).dispatchEvent(enter);
  await page.settle();
  expect(enter.defaultPrevented).toBe(true);
  expect(api.paths()).toEqual([ROLE_IDEAS]);
});

test('a brainstorm in flight cannot be sent twice, and survives collapsing', async () => {
  const page = openWorkbench();
  await page.press(brainstormToggle(page));
  const reply = Promise.withResolvers<Response>();
  await page.brainstorm(() => reply.promise);
  expect(page.button('Generating…')?.disabled).toBe(true);
  expect(page.button('Find matching jobs')?.disabled).toBe(false);
  await page.press(brainstormToggle(page));
  reply.resolve(Response.json({ ideas: roleIdeas(3) }));
  await page.settle();
  await page.settle();
  expect(page.ideas()).toEqual([]);
  await page.press(brainstormToggle(page));
  expect(page.ideas()).toHaveLength(3);
});

test('a brainstorm needs a Section to work from', async () => {
  const page = openWorkbench({
    user: { info: summaryUser.info, summary: { summary } },
  });
  await page.press(brainstormToggle(page));
  await page.press(page.toggle('Summary'));
  expect(page.button('Generate role ideas')?.disabled).toBe(true);
});

test('an answer with no Role ideas says so', async () => {
  const page = openWorkbench();
  await page.press(brainstormToggle(page));
  await page.brainstorm(jsonReply({ ideas: [] }));
  expect(page.ideas()).toEqual([]);
  expect(page.text()).toContain("We couldn't find role ideas");
});

for (const [name, reply, message] of [
  ['provider failure', refused(502), "couldn't be generated"],
  ['timeout', refused(504), "couldn't be generated"],
  ['dismissed verification', refused(401), 'verify'],
  [
    'lost connection',
    async () => {
      throw new TypeError('Failed to fetch');
    },
    'Check your internet connection',
  ],
] as [string, Reply, string][]) {
  test(`a brainstorm ${name} offers Retry and leaves the search alone`, async () => {
    const page = openWorkbench();
    await page.search(found(matchedOpening()));
    await page.press(brainstormToggle(page));
    await page.brainstorm(reply, jsonReply({ ideas: roleIdeas(3) }));
    expect(page.alerts()).toHaveLength(1);
    expect(page.alerts()[0]).toContain(message);
    expect(page.alerts()[0]).toContain(UNAFFECTED);
    expect(page.openings()).toHaveLength(1);
    expect(page.button('Find matching jobs')?.disabled).toBe(false);

    await page.press(page.toggle('Experience'));
    await page.click('Retry role ideas');
    expect(page.alerts()).toEqual([]);
    expect(page.ideas()).toHaveLength(3);
    expect(api.calls[2].body?.resume).not.toHaveProperty('experience');
  });
}

for (const [name, reply, message] of [
  ['request limit', refused(429), 'limit reached'],
  ['region restriction', refused(403), "aren't available in your region"],
  ['filtered input', refused(400, 'filtered'), 'Edit your interests'],
  ['rejected input', refused(400), "couldn't be sent"],
] as [string, Reply, string][]) {
  test(`a brainstorm ${name} says why and offers no Retry`, async () => {
    const page = openWorkbench();
    await page.press(brainstormToggle(page));
    await page.brainstorm(reply);
    expect(page.alerts()).toHaveLength(1);
    expect(page.alerts()[0]).toContain(message);
    expect(page.alerts()[0]).toContain(UNAFFECTED);
    expect(page.button('Retry role ideas')).toBeUndefined();
  });
}

test('a failed brainstorm keeps the Role ideas already shown', async () => {
  const page = openWorkbench();
  await page.press(brainstormToggle(page));
  await page.brainstorm(jsonReply({ ideas: roleIdeas(3) }));
  await page.brainstorm(refused(502));
  expect(page.alerts()).toHaveLength(1);
  expect(page.ideas()).toHaveLength(3);
});

test('a challenged brainstorm asks to verify in its own words', async () => {
  const pending = stubTurnstile('pending');
  cleanups.push(() => pending.restore());
  const page = openWorkbench();
  await page.press(brainstormToggle(page));
  await page.brainstorm(challenged);
  expect(verification()?.getAttribute('aria-label')).toBe(
    'Verify to get role ideas',
  );
});

test('leaving the workbench aborts the brainstorm in flight', async () => {
  const page = openWorkbench();
  await page.press(brainstormToggle(page));
  await page.brainstorm(() => new Promise(() => {}));
  page.leave();
  expect(api.signals[0]?.aborted).toBe(true);
});

test('an empty result quietly offers the brainstorm beside Widen search', async () => {
  const page = openWorkbench();
  await page.fill('Role focus (optional)', 'Lighthouse Keeper');
  await page.search(found());
  expect(page.button('Widen search')).toBeDefined();
  expect(link(page.container, 'Honest Jobs ↗')).toBeDefined();
  await page.click('Open Brainstorm role ideas');
  expect(brainstormToggle(page).getAttribute('aria-expanded')).toBe('true');
  expect(document.activeElement).toBe(page.field(INTERESTS));
  expect(api.paths()).toEqual([SEARCH]);

  await page.search(found(matchedOpening()));
  expect(page.button('Open Brainstorm role ideas')).toBeUndefined();
});

async function workOnSearch(page: ReturnType<typeof openWorkbench>) {
  await page.fill('Colorado area', 'pueblo');
  await page.click('Hybrid');
  await page.press(page.toggle('Education'));
  await page.press(brainstormToggle(page));
  await page.fill('Interests (optional)', 'fixing cars');
  await page.brainstorm(jsonReply({ ideas: roleIdeas(3) }));
  await page.press(page.ideas()[1].querySelector('button')!);
  await page.search(found(matchedOpening(), second));
  await page.press(saveButton(page.openings()[0]));
}

function expectUntouched(page: ReturnType<typeof openWorkbench>) {
  expect(page.field<HTMLSelectElement>('Colorado area').value).toBe(
    'all-colorado',
  );
  expect(page.button('Any')?.getAttribute('aria-pressed')).toBe('true');
  expect(page.toggle('Education').getAttribute('aria-pressed')).toBe('true');
  expect(page.field<HTMLInputElement>('Role focus (optional)').value).toBe('');
  expect(brainstormToggle(page).getAttribute('aria-expanded')).toBe('false');
  expect(savedOpenings(page.container)).toBeUndefined();
  expect(page.openings()).toEqual([]);
}

test('a Revisit restores the search preferences, Role ideas and Shortlist, but not the results', async () => {
  const page = openWorkbench();
  await workOnSearch(page);
  page.leave();

  const back = openWorkbench();
  expect(back.button('Hybrid')?.getAttribute('aria-pressed')).toBe('true');
  expect(back.toggle('Education').getAttribute('aria-pressed')).toBe('false');
  expect(back.toggle('Experience').getAttribute('aria-pressed')).toBe('true');
  expect(back.field<HTMLInputElement>('Role focus (optional)').value).toBe(
    'Maintenance Technician 2',
  );
  expect(back.field<HTMLInputElement>('Interests (optional)').value).toBe(
    'fixing cars',
  );
  expect(back.ideas()).toHaveLength(3);
  expect(back.text()).toContain('1 saved');
  const saved = savedOpenings(back.container)!;
  expect(saved.textContent).toContain('Records Clerk');
  expect(link(saved, 'USAJOBS')?.getAttribute('href')).toBe(
    'https://www.usajobs.gov',
  );
  expect(back.openings()).toEqual([]);
  expect(back.text()).not.toContain('matching opening');
  expect(back.text()).not.toContain('Office Assistant');
  expect(api.calls).toHaveLength(2);

  await back.press(saveButton(saved.querySelector('li')!));
  await back.search(found(second));
  expect(api.calls[2].body).toMatchObject({
    area: 'pueblo',
    workMode: 'hybrid',
    targetRole: 'Maintenance Technician 2',
  });
  expect(api.calls[2].body?.resume).not.toHaveProperty('education');
  back.leave();
  expect(savedOpenings(openWorkbench().container)).toBeUndefined();
});

test('a Revisit does not bring back a failed search', async () => {
  const page = openWorkbench();
  await page.search(refused(502));
  expect(page.alerts()).toHaveLength(1);
  page.leave();
  const back = openWorkbench();
  expect(back.alerts()).toEqual([]);
  expect(back.button('Retry search')).toBeUndefined();
});

const JOB_SEARCH_KEY = 'scc:job-search';

for (const [name, stored] of [
  ['text that is not JSON', () => '{'],
  [
    'a record from another version',
    (raw: string) => JSON.stringify({ ...JSON.parse(raw), version: 0 }),
  ],
  [
    'a saved opening with an unsafe link',
    (raw: string) =>
      raw.replace('https://www.usajobs.gov/job/1', 'javascript:alert(1)'),
  ],
  [
    'an unknown Colorado area',
    (raw: string) => raw.replace('"pueblo"', '"wyoming"'),
  ],
] as [string, (raw: string) => string][]) {
  test(`${name} in tab storage opens the Split Workbench untouched`, async () => {
    const page = openWorkbench();
    await workOnSearch(page);
    page.leave();
    const raw = window.sessionStorage.getItem(JOB_SEARCH_KEY)!;
    const damaged = stored(raw);
    expect(damaged).not.toBe(raw);
    window.sessionStorage.setItem(JOB_SEARCH_KEY, damaged);

    const back = openWorkbench();
    expectUntouched(back);
    await back.click('Remote');
    back.leave();
    expect(openWorkbench().button('Remote')?.getAttribute('aria-pressed')).toBe(
      'true',
    );
  });
}

const refuse = () => {
  throw new DOMException('Refused');
};

function replaceTabStorage(property: PropertyDescriptor) {
  const original = Object.getOwnPropertyDescriptor(window, 'sessionStorage')!;
  Object.defineProperty(window, 'sessionStorage', {
    configurable: true,
    ...property,
  });
  cleanups.push(() =>
    Object.defineProperty(window, 'sessionStorage', original),
  );
}

for (const [name, property] of [
  ['cannot be opened', () => ({ get: refuse })],
  [
    'refuses every write',
    () => ({
      value: Object.assign(createSessionStorageMock(), { setItem: refuse }),
    }),
  ],
  [
    'refuses every read',
    () => ({
      value: Object.assign(createSessionStorageMock(), { getItem: refuse }),
    }),
  ],
] as [string, () => PropertyDescriptor][]) {
  test(`the Split Workbench works while tab storage ${name}`, async () => {
    replaceTabStorage(property());
    const page = openWorkbench();
    await workOnSearch(page);
    expect(api.paths()).toEqual([ROLE_IDEAS, SEARCH]);
    expect(page.openings()).toHaveLength(2);
    expect(page.text()).toContain('1 saved');
    page.leave();
    expectUntouched(openWorkbench());
  });

  test(`while tab storage ${name}, requests share one Resume identifier until the User is cleared`, async () => {
    replaceTabStorage(property());
    const proof = stubTurnstile();
    cleanups.push(() => proof.restore());
    const page = openWorkbench();
    await page.search(challenged, found(matchedOpening()));
    await page.press(brainstormToggle(page));
    await page.brainstorm(jsonReply({ ideas: roleIdeas(3) }));
    userStorage.clear();
    await page.brainstorm(jsonReply({ ideas: roleIdeas(3) }));
    const [first, verified, ideas, afterClear] = api.headers.map((headers) =>
      headers.get('X-SCC-Resume'),
    );
    expect(first).toMatch(/^[0-9a-f-]{36}$/);
    expect([verified, ideas]).toEqual([first, first]);
    expect(api.headers[1].get('X-SCC-Turnstile')).toBe('proof-1');
    expect(afterClear).toMatch(/^[0-9a-f-]{36}$/);
    expect(afterClear).not.toBe(first);
  });
}

test('clearing the User while a search waits for verification sends nothing for the cleared Resume', async () => {
  const proof = stubTurnstile();
  cleanups.push(() => proof.restore());
  const page = openWorkbench();
  await page.search(() => {
    userStorage.clear();
    return challenged();
  });
  expect(api.paths()).toEqual([SEARCH]);
  expect(page.alerts()[0]).toContain('verify');
});

for (const [name, wipe] of [
  ['clearing the User', () => userStorage.clear()],
  ['replacing the User', () => userStorage.replace(user)],
] as const) {
  test(`${name} wipes the job search from the tab`, async () => {
    const page = openWorkbench();
    await workOnSearch(page);
    page.leave();
    wipe();
    expect(window.sessionStorage.getItem(JOB_SEARCH_KEY)).toBeNull();
    expectUntouched(openWorkbench());
  });

  test(`${name} under an open Split Workbench cannot be undone by a late answer or the next edit`, async () => {
    const page = openWorkbench();
    await workOnSearch(page);
    const reply = Promise.withResolvers<Response>();
    await page.brainstorm(() => reply.promise);
    wipe();
    reply.resolve(Response.json({ ideas: roleIdeas(5) }));
    await page.settle();
    await page.click('Remote');
    expect(window.sessionStorage.getItem(JOB_SEARCH_KEY)).toBeNull();

    await page.reload(user);
    expectUntouched(page);
  });
}

test('reloading the page without a wipe keeps the results', async () => {
  const page = openWorkbench();
  await workOnSearch(page);
  await page.reload(user);
  expect(page.openings()).toHaveLength(2);
});
