import { expect, test } from 'bun:test';
import type { HTTPResponse, Page } from 'puppeteer';
import { JOB_SEARCH_KEY } from '../app/jobs/tab-storage.ts';
import type { JobSearchRequest } from '../shared/schemas/jobs.ts';
import type { RoleIdeasRequest } from '../shared/schemas/role-ideas.ts';
import { seededEnvelope } from './fixtures.ts';
import {
  EMPTY_ROLE,
  type JobProviderCall,
  OUTAGE_ROLE,
  ROLE_IDEAS,
} from './job-search-stub.ts';
import {
  clickLabel,
  enterCode,
  exportResume,
  openBrowser,
  saveStatus,
  seed,
  stored,
  submit,
  type,
  waitPath,
  waitText,
} from './support.ts';

const SIGN_IN_EMAIL = 'ada.jobs@example.com';
const CALLOUT = 'Next step: Find matching jobs';
const RAIL = 'section[aria-labelledby]';
const AREA = `${RAIL} select`;
const ROLE = `${RAIL} input[type="text"]`;
const INTERESTS = `${RAIL} input[id$="-interests"]`;
const IDEAS = `${RAIL} ul[aria-label="Role ideas"]`;
const MATCH_USING = `${RAIL} fieldset:last-of-type button`;

async function replaceRole(page: Page, role: string) {
  await page.click(ROLE, { count: 3 });
  await page.keyboard.press('Backspace');
  await page.type(ROLE, role);
}

const openings = (page: Page) =>
  page.$$eval(`${RAIL} ol > li h3 .font-semibold`, (titles) =>
    titles.map((title) => title.textContent),
  );
const inputValue = (page: Page, selector: string) =>
  page.$eval(selector, (input) => (input as HTMLInputElement).value);
const roleValue = (page: Page) => inputValue(page, ROLE);
const ideaTitles = (page: Page) =>
  page.$$eval(`${IDEAS} button > :first-child`, (titles) =>
    titles.map((title) => title.textContent),
  );
const matchUsing = (page: Page) =>
  page.$$eval(MATCH_USING, (buttons) =>
    buttons.map((button) => button.textContent),
  );
const jobSearchLinks = (page: Page) =>
  page.$$eval('a[href="/jobs"]', (links) =>
    links.map((link) => link.textContent),
  );
const jobSearchRecord = (page: Page) =>
  page.evaluate((key) => sessionStorage.getItem(key), JOB_SEARCH_KEY);
const waitGone = (page: Page, selector: string) =>
  page.waitForSelector(selector, { hidden: true });
const areaValue = (page: Page) =>
  page.$eval(AREA, (select) => (select as HTMLSelectElement).value);
const savedCount = (page: Page) =>
  page.$eval(`${RAIL} h2 + [role="status"]`, (badge) => badge.textContent);

async function providerCalls(role: string) {
  const response = await fetch(
    `${process.env.SCC_E2E_STUB}/job-provider-calls`,
  );
  return ((await response.json()) as JobProviderCall[])
    .filter(({ keywords }) => keywords.includes(role))
    .map(({ provider, status }) => `${provider} ${status}`)
    .toSorted();
}

const isFor = (pathname: string) => (response: HTTPResponse) =>
  new URL(response.url()).pathname === pathname;
const sectionsIn = ({ resume }: Pick<JobSearchRequest, 'resume'>) =>
  Object.keys(resume).toSorted();

/** Page errors, requests that left the app, and what job search sent the Worker. */
function watchPage(page: Page) {
  const seen = {
    errors: [] as string[],
    outsideRequests: [] as string[],
    searches: [] as JobSearchRequest[],
    brainstorms: [] as RoleIdeasRequest[],
  };
  page.on('pageerror', (error) => seen.errors.push(String(error)));
  page.on('request', (request) => {
    const { origin, pathname, protocol } = new URL(request.url());
    if (protocol.startsWith('http') && origin !== process.env.SCC_E2E_ORIGIN)
      seen.outsideRequests.push(request.url());
    if (pathname === '/api/jobs/search')
      seen.searches.push(JSON.parse(request.postData() ?? '{}'));
    if (pathname === '/api/jobs/role-ideas')
      seen.brainstorms.push(JSON.parse(request.postData() ?? '{}'));
  });
  return seen;
}

test('Preview offers job search once a Section can be matched, and its callout after an Export can be dismissed', async () => {
  const { browser, page } = await openBrowser();
  const { errors, outsideRequests } = watchPage(page);
  try {
    const envelope = seededEnvelope();
    await seed(page, { ...envelope, user: { info: envelope.user.info } });
    await page.goto('http://localhost:5199/resume');
    const { flags } = await page.evaluate(async () =>
      (await fetch('/api/flags')).json(),
    );
    expect(flags.jobSearchDemo).toBe(true);
    await exportResume(page, 'PDF');
    expect(await jobSearchLinks(page)).toEqual([]);

    await seed(page);
    await page.goto('http://localhost:5199/resume');
    await page.waitForSelector('a[href="/jobs"]');
    expect(await jobSearchLinks(page)).toEqual(['Find matching jobs']);
    await exportResume(page, 'PDF');
    await waitText(page, CALLOUT);
    await clickLabel(page, 'Dismiss');
    await page.waitForFunction(
      (callout) => !document.body.innerText.includes(callout),
      {},
      CALLOUT,
    );
    await exportResume(page, 'DOCX');
    expect(await jobSearchLinks(page)).toEqual(['Find matching jobs']);

    expect(errors).toEqual([]);
    expect(outsideRequests).toEqual([]);
  } finally {
    await browser.close();
  }
}, 60_000);

test('User goes from an Export to Role ideas, Matched openings, a gap Revisit, a retry, an empty search and a sign-out that clears it all', async () => {
  const { browser, page } = await openBrowser();
  const { errors, outsideRequests, searches, brainstorms } = watchPage(page);
  const [picked] = ROLE_IDEAS;
  const allIdeas = ROLE_IDEAS.map(({ title }) => title);
  try {
    await seed(page);
    await page.goto('http://localhost:5199/resume');
    await page.waitForSelector('a[href="/jobs"]');
    await exportResume(page, 'PDF');
    await clickLabel(page, CALLOUT);
    await waitPath(page, '/jobs');
    await waitText(page, 'Colorado job matching');

    expect(await roleValue(page)).toBe('');
    await page.select(AREA, 'denver-metro');
    await clickLabel(page, '✓ Summary');
    expect(await page.$(INTERESTS)).toBeNull();
    await clickLabel(page, '▸ Brainstorm role ideas');
    await page.waitForSelector(INTERESTS);
    await page.type(INTERESTS, 'hands-on work');
    await clickLabel(page, 'Generate role ideas');
    await page.waitForSelector(IDEAS);
    await waitText(page, 'These are ideas to search for, not live openings.');
    expect(await ideaTitles(page)).toEqual(allIdeas);
    expect(brainstorms.map(({ interests }) => interests)).toEqual([
      'hands-on work',
    ]);
    expect(brainstorms.map(sectionsIn)).toEqual([['experience', 'skills']]);
    expect(await roleValue(page)).toBe('');

    await clickLabel(page, `${picked.title}${picked.whyItTransfers}`);
    await page.waitForFunction(
      (selector, title) =>
        document.querySelector<HTMLInputElement>(selector)?.value === title,
      {},
      ROLE,
      picked.title,
    );
    expect(searches).toEqual([]);
    expect(await providerCalls(picked.title)).toEqual([]);

    await clickLabel(page, 'Find matching jobs');
    await waitText(page, '3 matching openings');
    expect(await openings(page)).toEqual([
      'Warehouse Associate',
      'Supply Clerk',
      'Forklift Trainer',
    ]);
    expect(await providerCalls(picked.title)).toEqual([
      'jsearch 200',
      'usajobs 200',
    ]);
    expect(await providerCalls(`${picked.title} in Denver, Colorado`)).toEqual([
      'jsearch 200',
    ]);
    expect(searches).toHaveLength(1);
    expect(searches[0]).toMatchObject({
      area: 'denver-metro',
      workMode: 'any',
      targetRole: picked.title,
    });
    expect(sectionsIn(searches[0])).toEqual(['experience', 'skills']);
    await waitText(page, 'Your order picking and forklift work match');
    await waitText(page, 'No gaps spotted between your Resume');
    await waitText(page, '$21–$24 per hour');
    expect(
      await page.$eval(`${RAIL} ol a[target="_blank"]`, (link) => [
        link.textContent,
        link.getAttribute('href'),
      ]),
    ).toEqual([
      'Apply directly ↗',
      'https://careers.frontrangefreight.example/warehouse',
    ]);

    await page.click(`${RAIL} ol > li:nth-child(1) button[aria-pressed]`);
    await waitText(page, '1 saved');
    await page.click(`${RAIL} ol > li:nth-child(3) h3 button`);
    await waitText(page, 'The listing asks for OSHA 10 training.');
    await clickLabel(page, 'Edit Skills on Resume →');
    await waitPath(page, '/skills');
    expect(new URL(page.url()).searchParams.get('returnUrl')).toBe('/jobs');
    await submit(page, '/jobs');
    expect((await stored(page)).user.skills.expertRecommended).toEqual([
      'TypeScript',
    ]);

    await page.waitForSelector(AREA);
    expect(await areaValue(page)).toBe('denver-metro');
    expect(await roleValue(page)).toBe(picked.title);
    expect(await matchUsing(page)).toEqual([
      '✓ Experience',
      '✓ Skills',
      '+ Education',
      '+ Summary',
    ]);
    expect(await inputValue(page, INTERESTS)).toBe('hands-on work');
    expect(await ideaTitles(page)).toEqual(allIdeas);
    expect(await savedCount(page)).toBe('1 saved');
    await waitText(page, 'Saved from earlier searches');
    expect(await openings(page)).toEqual([]);
    expect(await page.$eval('body', (body) => body.innerText)).not.toContain(
      'matching openings',
    );
    expect(searches).toHaveLength(1);
    await clickLabel(page, 'Find matching jobs');
    await waitText(page, '3 matching openings');
    expect(await savedCount(page)).toBe('1 saved');
    await page.click(`${RAIL} ol > li:nth-child(2) button[aria-pressed]`);
    await waitText(page, '2 saved');

    await replaceRole(page, OUTAGE_ROLE);
    await clickLabel(page, 'Find matching jobs');
    await waitText(page, "The job search couldn't be completed right now.");
    expect(await providerCalls(OUTAGE_ROLE)).toEqual([
      'jooble 500',
      'jsearch 500',
      'usajobs 500',
    ]);
    await clickLabel(page, '✓ Skills');
    await waitText(page, `Retry search looks for “${OUTAGE_ROLE}”.`);
    await waitText(page, 'Matching with: Experience.');
    await clickLabel(page, 'Retry search');
    await waitText(page, '2 matching openings');
    const [failed, retried] = searches.slice(-2);
    expect(sectionsIn(failed)).toEqual(['experience', 'skills']);
    expect(sectionsIn(retried)).toEqual(['experience']);
    expect({ ...retried, resume: undefined }).toEqual({
      ...failed,
      resume: undefined,
    });
    expect(await openings(page)).toEqual(['Overnight Stocker', 'Supply Clerk']);
    expect(await providerCalls(OUTAGE_ROLE)).toEqual([
      'jooble 200',
      'jooble 500',
      'jsearch 500',
      'jsearch 500',
      'usajobs 200',
      'usajobs 500',
    ]);
    expect(await savedCount(page)).toBe('2 saved');

    await replaceRole(page, EMPTY_ROLE);
    await clickLabel(page, 'Find matching jobs');
    await waitText(page, '0 matching openings');
    await waitText(page, 'No openings fit this search right now.');
    await clickLabel(page, '▾ Brainstorm role ideas');
    await waitGone(page, INTERESTS);
    await clickLabel(page, 'Open Brainstorm role ideas');
    await page.waitForFunction(
      (selector) =>
        document.activeElement !== null &&
        document.activeElement === document.querySelector(selector),
      {},
      INTERESTS,
    );
    expect(await ideaTitles(page)).toEqual(allIdeas);
    await clickLabel(page, 'Widen search');
    await waitText(page, '3 matching openings');
    expect(await roleValue(page)).toBe('');
    expect(await providerCalls('jobs in Denver, Colorado')).toEqual([
      'jsearch 200',
    ]);
    expect(await savedCount(page)).toBe('2 saved');

    await clickLabel(page, '← Preview');
    await waitPath(page, '/resume');
    await clickLabel(page, 'Save my progress');
    await page.waitForSelector('form[data-save-email]');
    await type(page, 'email', SIGN_IN_EMAIL);
    await clickLabel(page, 'Send code');
    await enterCode(page, SIGN_IN_EMAIL, 1);
    await saveStatus(page, 'Saved');
    await waitText(page, CALLOUT);
    expect(await jobSearchRecord(page)).toBeString();
    const signedOut = page.waitForResponse(isFor('/api/auth/sign-out'));
    await clickLabel(page, 'Sign out');
    await signedOut;
    await waitPath(page, '/');
    expect(await stored(page)).toBeNull();
    expect(await jobSearchRecord(page)).toBeNull();

    await seed(page);
    await page.goto('http://localhost:5199/jobs');
    await page.waitForSelector(AREA);
    expect(await areaValue(page)).toBe('all-colorado');
    expect(await roleValue(page)).toBe('');
    expect(await matchUsing(page)).toEqual([
      '✓ Experience',
      '✓ Skills',
      '+ Education',
      '✓ Summary',
    ]);
    expect(await savedCount(page)).toBe('');
    expect(await page.$(INTERESTS)).toBeNull();

    expect(errors).toEqual([]);
    expect(outsideRequests).toEqual([]);
  } finally {
    await browser.close();
  }
}, 120_000);
