import { expect, test } from 'bun:test';
import { info } from '../test/builder-fixtures.ts';
import {
  exportResume,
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
    expect(
      await page.$eval(
        'article[aria-label="Resume Preview"]',
        (article) => article.textContent?.match(/Graduation: 2024/g)?.length,
      ),
    ).toBe(1);
    await exportResume(page, 'PDF');
    await exportResume(page, 'DOCX');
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
