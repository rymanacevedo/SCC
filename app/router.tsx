import { spaResponse } from 'remix/component';
import {
  createController,
  createRouter,
  type Middleware,
  type RouterContext,
} from 'remix/router';
import { get, route } from 'remix/routes';
import { render } from 'remix/spa';
import { PersonalInfoSchema } from '../shared/schemas/info.ts';
import { SummarySchema } from '../shared/schemas/summary.ts';
import { createBuilderController } from './builder/controller.tsx';
import { educationControllers } from './builder/education.tsx';
import { experienceControllers } from './builder/experience.tsx';
import { createFinishUpController } from './builder/finish-up.tsx';
import { skillsFormSchema } from './builder/skills.ts';
import { isNotFoundResponse, reportErrorTelemetry } from './error-reporting.ts';
import { ErrorPage, NotFoundPage } from './pages/error.tsx';
import { HomePage } from './pages/home.tsx';
import { InfoPage } from './pages/info.tsx';
import { Shell } from './pages/shell.tsx';
import { SkillsPage } from './pages/skills.tsx';
import { SummaryPage } from './pages/summary.tsx';
import {
  PERSONAL_HISTORY_VARIANTS,
  PrototypeTimelinePage,
} from './personal-history-prototype-ui.tsx';
import { createResumeController } from './resume/controller.tsx';
import { resolvePrototypeVariant } from './ui/prototype-switcher.tsx';
import { type UserStorage, userStorage } from './user.ts';

export const builderPageIds = {
  resume: 'resume',
  info: 'info',
  skills: 'skills',
  finishUp: 'finish-up',
  summary: 'summary',
  experience: 'experience',
  entry: 'experience-entry',
  hub: 'experience-summary',
  educationLevel: 'education-level',
  education: 'education',
  educationEntry: 'education-entry',
  educationHub: 'education-summary',
} as const;

const applicationErrors: Middleware = async (context, next) => {
  try {
    return await next();
  } catch (error) {
    if (context.request.signal.aborted) throw error;
    void reportErrorTelemetry(error, context.url.href);
    const notFound = isNotFoundResponse(error);
    return spaResponse.create(
      <Shell>{notFound ? <NotFoundPage /> : <ErrorPage />}</Shell>,
      { status: notFound ? 404 : 500 },
    );
  }
};

export function createAppRouter(storage: UserStorage = userStorage) {
  const router = createRouter({
    middleware: [
      applicationErrors,
      render((content) => <Shell>{content}</Shell>),
    ],
    defaultHandler({ render }) {
      return render(<NotFoundPage />, { status: 404 });
    },
  });

  const routes = route({
    home: get('/'),
    prototypeTimeline: get('/prototype/timeline'),
  });
  router.map(
    routes,
    createController(routes, {
      actions: {
        home({ render, url }) {
          return render(<HomePage url={url} />);
        },
        prototypeTimeline({ render, url }) {
          const variant = resolvePrototypeVariant(
            url,
            PERSONAL_HISTORY_VARIANTS,
          );
          return render(<PrototypeTimelinePage variant={variant} />);
        },
      },
    }),
  );

  const info = createBuilderController({
    route: builderPageIds.info,
    schema: PersonalInfoSchema,
    page: InfoPage,
    read: () => storage.read(),
    prepare: () => storage.clearDrafts(),
    write: (value) => storage.write('info', value),
    next: '/experience',
  });
  const skills = createBuilderController({
    route: builderPageIds.skills,
    schema: skillsFormSchema,
    page: SkillsPage,
    read: () => storage.read(),
    write: (value) => storage.write('skills', value),
    next: '/summary',
  });
  const finishUp = createFinishUpController(storage);
  const resume = createResumeController(storage);
  router.map(resume.routes, resume.controller);
  router.map(skills.routes, skills.controller);
  router.map(finishUp.routes, finishUp.controller);
  const summary = createBuilderController({
    route: builderPageIds.summary,
    schema: SummarySchema,
    page: SummaryPage,
    read: () => storage.read(),
    write: (value) => storage.write('summary', value),
    next: '/finish-up',
  });
  for (const item of experienceControllers(storage))
    router.map(item.routes, item.controller);
  for (const item of educationControllers(storage))
    router.map(item.routes, item.controller);
  router.map(info.routes, info.controller);
  router.map(summary.routes, summary.controller);
  return router;
}
export const router = createAppRouter();
type AppContext = RouterContext<typeof router>;
declare module 'remix' {
  interface RouterTypes {
    context: AppContext;
  }
}
