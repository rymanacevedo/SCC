export type ApiCall = {
  method: string;
  path: string;
  body: Record<string, unknown> | undefined;
};
export type Reply = () => Response | Promise<Response>;

export const OWNER_TAG = 'a'.repeat(64);

export const jsonReply =
  (body: unknown, status = 200): Reply =>
  () =>
    Response.json(body, { status });

import { JOB_FUNNEL_PATH } from '../shared/routes.ts';
import { requestBodyText, requestUrl } from './request-text.ts';

export function stubApi() {
  const original = globalThis.fetch;
  let calls: ApiCall[] = [];
  let headers: Headers[] = [];
  let signals: (AbortSignal | undefined)[] = [];
  const replies: Record<string, Reply[]> = {};
  // Funnel pings are kept apart from calls, so they never shift another request's index.
  let pings: { body: unknown; init: RequestInit | undefined }[] = [];
  let pingReply: Reply = jsonReply({ ok: true });
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const path = requestUrl(input);
    if (path === JOB_FUNNEL_PATH) {
      const body = init?.body && JSON.parse(requestBodyText(init.body));
      pings = [...pings, { body, init }];
      return pingReply();
    }
    headers = [...headers, new Headers(init?.headers)];
    signals = [...signals, init?.signal ?? undefined];
    calls = [
      ...calls,
      {
        method: init?.method ?? 'GET',
        path,
        body: init?.body ? JSON.parse(requestBodyText(init.body)) : undefined,
      },
    ];
    const reply = replies[path]?.shift();
    if (!reply) throw new Error(`Unexpected request to ${path}`);
    return reply();
  }) as unknown as typeof fetch;
  return {
    replies,
    get pings() {
      return pings;
    },
    answerPings(reply: Reply) {
      pingReply = reply;
    },
    get calls() {
      return calls;
    },
    get headers() {
      return headers;
    },
    get signals() {
      return signals;
    },
    paths: () => calls.map(({ path }) => path),
    restore() {
      globalThis.fetch = original;
    },
  };
}

type View = {
  container: Element;
  act(run: () => void | Promise<void>): Promise<void> | void;
};

export function interactions(view: View) {
  const settle = () => new Promise((done) => setTimeout(done, 0));
  const button = (label: string) =>
    [...view.container.querySelectorAll('button')].find(
      (candidate) => candidate.textContent?.trim() === label,
    ) as HTMLButtonElement | undefined;
  return {
    settle: () =>
      view.act(async () => {
        await settle();
      }),
    button,
    async click(label: string) {
      const target = button(label);
      if (!target) throw new Error(`No "${label}" button`);
      await view.act(async () => {
        target.click();
        await settle();
      });
    },
    async submit(form: string, field: string, value?: string) {
      const element = view.container.querySelector(form) as HTMLFormElement;
      if (value !== undefined)
        (element.querySelector(`[name="${field}"]`) as HTMLInputElement).value =
          value;
      await view.act(async () => {
        element.dispatchEvent(
          new Event('submit', { bubbles: true, cancelable: true }),
        );
        await settle();
      });
    },
    text: () => view.container.textContent ?? '',
    alerts: () =>
      [...view.container.querySelectorAll('[role="alert"]')].map(
        (alert) => alert.textContent,
      ),
  };
}

export function modal(dialog: HTMLDialogElement) {
  dialog.showModal = () => dialog.setAttribute('open', '');
  dialog.close = () => dialog.removeAttribute('open');
  return dialog;
}

type WidgetOptions = {
  sitekey: string;
  action: string;
  callback: (token: string) => void;
  'error-callback': () => void;
};

export function stubTurnstile(
  outcome: 'proof' | 'error' | 'pending' = 'proof',
) {
  const browser = window as Window & { turnstile?: unknown };
  let renders: { parent: Element | null; sitekey: string; action: string }[] =
    [];
  let live = 0;
  browser.turnstile = {
    render(element: HTMLElement, options: WidgetOptions) {
      renders = [
        ...renders,
        {
          parent: element.parentElement,
          sitekey: options.sitekey,
          action: options.action,
        },
      ];
      live += 1;
      if (outcome === 'error') options['error-callback']();
      else if (outcome === 'proof')
        options.callback(`${outcome}-${renders.length}`);
      return `widget-${renders.length}`;
    },
    remove() {
      live -= 1;
    },
  };
  return {
    get renders() {
      return renders;
    },
    live: () => live,
    restore() {
      delete browser.turnstile;
    },
  };
}

export function manualClock(start = Date.UTC(2026, 11, 20, 12)) {
  let now = start;
  let timers: { every: number; next: number; run: () => void }[] = [];
  return {
    now: () => now,
    every(ms: number, run: () => void) {
      const timer = { every: ms, next: now + ms, run };
      timers = [...timers, timer];
      return () => {
        timers = timers.filter((candidate) => candidate !== timer);
      };
    },
    running: () => timers.length,
    advance(ms: number) {
      const end = now + ms;
      for (;;) {
        const due = timers
          .filter((timer) => timer.next <= end)
          .sort((a, b) => a.next - b.next)[0];
        if (!due) break;
        now = due.next;
        due.next += due.every;
        due.run();
      }
      now = end;
    },
  };
}
