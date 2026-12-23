import { expect, test } from 'bun:test';
import type { Page } from 'puppeteer';
import {
  EMPTY_ROLE,
  type JobProviderCall,
  OUTAGE_ROLE,
} from './job-search-stub.ts';
import {
  clickLabel,
  openBrowser,
  seed,
  stored,
  submit,
  waitPath,
  waitText,
} from './support.ts';

const RAIL = 'section[aria-labelledby]';
const AREA = `${RAIL} select`;
const ROLE = `${RAIL} input[type="text"]`;

async function replaceRole(page: Page, role: string) {
  await page.click(ROLE, { count: 3 });
  await page.keyboard.press('Backspace');
  await page.type(ROLE, role);
}

const openings = (page: Page) =>
  page.$$eval(`${RAIL} ol > li h3 .font-semibold`, (titles) =>
    titles.map((title) => title.textContent),
  );
const roleValue = (page: Page) =>
  page.$eval(ROLE, (input) => (input as HTMLInputElement).value);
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

test('User goes from Preview to Colorado Matched openings, a gap Revisit, a shortlist, a retry and an empty search', async () => {
  const { browser, page } = await openBrowser();
  const errors: string[] = [];
  const outsideRequests: string[] = [];
  page.on('pageerror', (error) => errors.push(String(error)));
  page.on('request', (request) => {
    const { origin, protocol } = new URL(request.url());
    if (protocol.startsWith('http') && origin !== process.env.SCC_E2E_ORIGIN)
      outsideRequests.push(request.url());
  });
  try {
    await seed(page);
    await page.goto('http://localhost:5199/resume');
    await clickLabel(page, 'Find matching jobs');
    await waitPath(page, '/jobs');
    await waitText(page, 'Colorado job matching');

    expect(await roleValue(page)).toBe('');
    await replaceRole(page, 'Warehouse Associate');
    await page.select(AREA, 'denver-metro');
    await clickLabel(page, 'Find matching jobs');
    await waitText(page, '3 matching openings');
    expect(await openings(page)).toEqual([
      'Warehouse Associate',
      'Supply Clerk',
      'Forklift Trainer',
    ]);
    expect(await providerCalls('Warehouse Associate')).toEqual([
      'jsearch 200',
      'usajobs 200',
    ]);
    expect(
      await providerCalls('Warehouse Associate in Denver, Colorado'),
    ).toEqual(['jsearch 200']);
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
    expect(await roleValue(page)).toBe('Warehouse Associate');
    expect(await savedCount(page)).toBe('1 saved');
    await waitText(page, 'Saved from earlier searches');
    expect(await openings(page)).toEqual([]);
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
    await clickLabel(page, 'Retry search');
    await waitText(page, '2 matching openings');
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
    await clickLabel(page, 'Widen search');
    await waitText(page, '3 matching openings');
    expect(await roleValue(page)).toBe('');
    expect(await providerCalls('jobs in Denver, Colorado')).toEqual([
      'jsearch 200',
    ]);
    expect(await savedCount(page)).toBe('2 saved');

    expect(errors).toEqual([]);
    expect(outsideRequests).toEqual([]);
  } finally {
    await browser.close();
  }
}, 60000);
