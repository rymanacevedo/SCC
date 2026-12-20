export type ApiCall = {
  method: string;
  path: string;
  body: Record<string, unknown> | undefined;
};
type Reply = () => Response | Promise<Response>;

export const jsonReply =
  (body: unknown, status = 200): Reply =>
  () =>
    Response.json(body, { status });

// Replaces `fetch` with queued replies per path and records every request, so
// a Component test fails on any request it did not expect.
export function stubApi() {
  const original = globalThis.fetch;
  let calls: ApiCall[] = [];
  const replies: Record<string, Reply[]> = {};
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const path = String(input);
    calls = [
      ...calls,
      {
        method: init?.method ?? 'GET',
        path,
        body: init?.body ? JSON.parse(String(init.body)) : undefined,
      },
    ];
    const reply = replies[path]?.shift();
    if (!reply) throw new Error(`Unexpected request to ${path}`);
    return reply();
  }) as unknown as typeof fetch;
  return {
    replies,
    get calls() {
      return calls;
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

// The clicks and submits a Component test makes, each settled before it returns.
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

// happy-dom has no modal dialogs; opening and closing is all a test observes.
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

// Stands in for the Turnstile script's `window.turnstile`. Each render records
// where the widget went and answers with `outcome`: a token, or a failed check.
export function stubTurnstile(outcome: 'proof' | 'error' = 'proof') {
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
      else options.callback(`${outcome}-${renders.length}`);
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

// A clock a Component test moves by hand, firing the intervals it passes.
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
