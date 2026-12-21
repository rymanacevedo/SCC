import { afterEach, expect, test } from 'bun:test';
import { renderToString } from 'remix/component/server';
import { render } from 'remix/component/test';
import { captureFetchBodies } from '../../test/capture-fetch.ts';
import { requestBodyText, requestUrl } from '../../test/request-text.ts';
import {
  expectNoSensitiveValues,
  SENSITIVE_URL,
} from '../../test/sensitive-reports.ts';
import { buttonClass } from '../ui/button.tsx';
import { ErrorPage, NotFoundPage } from './error.tsx';
import { Shell } from './shell.tsx';

const original = globalThis.fetch;
const cleanups: (() => void)[] = [];
afterEach(() => {
  for (const cleanup of cleanups.splice(0)) cleanup();
  globalThis.fetch = original;
});

test('error and 404 pages render the old error card with primary Report an issue and secondary Return home', async () => {
  const html = await renderToString(
    <Shell>
      <ErrorPage />
    </Shell>,
  );
  expect(html).toContain(
    'An error has occurred. Please click Report an issue to report this error.',
  );
  expect(html).toContain('<footer');
  for (const [page, title] of [
    [<ErrorPage />, 'Something went wrong'],
    [<NotFoundPage />, 'Page not found'],
  ] as const) {
    const view = render(<Shell>{page}</Shell>);
    cleanups.push(view.cleanup);
    expect(view.$('main section p')?.textContent).toBe('Error');
    expect(view.$('main section p')?.className).toContain('text-rose-600');
    expect(view.$('main h1')?.textContent).toBe(title);
    const home = view.$('main section a') as HTMLAnchorElement;
    expect(home.textContent).toBe('Return home');
    expect(home.getAttribute('href')).toBe('/');
    expect(home.className).toBe(buttonClass('secondary'));
    const report = view.$('main section button') as HTMLButtonElement;
    expect(report.textContent).toBe('Report an issue');
    expect(report.className).toBe(buttonClass('primary'));
  }
});
test('the error page Report an issue opens the report dialog', async () => {
  const view = render(
    <Shell>
      <ErrorPage />
    </Shell>,
  );
  cleanups.push(view.cleanup);
  const dialog = view.$('main section dialog') as HTMLDialogElement;
  dialog.showModal = () => dialog.setAttribute('open', '');
  dialog.close = () => dialog.removeAttribute('open');
  await view.act(() =>
    (view.$('main section button') as HTMLButtonElement).click(),
  );
  expect(dialog.open).toBe(true);
  expect(dialog.querySelector('h2')?.textContent).toBe('Report an issue');
});
test('the report dialog has no text box and says what it sends', () => {
  const view = render(
    <Shell>
      <p>Builder remains available</p>
    </Shell>,
  );
  cleanups.push(view.cleanup);
  expect(view.$('dialog textarea')).toBeNull();
  expect(view.$('dialog input')).toBeNull();
  expect(view.$('dialog')?.textContent).toContain(
    "We'll send this page and the time to support.",
  );
});
test('report modal submits the page and time once, and shows failure then success', async () => {
  const requests: { path: string; body: Record<string, unknown> }[] = [];
  let resolve!: (response: Response) => void;
  globalThis.fetch = ((path: RequestInfo | URL, init?: RequestInit) => {
    requests.push({
      path: requestUrl(path),
      body: JSON.parse(requestBodyText(init?.body)),
    });
    return new Promise<Response>((done) => {
      resolve = done;
    });
  }) as unknown as typeof fetch;
  const view = render(
    <Shell>
      <p>Builder remains available</p>
    </Shell>,
  );
  cleanups.push(view.cleanup);
  const dialog = view.$('dialog') as HTMLDialogElement;
  dialog.showModal = () => dialog.setAttribute('open', '');
  dialog.close = () => dialog.removeAttribute('open');
  await view.act(() => (view.$('footer button') as HTMLButtonElement).click());
  expect(dialog.open).toBe(true);
  const form = view.$('dialog form') as HTMLFormElement;
  async function submit() {
    await view.act(async () => {
      form.dispatchEvent(
        new Event('submit', { bubbles: true, cancelable: true }),
      );
      await Promise.resolve();
    });
  }
  await submit();
  await submit();
  expect(requests).toHaveLength(1);
  expect(view.$('button[type="submit"]')?.hasAttribute('disabled')).toBe(true);
  expect(requests[0]).toEqual({
    path: '/api/report-issue',
    body: {
      url: 'https://app.invalid/[unknown-route]',
      timestamp: expect.any(String),
    },
  });
  await view.act(async () => {
    resolve(
      Response.json({ error: 'private GitHub details' }, { status: 502 }),
    );
    await new Promise((done) => setTimeout(done, 0));
  });
  expect(view.$('[role="alert"]')?.textContent).toContain('Please try again');
  await submit();
  await view.act(async () => {
    resolve(Response.json({ ok: true }));
    await new Promise((done) => setTimeout(done, 0));
  });
  expect(view.$('[role="status"]')?.textContent).toBe(
    "Thank you. We've sent this page and the time to support.",
  );
  await view.act(() =>
    (view.$('dialog button[type="button"]') as HTMLButtonElement).click(),
  );
  expect(dialog.open).toBe(false);
  expect(view.container.textContent).toContain('Builder remains available');
});

test('the report sends only a route-pattern URL and the time', async () => {
  const bodies = captureFetchBodies();
  const previousUrl = window.location.href;
  const { happyDOM } = window as unknown as {
    happyDOM: { setURL(url: string): void };
  };
  happyDOM.setURL(SENSITIVE_URL);
  cleanups.push(() => happyDOM.setURL(previousUrl));
  const view = render(<Shell />);
  cleanups.push(view.cleanup);
  await view.act(async () => {
    (view.$('form') as HTMLFormElement).dispatchEvent(
      new Event('submit', { bubbles: true, cancelable: true }),
    );
    await new Promise((done) => setTimeout(done, 0));
  });
  expect(bodies).toHaveLength(1);
  expectNoSensitiveValues(bodies[0] ?? '');
  const sent = JSON.parse(bodies[0] ?? '{}');
  expect(Object.keys(sent).sort()).toEqual(['timestamp', 'url']);
  expect(sent.url).toBe('https://app.invalid/summary');
});

test('a network failure shows plain failure copy and leaves the modal usable', async () => {
  globalThis.fetch = (async () => {
    throw new Error('offline');
  }) as unknown as typeof fetch;
  const view = render(<Shell />);
  cleanups.push(view.cleanup);
  await view.act(async () => {
    (view.$('form') as HTMLFormElement).dispatchEvent(
      new Event('submit', { bubbles: true, cancelable: true }),
    );
    await new Promise((done) => setTimeout(done, 0));
  });
  expect(view.$('[role="alert"]')?.textContent).toContain('Please try again');
  expect(view.$('button[type="submit"]')?.hasAttribute('disabled')).toBe(false);
});

test('a 429 response shows the rate-limit message, disables submit, and resets when reopened', async () => {
  let calls = 0;
  globalThis.fetch = (async () => {
    calls += 1;
    return Response.json(
      { error: 'Request limit reached. Please try again later.' },
      { status: 429, headers: { 'Retry-After': '60' } },
    );
  }) as unknown as typeof fetch;
  const view = render(<Shell />);
  cleanups.push(view.cleanup);
  const dialog = view.$('dialog') as HTMLDialogElement;
  dialog.showModal = () => dialog.setAttribute('open', '');
  dialog.close = () => dialog.removeAttribute('open');
  const openButton = view.$('footer button') as HTMLButtonElement;
  const form = view.$('dialog form') as HTMLFormElement;
  async function submit() {
    await view.act(async () => {
      form.dispatchEvent(
        new Event('submit', { bubbles: true, cancelable: true }),
      );
      await new Promise((done) => setTimeout(done, 0));
    });
  }
  await view.act(() => openButton.click());
  await submit();
  expect(calls).toBe(1);
  expect(view.$('[role="alert"]')?.textContent).toBe(
    'Report limit reached. Please try again later.',
  );
  expect(view.$('button[type="submit"]')?.hasAttribute('disabled')).toBe(true);
  await submit();
  expect(calls).toBe(1);
  await view.act(() =>
    (view.$('dialog button[type="button"]') as HTMLButtonElement).click(),
  );
  await view.act(() => openButton.click());
  expect(view.$('[role="alert"]')).toBeNull();
  expect(view.$('button[type="submit"]')?.hasAttribute('disabled')).toBe(false);
});

test('the Shell has no header bar and a footer with help copy, a privacy link and an outline report button', async () => {
  const html = await renderToString(<Shell />);
  expect(html).not.toContain('<header');
  expect(html).toContain(
    'Need help? Click the report issue button to submit a report.',
  );
  const view = render(<Shell />);
  cleanups.push(view.cleanup);
  const privacy = view.$('footer p + a');
  expect(privacy?.textContent).toBe('Privacy policy');
  expect(privacy?.getAttribute('href')).toBe('/privacy');
  expect(view.$('footer button')?.className).toBe(buttonClass('outline'));
});
