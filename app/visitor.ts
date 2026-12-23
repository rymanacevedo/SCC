import {
  CHALLENGE_ACTION,
  CHALLENGE_HEADER,
  EMAIL_CODE_ACTION,
  RESUME_HEADER,
} from '../shared/visitor.ts';

const RESUME_KEY = 'scc:suggestion-resume';
let unstoredResume: string | undefined;

function storedResume() {
  try {
    return window.sessionStorage.getItem(RESUME_KEY) || undefined;
  } catch {
    return undefined;
  }
}

const currentResume = () => storedResume() ?? unstoredResume;

function resumeIdentifier() {
  const current = currentResume();
  if (current) return current;
  const created = crypto.randomUUID();
  try {
    window.sessionStorage.setItem(RESUME_KEY, created);
  } catch {}
  unstoredResume = storedResume() === created ? undefined : created;
  return created;
}

export function clearResumeIdentifier(storage: () => Storage) {
  unstoredResume = undefined;
  try {
    storage().removeItem(RESUME_KEY);
  } catch {}
}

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

async function token(
  api: Turnstile,
  element: HTMLElement,
  { sitekey, action }: { sitekey: string; action: string },
  signal: AbortSignal | undefined,
  cancelled: (fail: () => void) => void = () => {},
) {
  const result = Promise.withResolvers<string>();
  const fail = () => result.reject(new Error('Verification incomplete'));
  const timer = setTimeout(fail, 120000);
  let id: string | undefined;
  try {
    signal?.addEventListener('abort', fail, { once: true });
    cancelled(fail);
    id = api.render(element, {
      sitekey,
      action,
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
    if (id !== undefined) api.remove(id);
  }
}

interface VerificationCopy {
  title: string;
  skip: string;
}

async function verify(
  sitekey: string,
  { title, skip }: VerificationCopy,
  signal?: AbortSignal,
) {
  const api = await loadTurnstile();
  signal?.throwIfAborted();
  const dialog = document.createElement('dialog');
  dialog.className = 'm-auto rounded-lg p-4 shadow-lg';
  dialog.setAttribute('aria-label', title);
  const widget = document.createElement('div');
  const cancel = document.createElement('button');
  cancel.type = 'button';
  cancel.className = 'mt-3 underline';
  cancel.textContent = skip;
  dialog.append(title, widget, cancel);
  document.body.append(dialog);
  try {
    return await token(
      api,
      widget,
      { sitekey, action: CHALLENGE_ACTION },
      signal,
      (fail) => {
        cancel.onclick = fail;
        dialog.oncancel = fail;
        dialog.showModal();
      },
    );
  } finally {
    dialog.remove();
  }
}

async function verifyInline(
  sitekey: string,
  slot: HTMLElement,
  signal?: AbortSignal,
) {
  const api = await loadTurnstile();
  signal?.throwIfAborted();
  const widget = document.createElement('div');
  slot.append(widget);
  try {
    return await token(
      api,
      widget,
      { sitekey, action: EMAIL_CODE_ACTION },
      signal,
    );
  } finally {
    widget.remove();
  }
}

export function emailCodeFetch(slot: () => HTMLElement | undefined) {
  return async (path: string, init: RequestInit) => {
    const response = await fetch(path, init);
    const sitekey = response.headers.get(CHALLENGE_HEADER);
    const element = slot();
    if (response.status !== 401 || !sitekey || !element) return response;
    const headers = new Headers(init.headers);
    try {
      headers.set(
        CHALLENGE_HEADER,
        await verifyInline(sitekey, element, init.signal ?? undefined),
      );
    } catch (error) {
      if (init.signal?.aborted) throw error;
      return response;
    }
    return fetch(path, { ...init, headers });
  };
}

async function verifiedFetch(
  copy: VerificationCopy,
  path: string,
  init: RequestInit,
) {
  const headers = new Headers(init.headers);
  const resume = resumeIdentifier();
  headers.set(RESUME_HEADER, resume);
  const response = await fetch(path, { ...init, headers });
  const sitekey = response.headers.get(CHALLENGE_HEADER);
  if (response.status !== 401 || !sitekey) return response;
  try {
    const token = await verify(sitekey, copy, init.signal ?? undefined);
    if (currentResume() !== resume) return response;
    headers.set(CHALLENGE_HEADER, token);
  } catch (error) {
    if (init.signal?.aborted) throw error;
    return response;
  }
  return fetch(path, { ...init, headers });
}

export const fetchSuggestions = (path: string, init: RequestInit) =>
  verifiedFetch(
    { title: 'Verify to get suggestions', skip: 'Skip suggestions' },
    path,
    init,
  );

export const fetchJobSearch = (path: string, init: RequestInit) =>
  verifiedFetch(
    { title: 'Verify to search for jobs', skip: 'Cancel search' },
    path,
    init,
  );

export const fetchRoleIdeas = (path: string, init: RequestInit) =>
  verifiedFetch(
    { title: 'Verify to get role ideas', skip: 'Skip role ideas' },
    path,
    init,
  );
