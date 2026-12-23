import { expect, test } from 'bun:test';
import { readdir, stat } from 'node:fs/promises';
import { join } from 'node:path';
import { info } from '../test/builder-fixtures.ts';
import {
  click,
  levelButton,
  openBrowser,
  previous,
  stored,
  submit,
  type,
  waitPath,
  waitStored,
} from './support.ts';

test('User walks every Step, persists answers and creates both Exports', async () => {
  const { browser, page } = await openBrowser();
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(String(error)));
  try {
    await page.click('a[href="/info"]');
    await waitPath(page, '/info');
    for (const [name, value] of Object.entries(info))
      await type(page, name, value);
    await submit(page, '/experience');
    expect((await stored(page)).user.info).toEqual(info);
    for (const [name, value] of Object.entries({
      jobTitle: 'Developer',
      employer: 'Company',
      city: 'Boston',
      state: 'MA',
      startDate: '2020-01',
    }))
      await type(page, name, value);
    await page.click('[name="currentlyEmployed"]');
    await submit(page, '/experience-entry');
    expect((await stored(page)).drafts.experience.employer).toBe('Company');
    await type(page, 'details', 'Built reliable software');
    await submit(page, '/experience-summary');
    expect((await stored(page)).user.experience[0].details).toEqual([
      'Built reliable software',
    ]);
    await submit(page, '/education-level');
    await submit(page, '/education', levelButton('Certificate'));
    expect((await stored(page)).drafts.education.educationLevel).toBe(
      'Certificate',
    );
    await type(page, 'schoolName', 'College');
    await waitStored(
      page,
      (envelope) => envelope.drafts.education?.schoolName === 'College',
    );
    const firstEducationId = new URL(page.url()).searchParams.get(
      'educationId',
    );
    await page.reload();
    await waitPath(page, '/education');
    await page.waitForSelector('[name="schoolName"]');
    expect(new URL(page.url()).searchParams.get('educationId')).toBe(
      firstEducationId,
    );
    expect(
      await page.$eval(
        '[name="schoolName"]',
        (input) => (input as HTMLInputElement).value,
      ),
    ).toBe('College');
    expect((await stored(page)).drafts.education.schoolName).toBe('College');
    await submit(page, '/education-entry');
    expect((await stored(page)).drafts.education.schoolName).toBe('College');
    await type(page, 'graduationDate', '2024');
    await submit(page, '/education-summary');
    expect((await stored(page)).user.education[0].graduationDate).toBe('2024');
    await page.click('a[href="/education-level"]');
    await waitPath(page, '/education-level');
    await previous(page, '/education-summary');
    await previous(page, '/experience-summary');
    await previous(page, '/info');
    await submit(page, '/experience-summary');
    await page.click('a[href="/experience"]');
    await waitPath(page, '/experience');
    await type(page, 'jobTitle', 'Abandoned');
    await waitStored(
      page,
      (envelope) => envelope.drafts.experience?.jobTitle === 'Abandoned',
    );
    await previous(page, '/experience-summary');
    expect((await stored(page)).drafts).toEqual({});
    expect((await stored(page)).user.experience).toHaveLength(1);
    await page.click('a[href="/experience"]');
    await waitPath(page, '/experience');
    for (const [name, value] of Object.entries({
      jobTitle: 'Analyst',
      employer: 'Second Company',
      city: 'Boston',
      state: 'MA',
      startDate: '2018-01',
    }))
      await type(page, name, value);
    await page.click('[name="currentlyEmployed"]');
    await submit(page, '/experience-entry');
    await type(page, 'details', 'Analyzed data');
    await submit(page, '/experience-summary');
    expect((await stored(page)).user.experience).toHaveLength(2);
    await submit(page, '/education-summary');
    expect((await stored(page)).user.education).toEqual([
      expect.objectContaining({
        schoolName: 'College',
        educationLevel: 'Certificate',
        graduationDate: '2024',
      }),
    ]);
    await click(page, 'a[href="/education-level"]');
    await waitPath(page, '/education-level');
    await submit(page, '/education', levelButton('Certificate'));
    await type(page, 'schoolName', 'Earlier School');
    await submit(page, '/education-entry');
    await type(page, 'graduationDate', '2020');
    await submit(page, '/education-summary');
    await click(page, 'a[href="/education-level"]');
    await waitPath(page, '/education-level');
    await submit(page, '/education', levelButton('Bachelors'));
    await type(page, 'schoolName', 'Current Institute');
    await submit(page, '/education-entry');
    await type(page, 'degree', 'Biology');
    await type(page, 'location', 'Boston');
    await click(page, '[name="currentlyEnrolled"]');
    await submit(page, '/education-summary');
    expect(
      await page.$$eval('article h2', (nodes) =>
        nodes.map((node) => node.textContent?.trim()),
      ),
    ).toEqual(['Current Institute', 'College', 'Earlier School']);
    expect((await stored(page)).user.education).toHaveLength(3);
    await click(page, 'a[href="/education-level"]');
    await waitPath(page, '/education-level');
    await submit(page, '/education', levelButton('Certificate'));
    await type(page, 'schoolName', 'Fourth School');
    await waitStored(
      page,
      (envelope) => envelope.drafts.education?.schoolName === 'Fourth School',
    );
    await click(page, 'nav button[type="submit"]');
    await page.waitForFunction(
      () =>
        !document.querySelector('form[aria-busy="true"]') &&
        document.querySelector('form > [role="alert"]')?.textContent?.trim() ===
          'You can add up to three schools.',
    );
    expect(new URL(page.url()).pathname).toBe('/education');
    expect(
      await page.$eval('[name="schoolName"]', (input) => ({
        value: (input as HTMLInputElement).value,
        invalid: input.getAttribute('aria-invalid'),
      })),
    ).toEqual({ value: 'Fourth School', invalid: null });
    expect(
      (await stored(page)).user.education.map(
        (entry: { schoolName: string }) => entry.schoolName,
      ),
    ).toEqual(['College', 'Earlier School', 'Current Institute']);
    await previous(page, '/education-level');
    await previous(page, '/education-summary');
    expect((await stored(page)).drafts).toEqual({});
    await click(page, 'a[aria-label="Edit Earlier School"]');
    await waitPath(page, '/education-level');
    expect(
      await page.$eval(levelButton('Certificate'), (button) =>
        button.getAttribute('aria-current'),
      ),
    ).toBe('true');
    await submit(page, '/education', levelButton('Certificate'));
    await page.waitForFunction(
      () =>
        (
          document.querySelector(
            '[name="schoolName"]',
          ) as HTMLInputElement | null
        )?.value === 'Earlier School',
    );
    await submit(page, '/education-entry');
    await type(page, 'graduationDate', '98');
    await click(page, 'nav button[type="submit"]');
    await page.waitForFunction(
      () =>
        !document.querySelector('form[aria-busy="true"]') &&
        document
          .querySelector('#graduationDate-error')
          ?.textContent?.includes('Graduation Year must be a four-digit year.'),
    );
    expect(new URL(page.url()).pathname).toBe('/education-entry');
    expect(
      await page.$eval('[name="graduationDate"]', (input) => ({
        value: (input as HTMLInputElement).value,
        invalid: input.getAttribute('aria-invalid'),
      })),
    ).toEqual({ value: '98', invalid: 'true' });
    expect(
      (await stored(page)).user.education.find(
        (entry: { schoolName: string }) =>
          entry.schoolName === 'Earlier School',
      )?.graduationDate,
    ).toBe('2020');
    await type(page, 'graduationDate', '2025');
    await submit(page, '/education-summary');
    expect(
      await page.$$eval('article h2', (nodes) =>
        nodes.map((node) => node.textContent?.trim()),
      ),
    ).toEqual(['Current Institute', 'Earlier School', 'College']);
    expect((await stored(page)).drafts).toEqual({});
    expect(
      (await stored(page)).user.education.find(
        (entry: { schoolName: string }) =>
          entry.schoolName === 'Earlier School',
      )?.graduationDate,
    ).toBe('2025');
    await click(page, 'button[aria-label="Delete Earlier School"]');
    await page.waitForFunction(
      () =>
        ![...document.querySelectorAll('article h2')].some(
          (node) => node.textContent?.trim() === 'Earlier School',
        ),
    );
    expect(
      await page.$$eval('article h2', (nodes) =>
        nodes.map((node) => node.textContent?.trim()),
      ),
    ).toEqual(['Current Institute', 'College']);
    expect(
      (await stored(page)).user.education.map(
        (entry: { schoolName: string }) => entry.schoolName,
      ),
    ).toEqual(['College', 'Current Institute']);
    await submit(page, '/skills');
    await page.waitForSelector('aside button');
    await page.click('aside button');
    await submit(page, '/summary');
    expect((await stored(page)).user.skills.expertRecommended).toEqual([
      'Teamwork',
    ]);
    await page.waitForSelector('aside button:has(h3)');
    await page.click('aside button:has(h3)');
    const picked = await page.$eval(
      '[name="summary"]',
      (input) => (input as HTMLTextAreaElement).value,
    );
    await submit(page, '/finish-up');
    expect((await stored(page)).user.summary.summary).toBe(picked);
    expect((await stored(page)).drafts).toEqual({});
    await submit(page, '/resume');
    await page.waitForFunction(() =>
      document.body.textContent?.includes('Preview'),
    );
    const previewText = await page.$eval(
      'article[aria-label="Resume Preview"]',
      (article) => article.textContent ?? '',
    );
    expect(previewText.match(/Graduation: 2024/g)?.length).toBe(1);
    expect(previewText.match(/Graduation: Currently Enrolled/g)?.length).toBe(
      1,
    );
    expect(previewText).toContain(
      'Biology | Bachelors | Current Institute | Boston',
    );
    expect(previewText.indexOf('Current Institute')).toBeLessThan(
      previewText.indexOf('Graduation: 2024'),
    );
    expect(previewText).not.toContain('Earlier School');
    expect(previewText).not.toContain('Graduation: 2025');
    expect(previewText).not.toContain('Graduation: 2020');
    const session = await page.createCDPSession();
    await session.send('Browser.setDownloadBehavior', {
      behavior: 'allow',
      downloadPath: process.env.SCC_E2E_DOWNLOADS!,
    });
    for (const format of ['PDF', 'DOCX']) {
      await page.waitForFunction(
        (format) =>
          [...document.querySelectorAll('button')].some(
            (b) => b.textContent === `Export ${format}` && !b.disabled,
          ),
        {},
        format,
      );
      await page.evaluate(
        (format) =>
          [...document.querySelectorAll('button')]
            .find((b) => b.textContent === `Export ${format}`)!
            .click(),
        format,
      );
      const extension = `.${format.toLowerCase()}`;
      let found = false;
      for (let attempt = 0; attempt < 150; attempt++) {
        const files = await readdir(process.env.SCC_E2E_DOWNLOADS!);
        const file = files.find((file) => file.endsWith(extension));
        if (
          file &&
          (await stat(join(process.env.SCC_E2E_DOWNLOADS!, file))).size > 0
        ) {
          found = true;
          break;
        }
        await Bun.sleep(100);
      }
      expect(found).toBe(true);
    }
    expect(errors).toEqual([]);
  } finally {
    await browser.close();
  }
}, 90000);

test('the shell blocks and reports inline scripts on direct navigation', async () => {
  const { browser, page } = await openBrowser();
  try {
    const response = await page.goto(new URL('/summary', page.url()).href);
    const headers = response?.headers() ?? {};
    expect(headers['content-security-policy-report-only']).toBeUndefined();
    const policy = headers['content-security-policy'];
    expect(policy).toContain("connect-src 'self';");
    expect(policy).toContain(
      "script-src 'self' https://challenges.cloudflare.com;",
    );
    expect(await page.content()).not.toContain('cloudflareinsights.com');
    const report = page.waitForResponse(
      (res) => new URL(res.url()).pathname === '/api/csp-report',
      { timeout: 5000 },
    );
    const ran = await page.evaluate(() => {
      const probe = document.createElement('script');
      probe.text = "document.documentElement.dataset.probe = 'ran'";
      document.head.append(probe);
      return document.documentElement.dataset.probe;
    });
    expect((await report).status()).toBe(204);
    expect(ran).toBeUndefined();
  } finally {
    await browser.close();
  }
});
