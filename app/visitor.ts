import {
  CHALLENGE_ACTION,
  CHALLENGE_HEADER,
  RESUME_HEADER,
} from '../shared/visitor.ts';

export const RESUME_KEY = 'scc:suggestion-resume';

interface Turnstile {
  render(
    element: HTMLElement,
    options: {
      sitekey: string;
      action: string;
      callback: (token: string) => void;
      'error-callback': () => void;
      'expired-callback': () => void;
      'timeout-callback': () => void;
      retry: 'never';
    },
  ): string;
  remove(id: string): void;
}

let loading: Promise<Turnstile> | undefined;

function loadTurnstile() {
  const api = () => (window as Window & { turnstile?: Turnstile }).turnstile;
  const existing = api();
  if (existing) return Promise.resolve(existing);
  return (loading ??= new Promise<Turnstile>((resolve, reject) => {
    const script = document.createElement('script');
    const fail = () => {
      clearTimeout(timer);
      script.remove();
      loading = undefined;
      reject(new Error('Verification unavailable'));
    };
    const timer = setTimeout(fail, 12000);
    script.src =
      'https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit';
    script.onerror = fail;
    script.onload = () => {
      clearTimeout(timer);
      const loaded = api();
      if (loaded) resolve(loaded);
      else fail();
    };
    document.head.append(script);
  }));
}

async function verify(sitekey: string, signal?: AbortSignal) {
  const api = await loadTurnstile();
  signal?.throwIfAborted();
  const dialog = document.createElement('dialog');
  dialog.className = 'm-auto rounded-lg p-4 shadow-lg';
  dialog.setAttribute('aria-label', 'Verify to get suggestions');
  const widget = document.createElement('div');
  const cancel = document.createElement('button');
  cancel.type = 'button';
  cancel.className = 'mt-3 underline';
  cancel.textContent = 'Skip suggestions';
  dialog.append('Verify to get suggestions', widget, cancel);
  document.body.append(dialog);
  const result = Promise.withResolvers<string>();
  const fail = () => result.reject(new Error('Verification incomplete'));
  const timer = setTimeout(fail, 120000);
  let id: string | undefined;
  try {
    signal?.addEventListener('abort', fail, { once: true });
    cancel.onclick = fail;
    dialog.oncancel = fail;
    dialog.showModal();
    id = api.render(widget, {
      sitekey,
      action: CHALLENGE_ACTION,
      retry: 'never',
      callback: result.resolve,
      'error-callback': fail,
      'expired-callback': fail,
      'timeout-callback': fail,
    });
    return await result.promise;
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener('abort', fail);
    dialog.remove();
    if (id !== undefined) api.remove(id);
  }
}

export async function fetchSuggestions(path: string, init: RequestInit) {
  const headers = new Headers(init.headers);
  const storage = window.sessionStorage;
  let resume = storage.getItem(RESUME_KEY);
  if (!resume) {
    resume = crypto.randomUUID();
    storage.setItem(RESUME_KEY, resume);
  }
  headers.set(RESUME_HEADER, resume);
  const response = await fetch(path, { ...init, headers });
  const sitekey = response.headers.get(CHALLENGE_HEADER);
  if (response.status !== 401 || !sitekey) return response;
  try {
    const token = await verify(sitekey, init.signal ?? undefined);
    if (storage.getItem(RESUME_KEY) !== resume) return response;
    headers.set(CHALLENGE_HEADER, token);
  } catch (error) {
    if (init.signal?.aborted) throw error;
    return response;
  }
  return fetch(path, { ...init, headers });
}
