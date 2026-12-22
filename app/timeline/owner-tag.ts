import { SESSION_IDLE_MS } from '../../shared/schemas/timeline.ts';

export const OWNER_KEY = 'scc:owner';

export interface OwnerHold {
  owner: string;
  generation: string;
  since: number;
  idleDeadline: number;
}

function parse(raw: string | null): OwnerHold | undefined {
  if (raw === null) return undefined;
  try {
    const value: unknown = JSON.parse(raw);
    if (!value || typeof value !== 'object') return undefined;
    const { owner, generation, since, idleDeadline } = value as Record<
      string,
      unknown
    >;
    return typeof owner === 'string' &&
      typeof generation === 'string' &&
      typeof since === 'number' &&
      typeof idleDeadline === 'number'
      ? { owner, generation, since, idleDeadline }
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
  function write(hold: OwnerHold) {
    try {
      storage().setItem(OWNER_KEY, JSON.stringify(hold));
      return true;
    } catch {
      return false;
    }
  }
  return {
    held,
    read: () => held()?.owner,
    hold(owner: string) {
      const since = now();
      return write({
        owner,
        generation: newGeneration(),
        since,
        idleDeadline: since + SESSION_IDLE_MS,
      });
    },
    keepActive(idleDeadline: number) {
      const current = held();
      return current ? write({ ...current, idleDeadline }) : false;
    },
    clear() {
      try {
        storage().removeItem(OWNER_KEY);
      } catch {}
    },
  };
}

export const ownerTag = createOwnerTag();
