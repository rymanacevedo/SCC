export const OWNER_KEY = 'scc:owner';

export interface OwnerHold {
  owner: string;
  generation: string;
  since: number;
}

function parse(raw: string | null): OwnerHold | undefined {
  if (raw === null) return undefined;
  try {
    const value: unknown = JSON.parse(raw);
    if (!value || typeof value !== 'object') return undefined;
    const { owner, generation, since } = value as Record<string, unknown>;
    return typeof owner === 'string' &&
      typeof generation === 'string' &&
      typeof since === 'number'
      ? { owner, generation, since }
      : undefined;
  } catch {
    return undefined;
  }
}

export function createOwnerTag(
  storage: () => Storage = () => window.sessionStorage,
  now: () => number = Date.now,
  newGeneration: () => string = () => crypto.randomUUID(),
) {
  function held() {
    try {
      return parse(storage().getItem(OWNER_KEY));
    } catch {
      return undefined;
    }
  }
  return {
    held,
    read: () => held()?.owner,
    hold(owner: string) {
      try {
        storage().setItem(
          OWNER_KEY,
          JSON.stringify({ owner, generation: newGeneration(), since: now() }),
        );
        return true;
      } catch {
        return false;
      }
    },
    clear() {
      try {
        storage().removeItem(OWNER_KEY);
      } catch {}
    },
  };
}

export const ownerTag = createOwnerTag();
