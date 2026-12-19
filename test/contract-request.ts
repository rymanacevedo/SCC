import {
  claimEntry,
  confirmOpenEntry,
  type DedupEntry,
  type ErrorDedupNamespace,
  releaseEntry,
} from '../worker/lib/error-dedup.ts';

export function contractRequest(
  path: string,
  body: unknown = { prompt: '<job>Software Developer</job>' },
  { country = 'US', ...init }: RequestInit & { country?: string | null } = {},
) {
  const method = init.method ?? 'POST';
  const headers = new Headers(init.headers);
  if (!headers.has('Content-Type'))
    headers.set('Content-Type', 'application/json');
  const request = new Request(`https://scc.example${path}`, {
    ...init,
    method,
    headers,
    ...(method === 'GET' || method === 'HEAD'
      ? {}
      : { body: init.body ?? JSON.stringify(body) }),
  });
  if (country !== null)
    Object.defineProperty(request, 'cf', { value: { country } });
  return request;
}

export const unlimitedBudget = {
  getByName: () => ({ reserve: async () => ({ allowed: true }) }),
};

export function createMemoryErrorDedup(
  clock: () => number = () => Date.now(),
): ErrorDedupNamespace & { clear: () => void; keys: () => string[] } {
  const stores = new Map<string, Map<string, DedupEntry>>();
  const storageFor = (name: string) => {
    let entries = stores.get(name);
    if (!entries) {
      entries = new Map<string, DedupEntry>();
      stores.set(name, entries);
    }
    return {
      get: (key: string) => entries.get(key),
      put: (key: string, value: DedupEntry) => {
        entries.set(key, value);
      },
      delete: (key: string) => entries.delete(key),
    };
  };
  return {
    getByName: (name: string) => {
      const storage = storageFor(name);
      return {
        claim: async () => claimEntry(storage, clock()),
        confirmOpen: async (claimToken, issueNumber) => {
          confirmOpenEntry(storage, claimToken, issueNumber, clock());
        },
        release: async (claimToken, options) => {
          releaseEntry(storage, claimToken, options);
        },
      };
    },
    clear: () => {
      stores.clear();
    },
    keys: () => [...stores.keys()],
  };
}
