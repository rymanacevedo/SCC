import { expect } from 'bun:test';
import { mkdtemp, readdir, stat } from 'node:fs/promises';
import { join } from 'node:path';
import puppeteer, {
  type Browser,
  type ElementHandle,
  type Page,
} from 'puppeteer';
import { seededEnvelope } from './fixtures.ts';
import type { CapturedEmail } from './resend-stub.ts';
export async function openBrowser() {
  if (
    process.env.SCC_E2E_ORIGIN !== 'http://localhost:5199' ||
    !process.env.SCC_E2E_CHROME
  )
    throw new Error('Flow tests must run through bun run test:e2e');
  const browser = await puppeteer.launch({
    executablePath: process.env.SCC_E2E_CHROME,
    headless: true,
    args: ['--no-sandbox'],
  });
  const page = await browser.newPage();
  await page.setRequestInterception(true);
  page.on('request', (request) => {
    const url = new URL(request.url());
    if (
      url.origin === process.env.SCC_E2E_ORIGIN ||
      url.protocol === 'blob:' ||
      url.protocol === 'data:'
    )
      void request.continue();
    else
      void request.respond({
        status: 200,
        contentType: 'application/javascript',
        body: '',
      });
  });
  await page.goto(process.env.SCC_E2E_ORIGIN);
  return { browser, page };
}
export async function seed(page: Page, envelope: object = seededEnvelope()) {
  await page.evaluate(
    (envelope) => sessionStorage.setItem('scc:user', JSON.stringify(envelope)),
    envelope,
  );
}
export async function waitPath(page: Page, path: string, timeout = 15000) {
  await page.waitForFunction(
    (path) =>
      location.pathname === path &&
      !document.querySelector('form[aria-busy="true"]'),
    { timeout },
    path,
  );
}
export async function click(page: Page, selector: string) {
  const control = await page.waitForSelector(selector);
  if (!control) throw new Error(`Nothing to click at ${selector}`);
  await control.evaluate((node) => node.scrollIntoView({ block: 'nearest' }));
  await control.click();
}
export async function clickLabel(page: Page, label: string) {
  const control = await page.waitForFunction(
    (label) =>
      [
        ...document.querySelectorAll<HTMLButtonElement | HTMLAnchorElement>(
          'button, a',
        ),
      ].find(
        (node) =>
          node.textContent?.trim() === label &&
          !(node as HTMLButtonElement).disabled,
      ),
    {},
    label,
  );
  const element = control.asElement() as ElementHandle<Element>;
  await element.evaluate((node) => node.scrollIntoView({ block: 'nearest' }));
  await element.click();
}
export async function waitText(page: Page, text: string) {
  await page.waitForFunction(
    (text) => document.body.innerText.includes(text),
    {},
    text,
  );
}
export async function submit(
  page: Page,
  path: string,
  button = 'nav button[type="submit"]',
) {
  await click(page, button);
  await waitPath(page, path);
}
export async function previous(page: Page, path: string) {
  await click(page, 'form nav a');
  await waitPath(page, path);
}
export const levelButton = (level: string) =>
  `button[name="educationLevel"][value="${level}"]`;
export async function type(page: Page, name: string, value: string) {
  await page.waitForSelector(`[name="${name}"]`);
  await page.$eval(
    `[name="${name}"]`,
    (input, value) => {
      (input as HTMLInputElement).value = value;
      input.dispatchEvent(new Event('input', { bubbles: true }));
    },
    value,
  );
}
export async function stored(page: Page) {
  return page.evaluate(() => JSON.parse(sessionStorage.getItem('scc:user')!));
}
export async function waitStored(
  page: Page,
  predicate: (envelope: Awaited<ReturnType<typeof stored>>) => boolean,
) {
  const deadline = Date.now() + 15000;
  while (!predicate(await stored(page))) {
    if (Date.now() > deadline)
      throw new Error('Timed out waiting for the stored envelope');
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
}
export async function emailsTo(address: string, count: number) {
  const url = `${process.env.SCC_E2E_STUB}/emails?to=${encodeURIComponent(address)}`;
  const deadline = Date.now() + 60000;
  for (;;) {
    const emails = (await (await fetch(url)).json()) as CapturedEmail[];
    if (emails.length >= count) return emails;
    if (Date.now() > deadline)
      throw new Error(`Timed out waiting for email ${count}`);
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
}
export async function enterCode(page: Page, address: string, nth: number) {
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
export const saveStatus = (page: Page, status: string) =>
  page.waitForFunction(
    (status) =>
      document.querySelector('[data-save-status]')?.textContent === status,
    { timeout: 60_000 },
    status,
  );
/** Clicks an Export button and waits for its file. */
export async function exportResume(page: Page, format: 'PDF' | 'DOCX') {
  const downloads = await mkdtemp(
    join(process.env.SCC_E2E_DOWNLOADS!, 'export-'),
  );
  const session = await page.createCDPSession();
  await session.send('Browser.setDownloadBehavior', {
    behavior: 'allow',
    downloadPath: downloads,
  });
  await clickLabel(page, `Export ${format}`);
  const extension = `.${format.toLowerCase()}`;
  for (let attempt = 0; attempt < 150; attempt++) {
    const file = (await readdir(downloads)).find((name) =>
      name.endsWith(extension),
    );
    if (file && (await stat(join(downloads, file))).size > 0) return;
    await Bun.sleep(100);
  }
  throw new Error(`The ${format} Export was not downloaded`);
}
export async function sessionCookie(browser: Browser) {
  return (await browser.cookies()).find(
    (cookie) => cookie.name === '__Host-scc-session',
  );
}
