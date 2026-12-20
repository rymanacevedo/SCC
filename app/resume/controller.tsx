import { redirect } from 'remix/response/redirect';
import { createController } from 'remix/router';
import { get, route } from 'remix/routes';
import { SAVE_ERROR } from '../builder/controller.tsx';
import { ResumePage } from '../pages/resume.tsx';
import type { UserStorage } from '../user.ts';
import { createOutline } from './outline.ts';

export function createResumeController(storage: UserStorage) {
  const routes = route({ index: get('/resume') });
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
    },
  });
  return { routes, controller };
}
