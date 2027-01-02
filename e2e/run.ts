import { ORIGIN, STUB, withFlowEnvironment } from './environment.ts';

await withFlowEnvironment(async (flow) => {
  await flow.run(
    [
      'bun',
      'test',
      './e2e/journey.e2e.ts',
      './e2e/history.e2e.ts',
      './e2e/timeline.e2e.ts',
      './e2e/job-search.e2e.ts',
      './e2e/save-dock.e2e.ts',
    ],
    {
      ...flow.env,
      SCC_E2E_ORIGIN: ORIGIN,
      SCC_E2E_CHROME: flow.chromePath,
      SCC_E2E_DOWNLOADS: flow.downloadsDirectory,
      SCC_E2E_STUB: STUB,
      SCC_E2E_WEBHOOK_SECRET: flow.webhookSecret,
      SCC_E2E_RESEND_COOLDOWN_SECONDS: flow.resendCooldownSeconds,
    },
    300_000,
  );
});
