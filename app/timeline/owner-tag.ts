export const OWNER_KEY = 'scc:owner';

export function createOwnerTag(
  storage: () => Storage = () => window.sessionStorage,
) {
  return {
    read() {
      try {
        return storage().getItem(OWNER_KEY) ?? undefined;
      } catch {
        return undefined;
      }
    },
    hold(owner: string) {
      try {
        storage().setItem(OWNER_KEY, owner);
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
