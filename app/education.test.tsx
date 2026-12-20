import { expect, test } from 'bun:test';
import type { RemixNode } from 'remix/component/jsx-runtime';
import { renderToString } from 'remix/component/server';
import { render } from 'remix/component/test';
import { BaseEducationSchema } from '../shared/schemas/education.ts';
import { UserSchema } from '../shared/schemas/user.ts';
import { builderRequest, experience, info } from '../test/builder-fixtures.ts';
import { createSessionStorageMock } from '../test/storage.ts';
import { SAVE_ERROR } from './builder/controller.tsx';
import {
  EDUCATION_CAP_ERROR,
  educationControllers,
} from './builder/education.tsx';
import { normalizeEducationEntry, sortEducationEntries } from './education.ts';
import { EducationSummaryPage } from './pages/education-summary.tsx';
import {
  EducationEntryPage,
  EducationLevelPage,
  EducationPage,
} from './pages/education.tsx';
import { createAppRouter } from './router.tsx';
import { builderNav, guardInitialUrl } from './steps.ts';
import { buttonClass } from './ui/button.tsx';
import { createUserStorage, STORAGE_KEY } from './user.ts';

test('education-flow regression #150 reaches the next Step with the school stored', async () => {
  const mock = createSessionStorageMock();
  const storage = createUserStorage(
    () => mock,
    () => {},
  );
  storage.write('info', info);
  storage.write('experience', experience);
  const router = createAppRouter(storage);
  const level = await router.fetch(
    builderRequest('/education-level', { educationLevel: 'High School' }),
  );
  expect(level.status).toBe(303);
  const school = await router.fetch(
    builderRequest(level.headers.get('Location')!, { schoolName: 'School' }),
  );
  expect(school.status).toBe(303);
  const entry = await router.fetch(
    builderRequest(school.headers.get('Location')!, {
      location: 'Boston',
      graduationDate: '2020',
    }),
  );
  expect(entry.headers.get('Location')).toBe('/education-summary');
  expect(
    (await router.fetch(builderRequest('/education-summary'))).status,
  ).toBe(200);
  expect(
    (await router.fetch(builderRequest('/education-summary', {}))).headers.get(
      'Location',
    ),
  ).toBe('/skills');
  expect(storage.read()).toMatchObject({
    value: {
      user: {
        education: [
          { schoolName: 'School', degree: 'Diploma', graduationDate: '2020' },
        ],
      },
      drafts: {},
    },
  });
});

function setupEducation() {
  const mock = createSessionStorageMock();
  const storage = createUserStorage(
    () => mock,
    () => {},
  );
  storage.write('info', info);
  storage.write('experience', experience);
  return { mock, storage, router: createAppRouter(storage) };
}
async function addSchool(
  router: ReturnType<typeof createAppRouter>,
  schoolName: string,
  graduationDate = '2020',
) {
  const level = await router.fetch(
    builderRequest('/education-level', { educationLevel: 'Certificate' }),
  );
  const school = await router.fetch(
    builderRequest(level.headers.get('Location')!, { schoolName }),
  );
  if (school.status !== 303) return school;
  return router.fetch(
    builderRequest(school.headers.get('Location')!, { graduationDate }),
  );
}
test('education Controller tests add three, refuse fourth, edit by id at cap, delete and Continue', async () => {
  const { storage, router } = setupEducation();
  for (const name of ['First', 'Second', 'Third'])
    expect((await addSchool(router, name)).status).toBe(303);
  const refused = await addSchool(router, 'Fourth');
  expect(refused.status).toBe(400);
  expect(storage.read()).toMatchObject({
    value: {
      user: {
        education: [
          { schoolName: 'First' },
          { schoolName: 'Second' },
          { schoolName: 'Third' },
        ],
      },
    },
  });
  const stored = storage.read();
  if (!stored.ok) throw Error('read');
  const [first, second] = stored.value.user.education!;
  const edit = `/education-level?educationId=${first!.educationId}&returnUrl=%2Feducation-summary`;
  expect((await router.fetch(builderRequest(edit))).status).toBe(200);
  const level = await router.fetch(
    builderRequest(edit, { educationLevel: 'Bachelors' }),
  );
  const school = await router.fetch(
    builderRequest(level.headers.get('Location')!, { schoolName: 'Edited' }),
  );
  const committed = await router.fetch(
    builderRequest(school.headers.get('Location')!, {
      degree: 'Biology',
      location: 'Boston',
      graduationDate: '2024',
      currentlyEnrolled: 'on',
    }),
  );
  expect(committed.headers.get('Location')).toBe('/education-summary');
  expect(storage.read()).toMatchObject({
    value: {
      user: {
        education: [
          {
            educationId: first!.educationId,
            schoolName: 'Edited',
            degree: 'Biology',
            currentlyEnrolled: true,
          },
          { educationId: second!.educationId, currentlyEnrolled: false },
          { schoolName: 'Third', currentlyEnrolled: false },
        ],
      },
      drafts: {},
    },
  });
  expect(
    (
      await router.fetch(
        builderRequest('/education-summary', {
          intent: 'delete',
          educationId: second!.educationId,
        }),
      )
    ).headers.get('Location'),
  ).toBe('/education-summary');
  expect((await addSchool(router, 'Replacement')).status).toBe(303);
  expect(
    (
      await router.fetch(
        builderRequest('/education-summary?returnUrl=%2Ffinish-up', {}),
      )
    ).headers.get('Location'),
  ).toBe('/finish-up');
});
test('education Draft reload, guard redirects, Hub clearing and failed commit preserve User', async () => {
  const { mock, router } = setupEducation();
  expect(
    (
      await router.fetch(
        builderRequest('/education-level', { educationLevel: 'invalid' }),
      )
    ).status,
  ).toBe(400);
  expect(
    (await router.fetch(builderRequest('/education-entry'))).headers.get(
      'Location',
    ),
  ).toBe('/education-level');
  const level = await router.fetch(
    builderRequest('/education-level', { educationLevel: 'High School' }),
  );
  const path = level.headers.get('Location')!;
  const school = await router.fetch(
    builderRequest(path, { schoolName: 'Typed school' }),
  );
  const entryPath = school.headers.get('Location')!;
  const reloaded = createUserStorage(
    () => mock,
    () => {},
  );
  expect(
    (await createAppRouter(reloaded).fetch(builderRequest(entryPath))).status,
  ).toBe(200);
  const stored = reloaded.read();
  if (!stored.ok) throw Error('read');
  const id = stored.value.drafts.education!.educationId!;
  expect(stored.value.drafts.education?.schoolName).toBe('Typed school');
  for (const path of ['/education-level', '/education', '/education-entry']) {
    expect(
      (
        await router.fetch(builderRequest(`${path}?educationId=missing`))
      ).headers.get('Location'),
    ).toBe('/education-summary');
    expect(
      guardInitialUrl(
        new URL(`https://scc.example${path}?educationId=missing`),
        stored.value.user,
        stored.value.drafts,
        ['education-level', 'education', 'education-entry'],
      ),
    ).toBe('/education-summary');
  }
  const before = mock.getItem(STORAGE_KEY);
  for (const year of ['98', '2020junk', 'abcd', '20200'])
    expect(
      (
        await router.fetch(
          builderRequest(entryPath, {
            location: 'Boston',
            graduationDate: year,
          }),
        )
      ).status,
    ).toBe(400);
  expect(mock.getItem(STORAGE_KEY)).toBe(before);
  mock.setItem = () => {
    throw Error('quota');
  };
  expect(
    (
      await router.fetch(
        builderRequest(entryPath, {
          location: 'Boston',
          graduationDate: '2020',
        }),
      )
    ).status,
  ).toBe(500);
  expect(mock.getItem(STORAGE_KEY)).toBe(before);
  expect(
    builderNav(
      'education-entry',
      new URL(`https://scc.example${entryPath}`),
      {},
    ).previous,
  ).toBe(`/education?educationId=${id}`);
});
test('stored User with four schools parses, reloads and renders, while Hub clears only education Draft', async () => {
  const { storage, router } = setupEducation();
  const entries = Array.from({ length: 4 }, (_, index) => ({
    educationId: `school-${index}`,
    schoolName: `School ${index}`,
    graduationDate: String(2020 + index),
  }));
  expect(UserSchema.safeParse({ education: entries }).success).toBe(true);
  expect(storage.write('education', entries).ok).toBe(true);
  storage.writeDraft('education', {
    educationId: 'unfinished',
    schoolName: 'Draft',
  });
  storage.writeDraft('experience', { jobTitle: 'Kept' });
  expect(
    (await router.fetch(builderRequest('/education-summary'))).status,
  ).toBe(200);
  expect(storage.read()).toMatchObject({
    value: {
      user: { education: entries },
      drafts: { experience: { jobTitle: 'Kept' } },
    },
  });
  const html = await renderToString(
    <EducationSummaryPage
      user={{}}
      url={new URL('https://scc.example/education-summary')}
      values={{}}
      entries={entries}
    />,
  );
  for (const entry of entries) expect(html).toContain(entry.schoolName);
  expect(html.indexOf('School 3')).toBeLessThan(html.indexOf('School 0'));
  expect(html).toContain(
    'educationId=school-3&amp;returnUrl=%2Feducation-summary',
  );
  const hub = new DOMParser().parseFromString(html, 'text/html');
  expect(
    Array.from(hub.querySelectorAll('article > span')).map(
      (badge) => badge.textContent,
    ),
  ).toEqual(['1', '2', '3', '4']);
  expect(
    hub
      .querySelector('article input[name="educationId"]')
      ?.getAttribute('value'),
  ).toBe('school-3');
  expect(html).toContain('+ Add another education entry');
  expect(
    hub.querySelector('nav button[type="submit"]')?.textContent?.trim(),
  ).toBe('Continue to Skills');
});
test('education helpers normalize degrees, trim certificate location, sort without mutation and keep ids', () => {
  expect(
    normalizeEducationEntry({ educationLevel: 'GED', degree: 'wrong' }),
  ).toMatchObject({ degree: 'Diploma' });
  expect(
    normalizeEducationEntry({
      educationLevel: 'Certificate',
      location: '  Boston  ',
    }),
  ).toMatchObject({ degree: 'Certificate', location: 'Boston' });
  const original = [
    { educationId: 'a', graduationDate: '2020' },
    { educationId: 'b', graduationDate: '2024' },
    { educationId: 'c', currentlyEnrolled: true },
    { educationId: 'd' },
  ];
  expect(
    sortEducationEntries(original).map((entry) => entry.educationId),
  ).toEqual(['c', 'b', 'a', 'd']);
  expect(original.map((entry) => entry.educationId)).toEqual([
    'a',
    'b',
    'c',
    'd',
  ]);
  for (const year of ['', '1900', '2099'])
    expect(
      BaseEducationSchema.safeParse({
        schoolName: 'School',
        educationLevel: 'GED',
        graduationDate: year,
      }).success,
    ).toBe(true);
});
test('education Component tests render inline year errors and retain typed fields', async () => {
  const html = await renderToString(
    <EducationEntryPage
      user={{}}
      url={new URL('https://scc.example/education-entry')}
      values={{
        educationId: 'id',
        graduationDate: '98',
        degree: 'Typed degree',
        currentlyEnrolled: 'on',
      }}
      errors={{
        graduationDate: ['Graduation Year must be a four-digit year.'],
      }}
    />,
  );
  expect(html).toContain('Graduation Year must be a four-digit year.');
  expect(html).toContain('value="98"');
  expect(html).toContain('aria-invalid="true"');
  expect(html).toMatch(/id="currentlyEnrolled"[^>]*checked/);
});
test('both Education Steps show the school cap as a form error even when Draft saving fails', async () => {
  const { storage, mock } = setupEducation();
  storage.write(
    'education',
    ['First', 'Second', 'Third'].map((schoolName) => ({
      educationId: schoolName,
      schoolName,
    })),
  );
  storage.writeDraft('education', {
    educationId: 'fourth',
    schoolName: 'Fourth',
    educationLevel: 'Certificate',
  });
  const [, school, entry] = educationControllers(storage);
  for (const [controller, path, field, value] of [
    [school, '/education', 'schoolName', 'Fourth'],
    [entry, '/education-entry', 'graduationDate', '2020'],
  ] as const) {
    const action = controller?.controller.actions.action;
    if (typeof action !== 'function') throw Error('Expected submit action');
    const request = builderRequest(path + '?educationId=fourth', {
      [field]: value,
    });
    let page: RemixNode = null;
    await action({
      request,
      url: new URL(request.url),
      render(node: RemixNode) {
        page = node;
        return new Response();
      },
    } as never);
    const view = render(page);
    try {
      const input = view.$(`[name="${field}"]`) as HTMLInputElement;
      expect(input.value).toBe(value);
      expect(input.hasAttribute('aria-invalid')).toBe(false);
      expect(view.$('form > [role="alert"]')?.textContent).toBe(
        EDUCATION_CAP_ERROR,
      );
      mock.setItem = () => {
        throw Error('quota');
      };
      await view.act(() => {
        input.dispatchEvent(new Event('input', { bubbles: true }));
      });
      expect(
        Array.from(view.$$('[role="alert"]'), (alert) => alert.textContent),
      ).toEqual([EDUCATION_CAP_ERROR, SAVE_ERROR]);
    } finally {
      view.cleanup();
    }
  }
});
test('typing a half-finished school persists its Draft through the real page callback', async () => {
  const { mock, storage, router } = setupEducation();
  const level = await router.fetch(
    builderRequest('/education-level', { educationLevel: 'Bachelors' }),
  );
  const path = level.headers.get('Location')!;
  const stored = storage.read();
  if (!stored.ok) throw Error('read');
  const controller = educationControllers(storage)[1]!;
  let props: Parameters<typeof EducationPage>[0]['props'] | undefined;
  const action = controller.controller.actions.index;
  if (typeof action !== 'function') throw Error('Expected index action');
  await action({
    url: new URL(`https://scc.example${path}`),
    render: (node: { props: typeof props }) => {
      props = node.props;
      return new Response();
    },
  } as never);
  const view = render(<EducationPage {...props!} />);
  try {
    await view.act(() => {
      const field = view.$('[name="schoolName"]') as HTMLInputElement;
      field.value = 'Half finished';
      field.dispatchEvent(new Event('input', { bubbles: true }));
    });
    expect(
      createUserStorage(
        () => mock,
        () => {},
      ).read(),
    ).toMatchObject({
      value: {
        drafts: {
          education: {
            educationId: stored.value.drafts.education!.educationId,
            schoolName: 'Half finished',
          },
        },
      },
    });
  } finally {
    view.cleanup();
  }
});

test('Education level offers each level as a submit button and marks the saved choice for Revisit', async () => {
  const html = await renderToString(
    <EducationLevelPage
      user={{}}
      url={new URL('https://scc.example/education-level')}
      values={{ educationLevel: 'Certificate' }}
    />,
  );
  const buttons = [
    ...html.matchAll(
      /<button[^>]*name="educationLevel"[^>]*>([^<]*)<\/button>/g,
    ),
  ];
  expect(buttons.map((match) => match[1])).toEqual([
    'GED',
    'High School',
    'Associates',
    'Bachelors',
    'Masters',
    'PhD',
    'Some College',
    'Vocational',
    'Certificate',
  ]);
  for (const [button, level] of buttons) {
    expect(button).toContain('type="submit"');
    expect(button).toContain(`value="${level}"`);
    expect(button).toContain(
      buttonClass(level === 'Certificate' ? 'primary' : 'secondary'),
    );
    if (level === 'Certificate')
      expect(button).toContain('aria-current="true"');
    else expect(button).not.toContain('aria-current');
  }
  expect(html).not.toContain('Next Step');
});

for (const [origin, destination] of [
  ['the Preview', '/resume'],
  ['finish up', '/finish-up'],
]) {
  test(`Education Revisit from ${origin} returns to the Hub after add, edit and delete, and submitting the Hub returns to ${origin}`, async () => {
    const { storage, router } = setupEducation();
    const hub = `/education-summary?returnUrl=${encodeURIComponent(destination)}`;
    const nested = encodeURIComponent(hub);
    const location = async (path: string, values: Record<string, string>) =>
      (await router.fetch(builderRequest(path, values))).headers.get(
        'Location',
      );
    const enter = async (start: string, schoolName: string) => {
      const school = await location(start, { educationLevel: 'Certificate' });
      expect(school).toContain(`returnUrl=${nested}`);
      const details = await location(school!, { schoolName });
      return location(details!, { graduationDate: '2020' });
    };
    expect(await enter(`/education-level?returnUrl=${nested}`, 'First')).toBe(
      hub,
    );
    expect(await enter(`/education-level?returnUrl=${nested}`, 'Second')).toBe(
      hub,
    );
    const stored = storage.read();
    if (!stored.ok) throw Error('read');
    const [first, second] = stored.value.user.education!;
    expect(
      await enter(
        `/education-level?educationId=${first!.educationId}&returnUrl=${nested}`,
        'Edited',
      ),
    ).toBe(hub);
    expect(
      await location(hub, {
        intent: 'delete',
        educationId: second!.educationId,
      }),
    ).toBe(hub);
    expect(storage.read()).toMatchObject({
      value: {
        user: {
          info,
          experience,
          education: [
            { educationId: first!.educationId, schoolName: 'Edited' },
          ],
        },
      },
    });
    expect(await location(hub, {})).toBe(destination);
  });
}
