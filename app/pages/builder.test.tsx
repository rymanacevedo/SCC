import { afterEach, expect, test } from 'bun:test';
import { renderToString } from 'remix/component/server';
import { render } from 'remix/component/test';
import { info, summary } from '../../test/builder-fixtures.ts';
import { requestBodyText } from '../../test/request-text.ts';
import { BuilderLayout } from '../builder/layout.tsx';
import { SAVE_DOCK_CLEARANCE_CLASS } from '../timeline/save-dock.tsx';
import { buttonClass } from '../ui/button.tsx';
import { ExperienceEntryPage } from './experience-entry.tsx';
import { InfoPage } from './info.tsx';
import { ResumePage } from './resume.tsx';
import { Shell } from './shell.tsx';
import { SkillsPage } from './skills.tsx';
import { SummaryPage } from './summary.tsx';

const url = new URL('https://scc.example/info?returnUrl=%2Ffinish-up');
const original = globalThis.fetch;
const cleanups: (() => void)[] = [];
afterEach(() => {
  for (const cleanup of cleanups.splice(0)) cleanup();
  globalThis.fetch = original;
});
test('Info and Summary string render typed values, Field errors and Form errors', async () => {
  const html = await renderToString(
    <InfoPage
      user={{}}
      url={url}
      values={info}
      errors={{ firstName: ['Field error'], _form: ['Form error'] }}
    />,
  );
  expect(html).toContain('value="Ada"');
  expect(html).toContain('Field error');
  expect(html).toContain('Form error');
  expect(html).toContain('data-rmx-history="push"');
  expect(html).toContain('data-rmx-reset-scroll="false"');
  expect(html).toContain('novalidate');
  expect(html).toContain('Resubmit');
  expect(html).toMatch(
    /<a [^>]*href="\/finish-up"[^>]*>Back without submitting<\/a>/,
  );
  expect(html).toContain('/info?returnUrl=%2Ffinish-up');
  expect(html).toContain('start with your basic information.');
  expect(html).toContain('grid grid-cols-1 gap-6 sm:grid-cols-2');
  expect(html).toContain('<select id="state" name="state"');
  expect(html).toContain('<option value="">Select a state</option>');
  expect(html).toMatch(
    /<option value="MA" selected[^>]*>Massachusetts<\/option>/,
  );
  const summaryHtml = await renderToString(
    <SummaryPage
      user={{}}
      url={new URL('https://scc.example/summary')}
      values={{ summary }}
      errors={{
        summary: ['Summary Field error'],
        _form: ['Summary Form error'],
      }}
    />,
  );
  expect(summaryHtml).toContain(summary);
  expect(summaryHtml).toContain('Summary Field error');
  expect(summaryHtml).toContain('Summary Form error');
  expect(summaryHtml).toContain('Writing Tips');
  expect(summaryHtml).toContain('Example Summaries');
  const tips = [
    ...new DOMParser()
      .parseFromString(summaryHtml, 'text/html')
      .querySelectorAll('ul li'),
  ].map((item) => item.textContent);
  expect(tips).toEqual([
    'Highlight strengths you can use in different jobs.',
    'Show how you use those strengths to help others.',
    'Keep it to two or three concise sentences.',
    'Save detailed duties for your experience section.',
  ]);
  expect(summaryHtml.indexOf('</form>')).toBeLessThan(
    summaryHtml.indexOf('<aside'),
  );
});
test('Info Phone field formats the stored phone and a rejected digits-only value, shows a value with letters as submitted, with no placeholder', async () => {
  const html = await renderToString(
    <InfoPage url={url} user={{}} values={info} />,
  );
  const phone = new DOMParser()
    .parseFromString(html, 'text/html')
    .querySelector('#phone') as HTMLInputElement;
  expect(phone.getAttribute('value')).toBe('123-456-7890');
  expect(phone.hasAttribute('placeholder')).toBe(false);
  const errored = await renderToString(
    <InfoPage
      url={url}
      user={{}}
      values={{ ...info, phone: '72077' }}
      errors={{ phone: ['Phone number must be 10 digits'] }}
    />,
  );
  expect(errored).toContain('value="720-77"');
  expect(errored).toContain('Phone number must be 10 digits');
  const lettered = await renderToString(
    <InfoPage
      url={url}
      user={{}}
      values={{ ...info, phone: 'abc7207755473' }}
      errors={{ phone: ['Phone number must be 10 digits'] }}
    />,
  );
  expect(lettered).toContain('value="abc7207755473"');
});
test('Info Phone field shows a stored legacy value that is not 10 digits as stored', async () => {
  for (const phone of ['17207755473', '555-12']) {
    const html = await renderToString(
      <InfoPage url={url} user={{}} values={{ ...info, phone }} />,
    );
    expect(html).toContain(`value="${phone}"`);
  }
});
test('Info masks typing in the Phone field only', async () => {
  const view = render(
    <InfoPage url={url} user={{}} values={{ ...info, phone: '' }} />,
  );
  cleanups.push(view.cleanup);
  const type = async (input: HTMLInputElement, value: string) => {
    input.value = value;
    await view.act(() => {
      input.dispatchEvent(
        new InputEvent('input', { bubbles: true, inputType: 'insertText' }),
      );
    });
  };
  const phone = view.$('#phone') as HTMLInputElement;
  await type(phone, '7207');
  expect(phone.value).toBe('720-7');
  expect(phone.selectionStart).toBe(5);
  const email = view.$('#email') as HTMLInputElement;
  await type(email, '7207');
  expect(email.value).toBe('7207');
});
test('Suggestions reserve space during loading, pick only on click, and retain typed text on updates', async () => {
  let resolve!: (value: Response) => void;
  let calls = 0;
  let signal: AbortSignal | undefined;
  const response = new Promise<Response>((done) => {
    resolve = done;
  });
  globalThis.fetch = (async (_path: RequestInfo | URL, init?: RequestInit) => {
    calls++;
    signal = init?.signal ?? undefined;
    return response;
  }) as unknown as typeof fetch;
  const view = render(
    <SummaryPage
      user={{}}
      url={new URL('https://scc.example/summary')}
      values={{ summary: 'Saved' }}
      prompt="job"
    />,
  );
  cleanups.push(view.cleanup);
  await view.act(async () => {});
  expect(view.$('[role="status"]')?.textContent).toContain('Loading');
  expect(view.$('[role="status"] svg.animate-spin')).not.toBeNull();
  expect((view.$('aside') as HTMLElement).style.minHeight).toBe('24rem');
  const textarea = view.$('textarea') as HTMLTextAreaElement;
  textarea.value = 'Typed while loading';
  await view.act(async () => {
    resolve(
      Response.json([
        { title: 'One', text: summary },
        { title: 'Two', text: 'Second' },
      ]),
    );
    await response;
    await new Promise((done) => setTimeout(done, 0));
  });
  expect(
    [...view.$$('aside button h3')].map((node) => node.textContent),
  ).toEqual(['One', 'Two']);
  expect(textarea.value).toBe('Typed while loading');
  await view.act(() => (view.$('aside button h3') as HTMLElement).click());
  expect(textarea.value).toBe(summary);
  expect(textarea.value).not.toContain('One');
  textarea.value = 'Edited summary text';
  expect(textarea.value).toBe('Edited summary text');
  expect(calls).toBe(1);
  view.cleanup();
  expect(signal?.aborted).toBe(true);
});

const initial = [{ title: 'Tutor', text: 'Helps students read.' }];
async function renderRegeneration() {
  const calls: RequestInit[] = [];
  let pending = Promise.withResolvers<Response>();
  globalThis.fetch = (async (_path: RequestInfo | URL, init: RequestInit) => {
    calls.push(init);
    return calls.length === 1 ? Response.json(initial) : pending.promise;
  }) as unknown as typeof fetch;
  const view = render(
    <SummaryPage
      user={{}}
      url={new URL('https://scc.example/summary')}
      values={{ summary: 'Saved' }}
      prompt="job"
    />,
  );
  cleanups.push(view.cleanup);
  const settle = () =>
    view.act(async () => {
      await new Promise((done) => setTimeout(done, 0));
    });
  await settle();
  const button = (label: string) =>
    [...view.$$('aside button')].find((node) =>
      node.textContent?.includes(label),
    ) as HTMLButtonElement | undefined;
  const click = (label: string) => view.act(() => button(label)?.click());
  const respond = async (response: Response) => {
    pending.resolve(response);
    await settle();
    pending = Promise.withResolvers<Response>();
  };
  return {
    view,
    calls,
    button,
    click,
    respond,
    async resolveAfterNavigation() {
      pending.resolve(Response.json(initial));
      await new Promise((done) => setTimeout(done, 0));
    },
    field: view.$('textarea') as HTMLTextAreaElement,
  };
}

test('regeneration keeps Suggestions selectable, preserves edits and sends only the last set', async () => {
  const rendered = await renderRegeneration();
  const { view, calls, button, click, respond, field } = rendered;
  expect(field.value).toBe('Saved');
  const regenerate = button('Regenerate');
  if (!regenerate) throw new Error('Missing Regenerate button');
  await view.act(() => {
    regenerate.click();
    regenerate.click();
  });
  expect(calls).toHaveLength(2);
  expect(button('Regenerating')?.disabled).toBe(true);
  expect(JSON.parse(requestBodyText(calls[1]?.body))).toEqual({
    prompt: 'job',
    previous: initial,
  });
  await click('Tutor');
  expect(field.value).toBe(initial[0]?.text);
  const next = [{ title: 'Teacher', text: 'Supports reading practice.' }];
  await respond(Response.json(next));
  expect(button('Tutor')).toBeUndefined();
  expect(field.value).toBe(initial[0]?.text);
  field.value = 'My own answer';
  await click('Regenerate');
  expect(JSON.parse(requestBodyText(calls[2]?.body))).toEqual({
    prompt: 'job',
    previous: next,
  });
  field.value = 'My latest edit';
  await respond(Response.json(next));
  expect(field.value).toBe('My latest edit');
  expect(calls).toHaveLength(3);
  await click('Regenerate');
  view.cleanup();
  expect(calls[3]?.signal?.aborted).toBe(true);
  await rendered.resolveAfterNavigation();
  expect(field.value).toBe('My latest edit');
});

for (const status of [403, 429]) {
  test(`regeneration Retry keeps the same input and stops on ${status}`, async () => {
    const { calls, button, click, respond, field } = await renderRegeneration();
    await click('Regenerate');
    await respond(new Response(null, { status: 502 }));
    expect(button('Tutor')).toBeDefined();
    expect(field.value).toBe('Saved');
    await click('Retry');
    expect(calls[2]?.body).toBe(calls[1]?.body);
    await respond(new Response(null, { status }));
    expect(button('Regenerate')).toBeUndefined();
    expect(button('Retry')).toBeUndefined();
    expect(field.value).toBe('Saved');
    await click('Tutor');
    expect(field.value).toBe(initial[0]?.text);
  });
}

async function renderFailedSummary(fail: () => Promise<Response>) {
  let calls = 0;
  globalThis.fetch = (async () => {
    calls++;
    return calls === 1
      ? fail()
      : Response.json([{ title: 'One', text: summary }]);
  }) as unknown as typeof fetch;
  const view = render(
    <SummaryPage
      user={{}}
      url={new URL('https://scc.example/summary')}
      values={{}}
      prompt="job"
    />,
  );
  cleanups.push(view.cleanup);
  const settle = () =>
    view.act(async () => {
      await new Promise((done) => setTimeout(done, 0));
    });
  await settle();
  const retry = () =>
    [...view.$$('aside button')].find(
      (button) => button.textContent === 'Retry',
    ) as HTMLButtonElement | undefined;
  return { view, settle, retry, calls: () => calls };
}
test('a 429 invites a later attempt and keeps manual entry available', async () => {
  const { view, retry } = await renderFailedSummary(async () =>
    Response.json({ error: 'sensitive' }, { status: 429 }),
  );
  expect(view.$('aside [role="status"]')?.textContent).toBe(
    'Suggestion limit reached. Please try again later. You can still write your own answer.',
  );
  expect(retry()).toBeUndefined();
  expect(view.$('textarea[name="summary"]')).not.toBeNull();
});

test('a region Suggestion failure says why and offers no Retry', async () => {
  const { view, retry } = await renderFailedSummary(async () =>
    Response.json({ error: 'sensitive' }, { status: 403 }),
  );
  expect(view.$('aside [role="status"]')?.textContent).toBe(
    "Suggestions aren't available in your region. You can still write your own answer.",
  );
  expect(view.container.textContent).not.toContain('sensitive');
  expect(retry()).toBeUndefined();
  expect(view.$('textarea[name="summary"]')).not.toBeNull();
});
for (const [failure, fail, message] of [
  [
    'offline',
    async () => {
      throw new TypeError('Failed to fetch');
    },
    "Suggestions couldn't load. Check your internet connection and try again. You can still write your own answer.",
  ],
  [
    'generator',
    async () => Response.json({ error: 'provider' }, { status: 502 }),
    "Suggestions couldn't be generated right now. Please try again. You can still write your own answer.",
  ],
] as const) {
  test(`a ${failure} Suggestion failure says why and Retry loads Suggestions`, async () => {
    const { view, settle, retry, calls } = await renderFailedSummary(fail);
    expect(view.$('aside [role="status"]')?.textContent).toBe(message);
    await view.act(() => retry()?.click());
    expect(view.$('[role="status"]')?.textContent).toContain('Loading');
    await settle();
    expect(calls()).toBe(2);
    expect(retry()).toBeUndefined();
    expect(view.$('aside button h3')?.textContent).toContain('One');
  });
}
test('pending submit disables the button without removing the form or typed answers', async () => {
  const view = render(
    <Shell>
      <InfoPage user={{}} url={url} values={info} />
    </Shell>,
  );
  cleanups.push(view.cleanup);
  const input = view.$('#firstName') as HTMLInputElement;
  input.value = 'Typed';
  await view.act(() => {
    view
      .$('form')!
      .dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
  });
  expect(view.$('button')?.hasAttribute('disabled')).toBe(true);
  expect(view.$('button')?.textContent).toBe('Saving…');
  expect(view.$('form')).not.toBeNull();
  expect(input.value).toBe('Typed');
});
test('invalid render focuses first Field error', async () => {
  const view = render(
    <InfoPage
      user={{}}
      url={url}
      values={info}
      errors={{ firstName: ['Required'], email: ['Invalid'] }}
    />,
  );
  cleanups.push(view.cleanup);
  await view.act(
    () => new Promise<void>((done) => requestAnimationFrame(() => done())),
  );
  expect(document.activeElement?.id).toBe('firstName');
});

test('a reused Builder page focuses new Field errors after submission', async () => {
  const view = render(<InfoPage user={{}} url={url} values={info} />);
  cleanups.push(view.cleanup);
  await view.act(() => {
    view.root.render(
      <InfoPage
        user={{}}
        url={url}
        values={info}
        errors={{ email: ['Invalid email'] }}
      />,
    );
  });
  await view.act(
    () => new Promise<void>((done) => requestAnimationFrame(() => done())),
  );
  expect(document.activeElement?.id).toBe('email');
});
test('navigation aborts pending Suggestions and ignores a late response', async () => {
  let resolve!: (response: Response) => void;
  let signal: AbortSignal | undefined;
  const response = new Promise<Response>((done) => {
    resolve = done;
  });
  globalThis.fetch = (async (_path: RequestInfo | URL, init?: RequestInit) => {
    signal = init?.signal ?? undefined;
    return response;
  }) as unknown as typeof fetch;
  const view = render(
    <SummaryPage
      user={{}}
      url={new URL('https://scc.example/summary')}
      values={{}}
      prompt="job"
    />,
  );
  await view.act(async () => {});
  view.cleanup();
  expect(signal?.aborted).toBe(true);
  resolve(Response.json([{ title: 'Late', text: summary }]));
  await response;
  await new Promise((done) => setTimeout(done, 0));
});
test('builder navigation uses secondary Previous and primary submit, one column without Suggestions', async () => {
  const view = render(
    <InfoPage
      user={{}}
      url={new URL('https://scc.example/info')}
      values={info}
    />,
  );
  cleanups.push(view.cleanup);
  const previous = view.$('nav a') as HTMLAnchorElement;
  expect(previous.textContent).toBe('Previous');
  expect(previous.className).toBe(buttonClass('secondary'));
  const submit = view.$('nav button[type="submit"]') as HTMLButtonElement;
  expect(submit.className).toBe(buttonClass('primary', 'ml-auto'));
  expect(view.$('form')?.parentElement?.className ?? '').not.toContain(
    'grid-cols-2',
  );
  const withSuggestions = await renderToString(
    <SummaryPage
      user={{}}
      url={new URL('https://scc.example/summary')}
      values={{}}
    />,
  );
  expect(withSuggestions).toContain('md:grid-cols-2');
});

function suggestionsAside(html: string) {
  const doc = new DOMParser().parseFromString(html, 'text/html');
  return doc.querySelector('aside[aria-label="Suggestions"]');
}

test('BuilderLayout keeps the form first in DOM order and moves Suggestions left only with suggestionsOnLeft', async () => {
  const right = await renderToString(
    <BuilderLayout
      user={{}}
      url={new URL('https://scc.example/summary')}
      values={{}}
      step="summary"
      title="Summary"
      suggestions={<p>Examples</p>}
    >
      <p>Form</p>
    </BuilderLayout>,
  );
  expect(right.indexOf('</form>')).toBeLessThan(right.indexOf('<aside'));
  const rightAside = suggestionsAside(right);
  expect(rightAside).not.toBeNull();
  expect(rightAside?.className ?? '').not.toContain('md:order-first');

  const left = await renderToString(
    <BuilderLayout
      user={{}}
      url={new URL('https://scc.example/skills')}
      values={{}}
      step="skills"
      title="Skills"
      suggestions={<p>Examples</p>}
      suggestionsOnLeft
    >
      <p>Form</p>
    </BuilderLayout>,
  );
  expect(left.indexOf('</form>')).toBeLessThan(left.indexOf('<aside'));
  const leftAside = suggestionsAside(left);
  expect(leftAside).not.toBeNull();
  expect(leftAside?.className).toContain('md:order-first');
});

test('BuilderLayout and ResumePage reserve bottom clearance only when SaveDock renders', async () => {
  const builderHtml = await renderToString(
    <BuilderLayout
      user={{}}
      url={new URL('https://scc.example/info')}
      values={{}}
      step="info"
      title="Info"
    >
      <p>Form</p>
    </BuilderLayout>,
  );
  const builderDoc = new DOMParser().parseFromString(builderHtml, 'text/html');
  expect(builderDoc.querySelector('[data-save-dock]')).not.toBeNull();
  expect(builderDoc.querySelector('section')?.className).toContain(
    SAVE_DOCK_CLEARANCE_CLASS,
  );

  const previewWithUser = await renderToString(
    <ResumePage outline={[]} user={{}} />,
  );
  const previewWithUserDoc = new DOMParser().parseFromString(
    previewWithUser,
    'text/html',
  );
  expect(previewWithUserDoc.querySelector('[data-save-dock]')).not.toBeNull();
  expect(previewWithUserDoc.body.firstElementChild?.className).toContain(
    SAVE_DOCK_CLEARANCE_CLASS,
  );

  const previewWithoutUser = await renderToString(<ResumePage outline={[]} />);
  const previewWithoutUserDoc = new DOMParser().parseFromString(
    previewWithoutUser,
    'text/html',
  );
  expect(previewWithoutUserDoc.querySelector('[data-save-dock]')).toBeNull();
  expect(previewWithoutUserDoc.body.firstElementChild?.className).not.toContain(
    SAVE_DOCK_CLEARANCE_CLASS,
  );
});

test('Experience entry and Skills place Suggestions on the left while keeping the form first in DOM order', async () => {
  const pages = await Promise.all([
    renderToString(
      <ExperienceEntryPage
        user={{}}
        url={new URL('https://scc.example/experience-entry?jobId=job-1')}
        values={{ jobId: 'job-1' }}
      />,
    ),
    renderToString(
      <SkillsPage
        user={{}}
        url={new URL('https://scc.example/skills')}
        values={{}}
      />,
    ),
  ]);
  for (const html of pages) {
    expect(html.indexOf('</form>')).toBeLessThan(html.indexOf('<aside'));
    const aside = suggestionsAside(html);
    expect(aside).not.toBeNull();
    expect(aside?.className).toContain('md:order-first');
  }
  const summaryHtml = await renderToString(
    <SummaryPage
      user={{}}
      url={new URL('https://scc.example/summary')}
      values={{}}
    />,
  );
  const summaryAside = suggestionsAside(summaryHtml);
  expect(summaryAside).not.toBeNull();
  expect(summaryAside?.className ?? '').not.toContain('md:order-first');
});
