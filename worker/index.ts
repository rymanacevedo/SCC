// oxlint-disable-next-line @typescript-eslint/triple-slash-reference -- bun lint 1.5.0 ignores --tsconfig so worker entry loads generated Worker types directly
/// <reference path="../worker-configuration.d.ts" />
import { env, waitUntil } from 'cloudflare:workers';
import { createApiRouter } from './router.ts';
import { createWorker } from './worker.ts';
export { AdminDashboard } from './admin-dashboard.ts';
export { EmailSuppression } from './email-suppression.ts';
export { ErrorDedup } from './error-dedup.ts';
export { RequestBudget } from './request-budget.ts';
export { ResumeTimeline } from './resume-timeline.ts';

let cachedEnv: Env | undefined;
let worker: ReturnType<typeof createWorker> | undefined;
export default {
  fetch(request: Request) {
    if (!worker || cachedEnv !== env) {
      cachedEnv = env;
      worker = createWorker(createApiRouter(env, { waitUntil }));
    }
    return worker.fetch(request);
  },
} satisfies ExportedHandler<Env>;
