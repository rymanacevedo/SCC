export const JOB_SEARCH_KEY = 'scc:job-search';

let generation = 0;

/** Changes each time the tab's job-search state is cleared. */
export const jobSearchGeneration = () => generation;

/** Takes a getter because a blocked tab storage throws when read; an open rail must still close. */
export function clearJobSearch(storage: () => Storage) {
  generation += 1;
  try {
    storage().removeItem(JOB_SEARCH_KEY);
  } catch {}
}

/** Runs on every read of a tab without a User, so it does nothing unless a job search was left behind. */
export function clearOrphanedJobSearch(storage: () => Storage) {
  if (storage().getItem(JOB_SEARCH_KEY) !== null) clearJobSearch(storage);
}
