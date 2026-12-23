import { afterEach, expect, test } from 'bun:test';
import {
  builderRequest,
  info,
  summary,
  summaryUser,
} from '../test/builder-fixtures.ts';
import { requestBodyText, requestUrl } from '../test/request-text.ts';
import { closePages, openPage } from '../test/routed-page.tsx';
import { createSessionStorageMock } from '../test/storage.ts';
import { flags } from './flags.ts';
import { EDUCATION_NONE_OPTION } from './pages/education.tsx';
import { createAppRouter } from './router.tsx';
import { createUserStorage, STORAGE_KEY } from './user.ts';

afterEach(closePages);

function setup() {
  const mock = createSessionStorageMock();
  const storage = createUserStorage(
    () => mock,
    () => {},
  );
  return { mock, storage, router: createAppRouter(storage) };
}
test('GET renders Info and stored Summary; missing prerequisites redirect to earliest incomplete Step', async () => {
  const { storage, router } = setup();
  expect((await router.fetch(builderRequest('/info'))).status).toBe(200);
  let result = await router.fetch(builderRequest('/summary'));
  expect(result.status).toBe(303);
  expect(result.headers.get('Location')).toBe('/info');
  storage.write('info', info);
  result = await router.fetch(builderRequest('/summary'));
  expect(result.headers.get('Location')).toBe('/experience');
  for (const section of ['experience', 'education', 'skills'] as const)
    storage.write(section, summaryUser[section]!);
  storage.write('summary', { summary });
  expect((await router.fetch(builderRequest('/summary'))).status).toBe(200);
  expect(storage.read()).toMatchObject({
    ok: true,
    value: { user: { summary: { summary } } },
  });
});
test('invalid POST returns 400 without creating or modifying the envelope; valid Info redirects and persists', async () => {
  const { mock, router } = setup();
  expect(
    (await router.fetch(builderRequest('/info', { firstName: 'typed' })))
      .status,
  ).toBe(400);
  expect(mock.getItem(STORAGE_KEY)).toBeNull();
  const result = await router.fetch(builderRequest('/info', info));
  expect(result.status).toBe(303);
  expect(result.headers.get('Location')).toBe('/experience');
  expect(JSON.parse(mock.getItem(STORAGE_KEY)!).user.info).toEqual(info);
});
test('Summary validates, saves, and continues through the shared controller', async () => {
  const { storage, mock, router } = setup();
  for (const section of ['info', 'experience', 'education', 'skills'] as const)
    storage.write(section, summaryUser[section]!);
  const before = mock.getItem(STORAGE_KEY);
  expect(
    (await router.fetch(builderRequest('/summary', { summary: 'too short' })))
      .status,
  ).toBe(400);
  expect(mock.getItem(STORAGE_KEY)).toBe(before);
  const result = await router.fetch(builderRequest('/summary', { summary }));
  expect(result.status).toBe(303);
  expect(result.headers.get('Location')).toBe('/finish-up');
  expect(storage.read()).toMatchObject({
    value: { user: { summary: { summary } } },
  });
});
test('Info continues to the Experience Hub page once the User has Experience entries', async () => {
  const { storage, router } = setup();
  storage.write('info', info);
  storage.write('experience', []);
  let result = await router.fetch(builderRequest('/info', info));
  expect(result.headers.get('Location')).toBe('/experience');
  storage.write('experience', summaryUser.experience!);
  result = await router.fetch(builderRequest('/info', info));
  expect(result.status).toBe(303);
  expect(result.headers.get('Location')).toBe('/experience-summary');
  result = await router.fetch(
    builderRequest('/info?returnUrl=%2Fresume', info),
  );
  expect(result.headers.get('Location')).toBe('/resume');
});
for (const [returnUrl, target] of [
  ['/finish-up?edit=1', '/finish-up?edit=1'],
  ['//evil.example', '/experience'],
  ['https://scc.example/resume', '/experience'],
  ['/\\evil.example', '/experience'],
]) {
  test(`POST validates Revisit destination ${returnUrl}`, async () => {
    const { router } = setup();
    const response = await router.fetch(
      builderRequest(`/info?returnUrl=${encodeURIComponent(returnUrl)}`, info),
    );
    expect(response.status).toBe(303);
    expect(response.headers.get('Location')).toBe(target);
  });
}
test('quota failure returns 500 and preserves stored User', async () => {
  const { mock, storage, router } = setup();
  storage.write('info', info);
  const before = mock.getItem(STORAGE_KEY);
  mock.setItem = () => {
    throw new Error('quota');
  };
  const response = await router.fetch(
    builderRequest('/info', { ...info, firstName: 'Changed' }),
  );
  expect(response.status).toBe(500);
  expect(mock.getItem(STORAGE_KEY)).toBe(before);
});

test('invalid Info POST keeps Drafts; landing on Info clears them', async () => {
  const { mock, storage, router } = setup();
  storage.writeDraft('experience', { jobTitle: 'Typed job' });
  storage.writeDraft('education', { schoolName: 'Typed school' });
  const before = mock.getItem(STORAGE_KEY);
  expect(
    (await router.fetch(builderRequest('/info', { firstName: 'Typed' })))
      .status,
  ).toBe(400);
  expect(mock.getItem(STORAGE_KEY)).toBe(before);
  expect((await router.fetch(builderRequest('/info'))).status).toBe(200);
  expect(storage.read()).toMatchObject({ value: { drafts: {} } });
});

test('unknown paths and thrown 404 Responses return 404 without reporting', async () => {
  const { router } = setup();
  router.get('/missing-response', () => {
    throw new Response(null, { status: 404 });
  });
  const original = globalThis.fetch;
  let reports = 0;
  globalThis.fetch = (async () => {
    reports++;
    return Response.json({ ok: true });
  }) as unknown as typeof fetch;
  try {
    expect((await router.fetch(builderRequest('/unknown'))).status).toBe(404);
    expect(
      (await router.fetch(builderRequest('/missing-response'))).status,
    ).toBe(404);
    expect(reports).toBe(0);
  } finally {
    globalThis.fetch = original;
  }
});

test('router errors return 500 and auto-report once without waiting for reporting', async () => {
  const { router } = setup();
  const error = Object.assign(new Error('Controller failed'), { user: info });
  router.get('/throw', () => {
    throw error;
  });
  const original = globalThis.fetch;
  const reports: unknown[] = [];
  globalThis.fetch = (async (_path: RequestInfo | URL, init?: RequestInit) => {
    reports.push(JSON.parse(requestBodyText(init?.body)));
    return new Promise<Response>(() => {});
  }) as unknown as typeof fetch;
  try {
    expect((await router.fetch(builderRequest('/throw'))).status).toBe(500);
    expect((await router.fetch(builderRequest('/throw'))).status).toBe(500);
    expect(reports).toEqual([
      {
        url: 'https://app.invalid/[unknown-route]',
        message: `[message omitted: ${error.message.length} characters]`,
        timestamp: expect.any(String),
        stackTrace: expect.stringMatching(
          /^Error\n    at <anonymous> \(https:\/\/app\.invalid\/\[redacted\]:\d+:\d+\)/,
        ),
      },
    ]);
  } finally {
    globalThis.fetch = original;
  }
});
const sevenSkills = new URLSearchParams(
  ['1', '2', '3', '4', '5', '6', '7'].map((skill) => ['other', skill]),
);
for (const { section, invalid, valid, saved } of [
  {
    section: 'Info',
    invalid: { ...info, firstName: 'Grace', email: 'nope' },
    valid: { ...info, firstName: 'Grace' },
    saved: { info: { ...info, firstName: 'Grace' } },
  },
  {
    section: 'Summary',
    invalid: { summary: 'too short' },
    valid: { summary: `${summary} Revisited.` },
    saved: { summary: { summary: `${summary} Revisited.` } },
  },
  {
    section: 'Skills',
    invalid: sevenSkills,
    valid: { other: 'Communication' },
    saved: { skills: { expertRecommended: [], other: ['Communication'] } },
  },
]) {
  test(`${section} Revisit from the Preview rejects an invalid submit without saving, then saves and returns to the Preview`, async () => {
    const { mock, storage, router } = setup();
    for (const key of ['info', 'experience', 'education', 'skills'] as const)
      storage.write(key, summaryUser[key]!);
    storage.write('summary', { summary });
    const revisit = `/${section.toLowerCase()}?returnUrl=%2Fresume`;
    const post = (values: Record<string, string> | URLSearchParams) =>
      router.fetch(
        new Request(`https://scc.example${revisit}`, {
          method: 'POST',
          body: new URLSearchParams(values),
        }),
      );
    expect((await router.fetch(builderRequest(revisit))).status).toBe(200);
    const before = mock.getItem(STORAGE_KEY);
    const rejected = await post(invalid);
    expect(rejected.status).toBe(400);
    expect(mock.getItem(STORAGE_KEY)).toBe(before);
    const accepted = await post(valid);
    expect(accepted.status).toBe(303);
    expect(accepted.headers.get('Location')).toBe('/resume');
    const stored = storage.read();
    expect(stored.ok && stored.value.user).toEqual({
      ...summaryUser,
      summary: { summary },
      ...saved,
    });
  });
}
test('the Resume timeline page renders for any tab and never redirects on local state', async () => {
  const { mock, router } = setup();
  const result = await router.fetch(builderRequest('/timeline'));
  expect(result.status).toBe(200);
  expect(mock.getItem(STORAGE_KEY)).toBeNull();
});

async function withRollout(
  rollout: Record<string, boolean>,
  run: () => Promise<void>,
) {
  const original = globalThis.fetch;
  const serve = async (served: Record<string, boolean>) => {
    globalThis.fetch = (async (input: RequestInfo | URL) =>
      requestUrl(input) === '/api/flags'
        ? Response.json({ flags: served })
        : new Response(null, { status: 404 })) as unknown as typeof fetch;
    await flags.load();
  };
  try {
    await serve(rollout);
    await run();
  } finally {
    await serve({});
    globalThis.fetch = original;
  }
}
const linksTo = (page: Element, href: string) =>
  [...page.querySelectorAll('a')]
    .filter((link) => link.getAttribute('href') === href)
    .map((link) => link.textContent);

test('while job search is off, the Split Workbench is not found and the Preview does not offer it', async () => {
  const { storage, router } = setup();
  storage.replace(summaryUser);
  await withRollout({ jobSearchDemo: false }, async () => {
    const jobs = await openPage(router, builderRequest('/jobs'));
    expect(jobs.status).toBe(404);
    expect(jobs.container.textContent).not.toContain('Ada Lovelace');
    const preview = await openPage(router, builderRequest('/resume'));
    expect(preview.status).toBe(200);
    expect(linksTo(preview.container, '/jobs')).toEqual([]);
  });
});

test('while job search is on, the Preview alone leads to the Split Workbench', async () => {
  const { mock, storage, router } = setup();
  storage.replace(summaryUser);
  const before = mock.getItem(STORAGE_KEY);
  await withRollout({ jobSearchDemo: true }, async () => {
    const preview = await openPage(router, builderRequest('/resume'));
    expect(linksTo(preview.container, '/jobs')).toEqual(['Find matching jobs']);
    const home = await openPage(router, builderRequest('/'));
    expect(linksTo(home.container, '/jobs')).toEqual([]);

    const jobs = await openPage(router, builderRequest('/jobs'));
    expect(jobs.status).toBe(200);
    expect(
      jobs.container.querySelector('[aria-label="Resume Preview"]')
        ?.textContent,
    ).toContain('Ada Lovelace');
    expect(linksTo(jobs.container, '/resume')).toEqual(['← Preview']);
    const buttons = [...jobs.container.querySelectorAll('button')].map(
      (button) => button.textContent,
    );
    expect(buttons).toEqual(
      expect.arrayContaining(['Export PDF', 'Export DOCX']),
    );
    expect(mock.getItem(STORAGE_KEY)).toBe(before);
  });
});

for (const [name, user, next] of [
  ['an empty User', {}, '/info'],
  ['a User with only Info', { info }, '/experience'],
] as const) {
  test(`the Split Workbench guides ${name} back to the builder`, async () => {
    const { storage, router } = setup();
    storage.replace(user);
    await withRollout({ jobSearchDemo: true }, async () => {
      const jobs = await openPage(router, builderRequest('/jobs'));
      expect(jobs.status).toBe(200);
      expect(linksTo(jobs.container, next)).toHaveLength(1);
      expect(jobs.container.querySelector('select')).toBeNull();
      expect(
        jobs.container.querySelector('[aria-label="Resume Preview"]'),
      ).toBeNull();
    });
  });
}

test('each Section a thin Resume adds from the Split Workbench returns there', async () => {
  const { storage, router } = setup();
  storage.replace({ info, experience: summaryUser.experience });
  await withRollout({ jobSearchDemo: true }, async () => {
    for (const [label, answers] of [
      ['Add Education, then Skills', { educationLevel: EDUCATION_NONE_OPTION }],
      ['Add Skills', { other: 'TypeScript' }],
    ] as const) {
      const jobs = await openPage(router, builderRequest('/jobs'));
      const href = [...jobs.container.querySelectorAll('a')]
        .find((link) => link.textContent === label)
        ?.getAttribute('href');
      const submitted = await router.fetch(builderRequest(href!, answers));
      expect(submitted.headers.get('Location')).toBe('/jobs');
    }
    const jobs = await openPage(router, builderRequest('/jobs'));
    expect(jobs.container.textContent).not.toContain('Add Skills');
  });
});

test('the admin sign-in page is available without a rollout check', async () => {
  const { router } = setup();
  expect((await router.fetch(builderRequest('/admin'))).status).toBe(200);
});
