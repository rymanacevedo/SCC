import { redirect } from 'remix/response/redirect';
import { createController } from 'remix/router';
import { get, route } from 'remix/routes';
import { SAVE_ERROR } from '../builder/controller.tsx';
import { jobSearchEnabled } from '../flags.ts';
import { NotFoundPage } from '../pages/error.tsx';
import { ResumePage } from '../pages/resume.tsx';
import type { UserStorage } from '../user.ts';
import { createOutline } from './outline.ts';

export function createResumeController(storage: UserStorage) {
  const routes = route({ index: get('/resume'), jobs: get('/jobs') });
  const controller = createController(routes, {
    actions: {
      index({ render }) {
        const stored = storage.read();
        if (!stored.ok)
          return render(<ResumePage outline={[]} error={SAVE_ERROR} />, {
            status: 500,
          });
        if (!Object.keys(stored.value.user).length) return redirect('/', 303);
        return render(
          <ResumePage
            outline={createOutline(stored.value.user)}
            user={stored.value.user}
          />,
        );
      },
      async jobs({ render }) {
        if (!(await jobSearchEnabled()))
          return render(<NotFoundPage />, { status: 404 });
        const stored = storage.read();
        if (!stored.ok)
          return render(<ResumePage outline={[]} error={SAVE_ERROR} />, {
            status: 500,
          });
        const [{ VariantA }, { SAMPLE_PROTOTYPE_USER }] = await Promise.all([
          import('./job-research-prototype-variants.tsx'),
          import('./job-research-prototype-data.ts'),
        ]);
        const usingSampleUser = !Object.keys(stored.value.user).length;
        const user = usingSampleUser
          ? SAMPLE_PROTOTYPE_USER
          : stored.value.user;
        return render(
          <ResumePage
            outline={createOutline(user)}
            workbench={{ component: VariantA, user, usingSampleUser }}
          />,
        );
      },
    },
  });
  return { routes, controller };
}
