import { run } from 'remix/spa';
import { installErrorReporting } from './error-runtime.tsx';
import { flags } from './flags.ts';
import './app.css';
import { completionTimer } from './resume/completion-timer.ts';
import { builderPageIds, router } from './router.tsx';
import { guardInitialUrl } from './steps.ts';
import { cleanTabRefresh } from './timeline/clean-tab-refresh.ts';
import { formEdits } from './timeline/local-work.ts';
import { HOME_PAGE, ownerSession } from './timeline/owner-session.ts';
import { syncRunner } from './timeline/sync-runner.ts';
import { userStorage } from './user.ts';

function start() {
  void flags.load();
  if (ownerSession.start().expired && location.pathname !== '/admin')
    window.history.replaceState(window.history.state, '', HOME_PAGE);
  const stored = userStorage.read();
  if (stored.ok) {
    const target = guardInitialUrl(
      new URL(window.location.href),
      stored.value.user,
      stored.value.drafts,
      Object.values(builderPageIds),
    );
    if (target) window.history.replaceState(window.history.state, '', target);
  }

  formEdits.start();
  completionTimer.start();
  syncRunner.start();
  cleanTabRefresh.start();
  const app = run(router, { fallback: <p role="status">Loading…</p> });
  installErrorReporting(app);
}

void (
  globalThis.scheduler?.yield?.() ??
  new Promise((resolve) => setTimeout(resolve))
).then(start);
