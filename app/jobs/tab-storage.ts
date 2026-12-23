/** Separate from the record's schema, so clearing the User needs none of the Split Workbench. */
export const JOB_SEARCH_KEY = 'scc:job-search';

let generation = 0;

/** Changes each time the tab's job-search state is cleared. */
export const jobSearchGeneration = () => generation;

export function clearJobSearch(storage: Storage) {
  generation += 1;
  try {
    storage.removeItem(JOB_SEARCH_KEY);
  } catch {}
}
