import { expect, test } from 'bun:test';
import type { Browser, Page } from 'puppeteer';
import { signSvix } from '../test/svix.ts';
import {
  click,
  clickLabel,
  emailsTo,
  openBrowser,
  previous,
  sessionCookie,
  stored,
  submit,
  type,
  waitPath,
  waitText,
} from './support.ts';

// Fictional people at a reserved example domain.
const CONTACT_EMAIL = 'mira.contact@example.com';
const SIGN_IN_EMAIL = 'mira.okafor@example.com';
const BOUNCED_EMAIL = 'returned.letter@example.com';
const info = {
  firstName: 'Mira',
  lastName: 'Okafor',
  city: 'Dayton',
  state: 'OH',
  zipCode: '45402',
  phone: '9375550100',
  email: CONTACT_EMAIL,
};
const EDITED_PHONE = '9375550199';
// The Worker refuses a second code for one Sign-in email inside a minute.
const COOLDOWN_MS = 61_000;
// Local workerd now and then holds a Durable Object's answer for seconds
// after the idle minute of a cooldown, so every wait here is a patient one.
const WAIT = 60_000;
const LOCAL_KEYS = ['scc:user', 'scc:user:backup', 'scc:sync'];

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

const localData = (page: Page) =>
  page.evaluate(
    (keys) => keys.map((key) => sessionStorage.getItem(key)),
    LOCAL_KEYS,
  );

const baseVersion = (page: Page) =>
  page.evaluate(
    () =>
      JSON.parse(sessionStorage.getItem('scc:sync') ?? '{}').baseVersionId as
        | string
        | undefined,
  );

const saveStatus = (page: Page, status: string) =>
  page.waitForFunction(
    (status) =>
      document.querySelector('[data-save-status]')?.textContent === status,
    { timeout: WAIT },
    status,
  );

// What the left pane lists, Latest first.
const versions = (page: Page) =>
  page.$$eval('[data-version]', (buttons) =>
    buttons.map((button) => ({
      id: button.getAttribute('data-version') ?? '',
      latest: Boolean(button.querySelector('[data-latest]')),
      text: button.textContent ?? '',
    })),
  );

const waitVersions = (page: Page, count: number) =>
  page.waitForFunction(
    (count) =>
      document.querySelectorAll('[data-version]').length === count &&
      document.querySelector('article[aria-label="Resume Preview"]'),
    { timeout: WAIT },
    count,
  );

const previewText = (page: Page) =>
  page.$eval(
    'article[aria-label="Resume Preview"]',
    (article) => article.textContent ?? '',
  );

// Reads the code out of the nth email the stub captured for the address and
// enters it in the popup the way the email shows it, `123 456`.
async function enterCode(page: Page, address: string, nth: number) {
  await page.waitForSelector('dialog[open] [name="code"]');
  const emails = await emailsTo(address, nth);
  expect(emails).toHaveLength(nth);
  const email = emails[nth - 1];
  const shown = email.text.match(/\b\d{3} \d{3}\b/)?.[0];
  if (!shown) throw new Error('No Verification code in the email');
  await type(page, 'code', shown);
  await clickLabel(page, 'Verify');
  return email;
}

async function expectSignedOutHome(browser: Browser, page: Page) {
  await waitPath(page, '/', WAIT);
  await page.waitForSelector('form[data-continue-email]');
  expect(await localData(page)).toEqual([null, null, null]);
  expect(await sessionCookie(browser)).toBeUndefined();
}

async function continueMyResume(page: Page, address: string) {
  await type(page, 'email', address);
  await clickLabel(page, 'Send code');
}

test('an owner saves a Resume, returns to its Resume timeline and deletes it', async () => {
  const { browser, page } = await openBrowser();
  page.setDefaultTimeout(WAIT);
  const errors: string[] = [];
  const apiCalls: string[] = [];
  page.on('pageerror', (error) => errors.push(String(error)));
  page.on('request', (request) => {
    const url = new URL(request.url());
    if (url.pathname.startsWith('/api/'))
      apiCalls.push(`${request.method()} ${url.pathname}${url.search}`);
  });
  try {
    // Build anonymously.
    await click(page, 'a[href="/info"]');
    await waitPath(page, '/info');
    for (const [name, value] of Object.entries(info))
      await type(page, name, value);
    await submit(page, '/experience');
    await saveStatus(page, 'Not saved');

    // Save my progress: the contact email is offered, any email is accepted.
    await clickLabel(page, 'Save my progress');
    await page.waitForSelector('form[data-save-email]');
    expect(
      await page.$eval(
        'form[data-save-email] [name="email"]',
        (input) => (input as HTMLInputElement).value,
      ),
    ).toBe(CONTACT_EMAIL);
    expect(
      await page.$eval('[data-save-sections]', (node) => node.textContent),
    ).toBe('Includes: Info');
    await type(page, 'email', SIGN_IN_EMAIL);
    await clickLabel(page, 'Send code');
    let sentAt = Date.now();

    const first = await enterCode(page, SIGN_IN_EMAIL, 1);
    expect(first.subject).toBe('Your SCC verification code');
    expect(first.from).toBe(
      'SCC Resume Builder <login@auth.avocadotechgroup.com>',
    );
    expect(first.to).toEqual([SIGN_IN_EMAIL]);
    expect(first.text).not.toContain('Okafor');

    await saveStatus(page, 'Saved');
    // Nothing of the Resume left the tab before the code was verified.
    expect(apiCalls.slice(0, 3)).toEqual([
      'POST /api/auth/request-code',
      'POST /api/auth/verify-code',
      'POST /api/timeline/versions',
    ]);
    expect(await page.$('dialog[open]')).toBeNull();
    const cookie = await sessionCookie(browser);
    expect(cookie).toMatchObject({
      httpOnly: true,
      secure: true,
      session: true,
      sameSite: 'Lax',
      path: '/',
    });
    expect(await page.evaluate(() => document.cookie)).not.toContain(
      'scc-session',
    );

    const firstVersionId = await baseVersion(page);
    expect(firstVersionId).toBeString();

    // Edit a Section: a second version saves on its own.
    await previous(page, '/info');
    await type(page, 'phone', EDITED_PHONE);
    await submit(page, '/experience');
    expect((await stored(page)).user.info.phone).toBe(EDITED_PHONE);
    await page.waitForFunction(
      (first) =>
        JSON.parse(sessionStorage.getItem('scc:sync') ?? '{}').baseVersionId !==
          first &&
        document.querySelector('[data-save-status]')?.textContent === 'Saved',
      { timeout: WAIT },
      firstVersionId,
    );

    // The two-pane Resume timeline.
    await click(page, 'a[href="/timeline"]');
    await waitPath(page, '/timeline', WAIT);
    await waitVersions(page, 2);
    const [latest, earliest] = await versions(page);
    expect(latest.latest).toBe(true);
    expect(latest.text).toContain('Updated Info');
    expect(latest.id).toBe(String(await baseVersion(page)));
    expect(earliest.id).toBe(String(firstVersionId));
    expect(earliest.latest).toBe(false);
    expect(earliest.text).toContain('First version');
    expect(await previewText(page)).toContain('937-555-0199');

    // The First version is read-only and leaves the editing copy alone.
    await click(page, `[data-version="${earliest.id}"]`);
    await page.waitForFunction(
      () =>
        document.querySelector('[data-viewing]')?.textContent ===
          'Earlier version' &&
        document
          .querySelector('article[aria-label="Resume Preview"]')
          ?.textContent?.includes('937-555-0100'),
      { timeout: WAIT },
    );
    expect(await previewText(page)).not.toContain('937-555-0199');
    expect(
      await page.$$eval(
        'article[aria-label="Resume Preview"] a, article[aria-label="Resume Preview"] button, article[aria-label="Resume Preview"] input',
        (controls) => controls.length,
      ),
    ).toBe(0);
    expect((await stored(page)).user.info.phone).toBe(EDITED_PHONE);

    // Moving between pages asked, in the background, for a newer Latest.
    expect(apiCalls).toContain('GET /api/timeline?background=1');

    // Sign out clears this browser and returns home.
    await clickLabel(page, 'Sign out');
    await expectSignedOutHome(browser, page);
    await page.goto(new URL('/timeline', page.url()).href);
    await waitText(page, 'Sign in to see your Resume timeline.');
    await clickLabel(page, 'Continue my resume');
    await waitPath(page, '/', WAIT);

    // Continue my resume: the cooldown holds, then a new code signs in.
    await continueMyResume(page, SIGN_IN_EMAIL);
    await page.waitForFunction(
      () =>
        /Please wait \d+ seconds before sending a new code\./.test(
          document.querySelector('[role="alert"]')?.textContent ?? '',
        ),
      { timeout: WAIT },
    );
    expect(await emailsTo(SIGN_IN_EMAIL, 1)).toHaveLength(1);
    await sleep(Math.max(0, sentAt + COOLDOWN_MS - Date.now()));
    await clickLabel(page, 'Send code');
    const second = await enterCode(page, SIGN_IN_EMAIL, 2);
    sentAt = Date.now();
    expect(second.text).not.toBe(first.text);
    await waitPath(page, '/timeline', WAIT);
    await waitVersions(page, 2);
    expect((await versions(page)).map(({ id }) => id)).toEqual([
      latest.id,
      earliest.id,
    ]);
    expect((await stored(page)).user.info).toEqual({
      ...info,
      phone: EDITED_PHONE,
    });

    // Delete one version.
    await click(page, `[data-delete-version="${earliest.id}"]`);
    await click(page, `[data-confirm-delete="${earliest.id}"] button`);
    await waitVersions(page, 1);
    expect(await versions(page)).toEqual([
      expect.objectContaining({ id: latest.id, latest: true }),
    ]);
    expect(await previewText(page)).toContain('937-555-0199');

    // Delete all saved data.
    await click(page, '[data-delete-all]');
    await click(page, '[data-confirm-delete="all"] button');
    await expectSignedOutHome(browser, page);

    // The Sign-in email verifies again and owns nothing.
    await sleep(Math.max(0, sentAt + COOLDOWN_MS - Date.now()));
    await continueMyResume(page, SIGN_IN_EMAIL);
    await enterCode(page, SIGN_IN_EMAIL, 3);
    await waitText(page, 'No saved resume for this email yet.');
    expect(new URL(page.url()).pathname).toBe('/');
    expect(
      await page.$$eval('a', (links) =>
        links.some((link) => link.textContent === 'Start my resume'),
      ),
    ).toBe(true);
    expect((await localData(page))[0]).toBeNull();
    expect(errors).toEqual([]);
  } finally {
    await browser.close();
  }
}, 330_000);

test('a Sign-in email that bounced is refused a code and sent nothing', async () => {
  const body = JSON.stringify({
    type: 'email.bounced',
    created_at: new Date().toISOString(),
    data: {
      to: [BOUNCED_EMAIL],
      subject: 'Your SCC verification code',
      bounce: { type: 'Permanent', subType: 'General', message: 'Unknown' },
    },
  });
  const id = `msg_${crypto.randomUUID()}`;
  const timestamp = Math.floor(Date.now() / 1000);
  const delivered = await fetch(
    `${process.env.SCC_E2E_ORIGIN}/api/webhooks/resend`,
    {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'svix-id': id,
        'svix-timestamp': String(timestamp),
        'svix-signature': signSvix(body, {
          id,
          timestamp,
          secret: process.env.SCC_E2E_WEBHOOK_SECRET ?? '',
        }),
      },
      body,
    },
  );
  expect(delivered.status).toBe(200);

  const { browser, page } = await openBrowser();
  try {
    await continueMyResume(page, BOUNCED_EMAIL);
    await waitText(
      page,
      "We can't send verification codes to this email address. Try a different email address.",
    );
    expect(await page.$('dialog[open]')).toBeNull();
    expect(await emailsTo(BOUNCED_EMAIL, 0)).toEqual([]);
  } finally {
    await browser.close();
  }
}, 60_000);
