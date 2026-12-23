import { createController } from 'remix/router';
import { get, route } from 'remix/routes';
import { SAVE_ERROR } from '../builder/controller.tsx';
import { flags } from '../flags.ts';
import { NotFoundPage } from '../pages/error.tsx';
import type { UserStorage } from '../user.ts';
import { JOBS_PAGE } from './paths.ts';

export function createJobsController(storage: UserStorage) {
  const routes = route({ index: get(JOBS_PAGE) });
  const controller = createController(routes, {
    actions: {
      async index({ render }) {
        if (!(await flags.load()).jobSearchDemo)
          return render(<NotFoundPage />, { status: 404 });
        const { JobsPage } = await import('../pages/jobs.tsx');
        const stored = storage.read();
        return stored.ok
          ? render(<JobsPage user={stored.value.user} />)
          : render(<JobsPage user={{}} error={SAVE_ERROR} />, { status: 500 });
      },
    },
  });
  return { routes, controller };
}
