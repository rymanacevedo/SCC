import { redirect } from 'remix/response/redirect';
import { createController } from 'remix/router';
import { get, route } from 'remix/routes';
import { SAVE_ERROR } from '../builder/controller.tsx';
import { ResumePage } from '../pages/resume.tsx';
import { resolvePrototypeVariant } from '../ui/prototype-switcher.tsx';
import type { UserStorage } from '../user.ts';
import { SAMPLE_PROTOTYPE_USER } from './job-research-prototype-data.ts';
import { jobResearchPrototypeVariants } from './job-research-prototype-variants.tsx';
import { createOutline } from './outline.ts';

export function createResumeController(storage: UserStorage) {
  const routes = route({ index: get('/resume') });
  const controller = createController(routes, {
    actions: {
      index({ render, url }) {
        const stored = storage.read();
        if (!stored.ok)
          return render(<ResumePage outline={[]} error={SAVE_ERROR} />, {
            status: 500,
          });
        const isDevPrototype = Boolean(import.meta.env?.DEV);
        const hasUser = Object.keys(stored.value.user).length > 0;
        if (!hasUser && !isDevPrototype) return redirect('/', 303);

        const user = hasUser ? stored.value.user : SAMPLE_PROTOTYPE_USER;
        const variant = isDevPrototype
          ? resolvePrototypeVariant(url, jobResearchPrototypeVariants)
          : undefined;
        return render(
          <ResumePage
            outline={createOutline(user)}
            user={user}
            usingSampleUser={!hasUser}
            variant={variant}
          />,
        );
      },
    },
  });
  return { routes, controller };
}
