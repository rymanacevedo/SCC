import { afterEach, expect, test } from 'bun:test';
import type { RemixNode } from 'remix/component/jsx-runtime';
import { renderToString } from 'remix/component/server';
import { render } from 'remix/component/test';
import { builderRequest, experience, info } from '../test/builder-fixtures.ts';
import { requestBodyText } from '../test/request-text.ts';
import { createSessionStorageMock } from '../test/storage.ts';
import {
  EXPERIENCE_CAP_ERROR,
  experienceControllers,
} from './builder/experience.tsx';
import { ExperienceEntryPage } from './pages/experience-entry.tsx';
import { ExperienceSummaryPage } from './pages/experience-summary.tsx';
import { ExperiencePage } from './pages/experience.tsx';
import { createAppRouter } from './router.tsx';
import { createUserStorage, STORAGE_KEY } from './user.ts';

function setup() {
  const mock = createSessionStorageMock();
  const storage = createUserStorage(
    () => mock,
    () => {},
  );
  storage.write('info', info);
  return { mock, storage, router: createAppRouter(storage) };
}
const job = { ...experience[0], currentlyEmployed: 'on' };
const jobForm = Object.fromEntries(
  Object.entries(job)
    .filter(([key]) => key !== 'details')
    .map(([key, value]) => [key, String(value)]),
);
test('Experience journey adds two jobs, edits first by id, deletes second, reloads Draft, and continues', async () => {
  const { mock, storage, router } = setup();
  for (const [id, checked] of [
    ['job-1', true],
    ['job-2', false],
  ] as const) {
    const submitted = checked
      ? { ...jobForm, jobId: id }
      : Object.fromEntries(
          Object.entries({ ...jobForm, jobId: id }).filter(
            ([key]) => key !== 'currentlyEmployed',
          ),
        );
    const response = await router.fetch(
      builderRequest('/experience', submitted),
    );
    expect(response.status).toBe(303);
    expect(response.headers.get('Location')).toBe(
      `/experience-entry?jobId=${id}`,
    );
    const reloaded = createUserStorage(
      () => mock,
      () => {},
    );
    expect(reloaded.read()).toMatchObject({
      value: { drafts: { experience: { jobId: id } } },
    });
    expect(
      (
        await createAppRouter(reloaded).fetch(
          builderRequest(`/experience-entry?jobId=${id}`),
        )
      ).status,
    ).toBe(200);
    const committed = await router.fetch(
      builderRequest(`/experience-entry?jobId=${id}`, {
        jobId: id,
        details: 'Built software',
      }),
    );
    expect(committed.headers.get('Location')).toBe('/experience-summary');
    expect(storage.read()).toMatchObject({ value: { drafts: {} } });
  }
  const edit = '/experience?jobId=job-1&returnUrl=%2Fexperience-summary';
  expect((await router.fetch(builderRequest(edit))).status).toBe(200);
  const changed = await router.fetch(
    builderRequest(edit, { ...jobForm, employer: 'Changed' }),
  );
  expect(changed.headers.get('Location')).toBe(
    '/experience-entry?jobId=job-1&returnUrl=%2Fexperience-summary',
  );
  expect(
    (
      await router.fetch(
        builderRequest(changed.headers.get('Location')!, {
          jobId: 'job-1',
          details: 'Updated',
        }),
      )
    ).headers.get('Location'),
  ).toBe('/experience-summary');
  expect(storage.read()).toMatchObject({
    value: {
      user: {
        experience: [
          {
            jobId: 'job-1',
            employer: 'Changed',
            currentlyEmployed: true,
            details: ['Updated'],
          },
          { jobId: 'job-2', currentlyEmployed: false },
        ],
      },
    },
  });
  expect(
    (
      await router.fetch(
        builderRequest('/experience-summary', {
          intent: 'delete',
          jobId: 'job-2',
        }),
      )
    ).headers.get('Location'),
  ).toBe('/experience-summary');
  expect(storage.read()).toMatchObject({
    value: { user: { experience: [{ jobId: 'job-1' }] } },
  });
  expect(
    (await router.fetch(builderRequest('/experience-summary', {}))).headers.get(
      'Location',
    ),
  ).toBe('/education-level');
  expect(
    (
      await router.fetch(
        builderRequest('/experience-summary?returnUrl=%2Ffinish-up', {}),
      )
    ).headers.get('Location'),
  ).toBe('/finish-up');
});
test('continuing from the Experience Hub page with saved education opens the Education Hub page, keeping one entry', async () => {
  const { storage, router } = setup();
  storage.writeEntry('experience', experience[0]);
  const school = {
    educationId: 'school-1',
    schoolName: 'Lakeside High School',
  };
  storage.writeEntry('education', school);
  const continued = await router.fetch(
    builderRequest('/experience-summary', {}),
  );
  expect(continued.headers.get('Location')).toBe('/education-summary');
  expect(
    (await router.fetch(builderRequest('/education-summary'))).status,
  ).toBe(200);
  expect(storage.read()).toMatchObject({
    value: { user: { education: [school] } },
  });
  expect(
    (
      await router.fetch(
        builderRequest('/experience-summary?returnUrl=%2Fresume', {}),
      )
    ).headers.get('Location'),
  ).toBe('/resume');
});
test('Previous from a new job goes to the Experience Hub page once the User has entries', async () => {
  const html = await renderToString(
    <ExperiencePage
      url={new URL('https://scc.example/experience')}
      values={{}}
      user={{ info, experience }}
    />,
  );
  expect(
    new DOMParser()
      .parseFromString(html, 'text/html')
      .querySelector('form nav a')
      ?.getAttribute('href'),
  ).toBe('/experience-summary');
});
test('unknown ids redirect to Hub; landing on Hub clears Draft; invalid and failed writes preserve User', async () => {
  const { mock, storage, router } = setup();
  storage.writeEntry('experience', experience[0]);
  expect(
    (await router.fetch(builderRequest('/experience-entry?jobId=job-1')))
      .status,
  ).toBe(200);
  for (const path of ['/experience', '/experience-entry'])
    expect(
      (await router.fetch(builderRequest(`${path}?jobId=missing`))).headers.get(
        'Location',
      ),
    ).toBe('/experience-summary');
  storage.seedDraft('experience', 'job-1');
  expect(
    (await router.fetch(builderRequest('/experience', { jobId: 'job-1' })))
      .status,
  ).toBe(400);
  expect(storage.read()).toMatchObject({
    value: { drafts: { experience: { jobId: 'job-1' } } },
  });
  expect(
    (await router.fetch(builderRequest('/experience-summary'))).status,
  ).toBe(200);
  expect(storage.read()).toMatchObject({ value: { drafts: {} } });
  storage.seedDraft('experience', 'job-1');
  const before = mock.getItem(STORAGE_KEY);
  mock.setItem = () => {
    throw new Error('quota');
  };
  expect(
    (
      await router.fetch(
        builderRequest('/experience-entry?jobId=job-1', {
          jobId: 'job-1',
          details: 'Changed',
        }),
      )
    ).status,
  ).toBe(500);
  expect(mock.getItem(STORAGE_KEY)).toBe(before);
});
const originalFetch = globalThis.fetch;
const cleanups: (() => void)[] = [];
afterEach(() => {
  for (const cleanup of cleanups.splice(0)) cleanup();
  globalThis.fetch = originalFetch;
});
test('detail rows preserve identity, DOM nodes and focus while typing, adding and removing; Draft survives reload', async () => {
  const { mock, storage } = setup();
  storage.writeDraft('experience', experience[0]);
  let request: RequestInit | undefined;
  globalThis.fetch = (async (path: RequestInfo | URL, init?: RequestInit) => {
    expect(path).toBe('/api/experience');
    request = init;
    return Response.json({ expertRecommended: ['Suggested'], other: [] });
  }) as unknown as typeof fetch;
  const view = render(
    <ExperienceEntryPage
      user={{}}
      url={new URL('https://scc.example/experience-entry?jobId=job-1')}
      values={{ jobId: 'job-1', details: ['First', 'Second'], prompt: 'job' }}
      saveDraft={(values) => {
        const result = storage.writeDraft('experience', {
          ...experience[0],
          details: values.details as string[],
        });
        return result.ok ? undefined : 'Save failed';
      }}
    />,
  );
  cleanups.push(view.cleanup);
  await view.act(async () => {
    await new Promise((done) => setTimeout(done, 0));
  });
  const [first, second] = Array.from(
    view.$$('textarea'),
  ) as HTMLTextAreaElement[];
  const ids = [first!.id, second!.id];
  await view.act(() => {
    first!.focus();
    first!.value = 'Typed';
    first!.dispatchEvent(new Event('input', { bubbles: true }));
  });
  expect(view.$$('textarea')[0]).toBe(first);
  expect(document.activeElement).toBe(first);
  const manual = view.$('#manual-detail') as HTMLInputElement;
  manual.value = 'Third';
  await view.act(() => {
    manual.dispatchEvent(
      new KeyboardEvent('keydown', {
        key: 'Enter',
        bubbles: true,
        cancelable: true,
      }),
    );
  });
  expect(manual.value).toBe('');
  expect(
    Array.from(view.$$('textarea'))
      .slice(0, 2)
      .map((node) => node.id),
  ).toEqual(ids);
  await view.act(() => {
    (view.$('[aria-label="Remove detail 1"]') as HTMLButtonElement).click();
  });
  expect(view.$$('textarea')[0]).toBe(second);
  expect(second!.id).toBe(ids[1]!);
  const reloaded = createUserStorage(
    () => mock,
    () => {},
  );
  expect(reloaded.read()).toMatchObject({
    value: { drafts: { experience: { details: ['Second', 'Third'] } } },
  });
  expect(JSON.parse(requestBodyText(request?.body))).toEqual({
    prompt: 'job',
  });
});
test('Experience Suggestions fail with fixed copy and do not overwrite details; Previous and Revisit carry identity', async () => {
  globalThis.fetch = (async () =>
    Response.json(
      { error: 'private' },
      { status: 403 },
    )) as unknown as typeof fetch;
  const view = render(
    <ExperienceEntryPage
      user={{}}
      url={new URL('https://scc.example/experience-entry?jobId=job-1')}
      values={{ jobId: 'job-1', details: ['Typed'], prompt: 'job' }}
    />,
  );
  cleanups.push(view.cleanup);
  await view.act(async () => {
    await new Promise((done) => setTimeout(done, 0));
  });
  expect(view.container.textContent).toContain(
    "Suggestions aren't available in your region. You can still write your own answer.",
  );
  expect((view.$('textarea') as HTMLTextAreaElement).value).toBe('Typed');
  expect(view.$('nav a')?.getAttribute('href')).toBe('/experience?jobId=job-1');
  const html = await renderToString(
    <ExperienceSummaryPage
      user={{}}
      url={new URL('https://scc.example/experience-summary')}
      values={{}}
      entries={experience}
    />,
  );
  expect(html).toContain(
    '/experience?jobId=job-1&amp;returnUrl=%2Fexperience-summary',
  );
  const hub = new DOMParser().parseFromString(html, 'text/html');
  const card = hub.querySelector('article')!;
  expect(card.querySelector('span')!.textContent).toBe('1');
  expect(card.querySelector('h2')!.textContent).toBe('Developer');
  expect(card.textContent).toContain('Company • Boston, MA | 2020 - Present');
  expect(card.querySelector('li')!.textContent).toBe('Built reliable software');
  expect(card.querySelector('a')!.getAttribute('aria-label')).toBe(
    'Edit Developer',
  );
  expect(card.querySelector('input[name="jobId"]')!.getAttribute('value')).toBe(
    'job-1',
  );
  const add = Array.from(hub.querySelectorAll('a')).find(
    (link) => link.textContent === '+ Add another position',
  )!;
  expect(add.getAttribute('href')).toBe('/experience');
  expect(add.className).toContain('w-full');
  expect(
    hub.querySelector('nav button[type="submit"]')!.textContent?.trim(),
  ).toBe('Continue to Education');
});

test('partially answered Experience fields survive reload through the Draft envelope', async () => {
  const { mock, storage } = setup();
  const view = render(
    <ExperiencePage
      user={{}}
      url={new URL('https://scc.example/experience')}
      values={{ jobId: 'partial-job' }}
      saveDraft={(typed) => {
        return storage.writeDraft('experience', {
          jobId: String(typed.jobId),
          jobTitle: String(typed.jobTitle),
          currentlyEmployed: typed.currentlyEmployed === 'on',
        }).ok
          ? undefined
          : 'Save failed';
      }}
    />,
  );
  cleanups.push(view.cleanup);
  await view.act(() => {
    const title = view.$('#jobTitle') as HTMLInputElement;
    title.value = 'Half answered job';
    title.dispatchEvent(new Event('input', { bubbles: true }));
  });
  const reloaded = createUserStorage(
    () => mock,
    () => {},
  );
  expect(reloaded.read()).toMatchObject({
    value: {
      drafts: {
        experience: { jobId: 'partial-job', jobTitle: 'Half answered job' },
      },
    },
  });
});
test('Experience lays out month dates and a State select, with stored values preloaded', async () => {
  const html = await renderToString(
    <ExperiencePage
      user={{}}
      url={new URL('https://scc.example/experience?jobId=job-1')}
      values={{
        jobId: 'job-1',
        state: 'MA',
        startDate: '2020-01-01T00:00:00.000Z',
        endDate: '2024-06-30T00:00:00.000Z',
      }}
    />,
  );
  expect(html).toContain('Tell us about your most recent job');
  expect(html).toContain('start there and work backwards.');
  expect(html).toMatch(/id="startDate"[^>]*type="month"[^>]*value="2020-01"/);
  expect(html).toMatch(/id="endDate"[^>]*type="month"[^>]*value="2024-06"/);
  expect(html).not.toMatch(/id="endDate"[^>]*\sdisabled[\s=/>]/);
  expect(html).toContain('<option value="">Select a state</option>');
  expect(html).toMatch(
    /<option value="MA" selected[^>]*>Massachusetts<\/option>/,
  );
  expect(html.match(/<option value="[A-Z]{2}"/g)).toHaveLength(51);
});
test('"I currently work here" disables End date, and unticking enables it again', async () => {
  const stored = await renderToString(
    <ExperiencePage
      user={{}}
      url={new URL('https://scc.example/experience')}
      values={{ jobId: 'job-1', currentlyEmployed: 'on' }}
    />,
  );
  expect(stored).toMatch(/id="endDate"[^>]*\sdisabled[\s=/>]/);
  expect(stored).toMatch(/id="currentlyEmployed"[^>]*checked/);
  const view = render(
    <ExperiencePage
      user={{}}
      url={new URL('https://scc.example/experience')}
      values={{ jobId: 'job-1' }}
    />,
  );
  cleanups.push(view.cleanup);
  const endDate = () => view.$('#endDate') as HTMLInputElement;
  const box = view.$('#currentlyEmployed') as HTMLInputElement;
  expect(endDate().disabled).toBe(false);
  await view.act(() => box.click());
  expect(box.checked).toBe(true);
  expect(endDate().disabled).toBe(true);
  expect(new FormData(box.form!).has('endDate')).toBe(false);
  await view.act(() => box.click());
  expect(box.checked).toBe(false);
  expect(endDate().disabled).toBe(false);
});

test('"I currently work here" toggle persists for the same values and resets when new values render', async () => {
  const url = new URL('https://scc.example/experience');
  const firstValues = { jobId: 'job-1' };
  const view = render(
    <ExperiencePage user={{}} url={url} values={firstValues} />,
  );
  cleanups.push(view.cleanup);
  const endDate = () => view.$('#endDate') as HTMLInputElement;
  const box = view.$('#currentlyEmployed') as HTMLInputElement;
  const jobTitle = view.$('#jobTitle') as HTMLInputElement;

  await view.act(() => box.click());
  expect(endDate().disabled).toBe(true);

  await view.act(() => {
    jobTitle.value = 'Developer';
    jobTitle.dispatchEvent(new Event('input', { bubbles: true }));
  });
  expect(endDate().disabled).toBe(true);

  await view.act(() => {
    view.root.render(
      <ExperiencePage user={{}} url={url} values={firstValues} />,
    );
  });
  expect(endDate().disabled).toBe(true);

  await view.act(() => {
    view.root.render(
      <ExperiencePage user={{}} url={url} values={{ jobId: 'job-2' }} />,
    );
  });
  expect(endDate().disabled).toBe(false);

  await view.act(() => {
    view.root.render(
      <ExperiencePage user={{}} url={url} values={firstValues} />,
    );
  });
  expect(endDate().disabled).toBe(false);

  const currentView = render(
    <ExperiencePage
      user={{}}
      url={url}
      values={{ jobId: 'job-3', currentlyEmployed: 'on' }}
    />,
  );
  cleanups.push(currentView.cleanup);
  const currentEndDate = () => currentView.$('#endDate') as HTMLInputElement;
  const currentBox = currentView.$('#currentlyEmployed') as HTMLInputElement;
  expect(currentEndDate().disabled).toBe(true);
  await currentView.act(() => currentBox.click());
  expect(currentEndDate().disabled).toBe(false);
  await currentView.act(() => {
    currentView.root.render(
      <ExperiencePage
        user={{}}
        url={url}
        values={{ jobId: 'job-4', currentlyEmployed: 'on' }}
      />,
    );
  });
  expect(currentEndDate().disabled).toBe(true);
});

function suggestionButton(view: ReturnType<typeof render>, text: string) {
  return Array.from(view.$$('aside button')).find(
    (button) => button.textContent === `+ ${text}`,
  ) as HTMLButtonElement;
}

test('a picked Suggestion becomes a detail row; six details show the cap notice, never an alert, until one is removed', async () => {
  globalThis.fetch = (async () =>
    Response.json({
      expertRecommended: ['Suggested'],
      other: ['Other example'],
    })) as unknown as typeof fetch;
  const alerts: unknown[] = [];
  const originalAlert = globalThis.alert;
  globalThis.alert = (message) => alerts.push(message);
  cleanups.push(() => {
    globalThis.alert = originalAlert;
  });
  const view = render(
    <ExperienceEntryPage
      user={{}}
      url={new URL('https://scc.example/experience-entry?jobId=job-1')}
      values={{
        jobId: 'job-1',
        jobTitle: 'Developer',
        details: ['One', 'Two', 'Three', 'Four', 'Five'],
        prompt: 'job',
      }}
    />,
  );
  cleanups.push(view.cleanup);
  await view.act(async () => {
    await new Promise((done) => setTimeout(done, 0));
  });
  expect(view.$('h1')?.textContent).toBe('What did you do as a Developer?');
  expect(view.container.textContent).toContain('Writing Tips');
  expect(view.container.textContent).toContain('Recommended Experience');
  expect(view.container.textContent).toContain('Other Examples');
  expect(view.$('[role="status"]')).toBeNull();
  await view.act(() => suggestionButton(view, 'Suggested').click());
  const details = () =>
    Array.from(view.$$('textarea')).map(
      (node) => (node as HTMLTextAreaElement).value,
    );
  expect(details()).toEqual([
    'One',
    'Two',
    'Three',
    'Four',
    'Five',
    'Suggested',
  ]);
  expect(view.$('[role="status"]')?.textContent).toContain(
    'maximum of 6 details',
  );
  expect(view.$('#manual-detail')).toBeNull();
  expect(suggestionButton(view, 'Other example').disabled).toBe(true);
  await view.act(() => suggestionButton(view, 'Other example').click());
  expect(details()).toHaveLength(6);
  await view.act(() =>
    (view.$('[aria-label="Remove detail 1"]') as HTMLButtonElement).click(),
  );
  expect(details()).toEqual(['Two', 'Three', 'Four', 'Five', 'Suggested']);
  expect(view.$('[role="status"]')).toBeNull();
  expect(view.$('#manual-detail')).not.toBeNull();
  expect(suggestionButton(view, 'Other example').disabled).toBe(false);
  expect(suggestionButton(view, 'Suggested').disabled).toBe(true);
  expect(alerts).toEqual([]);
});

test('an Experience entry without details shows the empty state and asks with the right article', async () => {
  const html = await renderToString(
    <ExperienceEntryPage
      user={{}}
      url={new URL('https://scc.example/experience-entry?jobId=job-1')}
      values={{ jobId: 'job-1', jobTitle: 'Engineer' }}
      errors={{ details: ['You can add up to six details.'] }}
    />,
  );
  expect(html).toContain('You can add up to six details.');
  expect(html).toContain('aria-describedby="details-error"');
  expect(html).toContain('What did you do as an Engineer?');
  expect(html).toContain(
    'Click on suggested experiences or write your own to get started.',
  );
  expect(html).not.toContain('<textarea');
  expect(html).toContain('name="details"');
});

test('submitted details drop blanks and duplicates and refuse more than six', async () => {
  const { storage, router } = setup();
  storage.writeEntry('experience', experience[0]);
  const post = (details: string[]) => {
    const body = new URLSearchParams({ jobId: 'job-1' });
    for (const detail of details) body.append('details', detail);
    return router.fetch(
      new Request('https://scc.example/experience-entry?jobId=job-1', {
        method: 'POST',
        body,
      }),
    );
  };
  const tooMany = await post(['1', '2', '3', '4', '5', '6', '7']);
  expect(tooMany.status).toBe(400);
  const saved = await post(['Kept', '', '  ', 'Kept', 'Typed']);
  expect(saved.headers.get('Location')).toBe('/experience-summary');
  expect(storage.read()).toMatchObject({
    value: { user: { experience: [{ details: ['Kept', 'Typed'] }] } },
  });
});

test('Experience Hub Revisited from the Preview keeps the Preview as the target of card Edit, Delete and Add', async () => {
  const html = await renderToString(
    <ExperienceSummaryPage
      user={{}}
      url={
        new URL('https://scc.example/experience-summary?returnUrl=%2Fresume')
      }
      values={{}}
      entries={experience}
    />,
  );
  const hub = new DOMParser().parseFromString(html, 'text/html');
  const card = hub.querySelector('article')!;
  expect(card.querySelector('a')!.getAttribute('href')).toBe(
    '/experience?jobId=job-1&returnUrl=%2Fexperience-summary%3FreturnUrl%3D%252Fresume',
  );
  expect(card.querySelector('form')!.getAttribute('action')).toBe(
    '/experience-summary?returnUrl=%2Fresume',
  );
  const add = Array.from(hub.querySelectorAll('a')).find(
    (link) => link.textContent === '+ Add another position',
  )!;
  expect(add.getAttribute('href')).toBe(
    '/experience?returnUrl=%2Fexperience-summary%3FreturnUrl%3D%252Fresume',
  );
  expect(
    hub.querySelector('nav button[type="submit"]')!.textContent?.trim(),
  ).toBe('Resubmit');
  const offOrigin = new DOMParser().parseFromString(
    await renderToString(
      <ExperienceSummaryPage
        user={{}}
        url={
          new URL(
            'https://scc.example/experience-summary?returnUrl=%2F%2Fevil.example',
          )
        }
        values={{}}
        entries={experience}
      />,
    ),
    'text/html',
  );
  expect(
    Array.from(offOrigin.querySelectorAll('article a, a.w-full')).map((link) =>
      link.getAttribute('href'),
    ),
  ).toEqual([
    '/experience?jobId=job-1&returnUrl=%2Fexperience-summary',
    '/experience',
  ]);
  expect(offOrigin.querySelector('article form')!.getAttribute('action')).toBe(
    '/experience-summary',
  );
});

test('Experience Hub Delete posts back to the same Hub URL, keeping other query params and dropping an off-origin returnUrl', async () => {
  const action = async (search: string) =>
    new DOMParser()
      .parseFromString(
        await renderToString(
          <ExperienceSummaryPage
            user={{}}
            url={new URL(`https://scc.example/experience-summary${search}`)}
            values={{}}
            entries={experience}
          />,
        ),
        'text/html',
      )
      .querySelector('article form')!
      .getAttribute('action');
  expect(await action('?step=2&returnUrl=%2Fresume')).toBe(
    '/experience-summary?step=2&returnUrl=%2Fresume',
  );
  expect(await action('?step=2&returnUrl=%2F%2Fevil.example')).toBe(
    '/experience-summary?step=2',
  );
});
test('Experience Hub outside a Revisit sends Add into the ordinary Builder flow but returns card Edit to the Hub', async () => {
  const hub = new DOMParser().parseFromString(
    await renderToString(
      <ExperienceSummaryPage
        user={{}}
        url={new URL('https://scc.example/experience-summary')}
        values={{}}
        entries={experience}
      />,
    ),
    'text/html',
  );
  expect(hub.querySelector('article a')!.getAttribute('href')).toBe(
    '/experience?jobId=job-1&returnUrl=%2Fexperience-summary',
  );
  expect(hub.querySelector('a.w-full')!.getAttribute('href')).toBe(
    '/experience',
  );
});
for (const [origin, destination] of [
  ['the Preview', '/resume'],
  ['finish up', '/finish-up'],
]) {
  test(`Experience Revisit from ${origin} returns to the Hub after edit, add and delete, and submitting the Hub returns to ${origin}`, async () => {
    const { storage, router } = setup();
    storage.write('experience', experience);
    const hub = `/experience-summary?returnUrl=${encodeURIComponent(destination)}`;
    const nested = encodeURIComponent(hub);
    const location = async (path: string, values: Record<string, string>) =>
      (await router.fetch(builderRequest(path, values))).headers.get(
        'Location',
      );
    const editJob = await location(
      `/experience?jobId=job-1&returnUrl=${nested}`,
      {
        ...jobForm,
        employer: 'Changed',
      },
    );
    expect(editJob).toBe(`/experience-entry?jobId=job-1&returnUrl=${nested}`);
    expect(
      await location(editJob!, { jobId: 'job-1', details: 'Updated' }),
    ).toBe(hub);
    const addJob = await location(`/experience?returnUrl=${nested}`, {
      ...jobForm,
      jobId: 'job-2',
    });
    expect(addJob).toBe(`/experience-entry?jobId=job-2&returnUrl=${nested}`);
    expect(await location(addJob!, { jobId: 'job-2', details: 'Added' })).toBe(
      hub,
    );
    expect(await location(hub, { intent: 'delete', jobId: 'job-1' })).toBe(hub);
    expect(storage.read()).toMatchObject({
      value: {
        user: {
          info,
          experience: [{ jobId: 'job-2', details: ['Added'] }],
        },
      },
    });
    expect(await location(hub, {})).toBe(destination);
  });
}
test('a sixteenth job is refused with a Form error while the fifteen saved jobs stay editable', async () => {
  const { storage, router } = setup();
  const jobs = Array.from({ length: 15 }, (_, index) => ({
    ...experience[0],
    jobId: `job-${index + 1}`,
  }));
  storage.write('experience', jobs);
  const [form, entry] = experienceControllers(storage);
  async function formAlert(
    controller: typeof form,
    path: string,
    values: Record<string, string>,
  ) {
    const action = controller?.controller.actions.action;
    if (typeof action !== 'function') throw Error('Expected submit action');
    const request = builderRequest(path, values);
    let page: RemixNode = null;
    let status: number | undefined;
    await action({
      request,
      url: new URL(request.url),
      render(node: RemixNode, init?: ResponseInit) {
        page = node;
        status = init?.status;
        return new Response();
      },
    } as never);
    const view = render(page);
    try {
      return [status, view.$('form > [role="alert"]')?.textContent];
    } finally {
      view.cleanup();
    }
  }
  expect(EXPERIENCE_CAP_ERROR).toBe('You can add up to 15 jobs.');
  expect(
    await formAlert(form, '/experience', { ...jobForm, jobId: 'job-16' }),
  ).toEqual([400, EXPERIENCE_CAP_ERROR]);
  expect(storage.read()).toMatchObject({
    value: { user: { experience: jobs }, drafts: {} },
  });

  storage.writeDraft('experience', { ...experience[0], jobId: 'job-16' });
  expect(
    await formAlert(entry, '/experience-entry?jobId=job-16', {
      jobId: 'job-16',
      details: 'Built software',
    }),
  ).toEqual([400, EXPERIENCE_CAP_ERROR]);
  storage.clearDrafts();

  const edited = await router.fetch(
    builderRequest('/experience?jobId=job-15', {
      ...jobForm,
      jobId: 'job-15',
      employer: 'Changed',
    }),
  );
  expect(edited.status).toBe(303);
  const saved = await router.fetch(
    builderRequest('/experience-entry?jobId=job-15', {
      jobId: 'job-15',
      details: 'Built software',
    }),
  );
  expect(saved.status).toBe(303);
  const stored = storage.read();
  if (!stored.ok) throw Error('Expected a readable User');
  expect(stored.value.user.experience).toHaveLength(15);
  expect(stored.value.user.experience?.[14]?.employer).toBe('Changed');
});
