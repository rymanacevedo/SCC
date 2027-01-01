import { mkdir } from 'node:fs/promises';
import { resolve } from 'node:path';
import { ORIGIN, withFlowEnvironment } from '../environment.ts';

// Usage: bun e2e/bombadil/run.ts [time limit, e.g. 5m]
const timeLimit = process.argv[2] ?? '5m';
const seconds =
  Number.parseInt(timeLimit, 10) * (timeLimit.endsWith('m') ? 60 : 1);
if (!/^\d+[sm]$/.test(timeLimit)) throw new Error('Time limit is <n>s or <n>m');
const traceDirectory = resolve('.cache/bombadil');
await mkdir(traceDirectory, { recursive: true });

await withFlowEnvironment(async (flow) => {
  await flow.run(
    [
      'node_modules/.bin/bombadil',
      'browser',
      'test',
      '--headless',
      '--no-sandbox',
      '--exit-on-violation',
      '--time-limit',
      timeLimit,
      '--output-path',
      resolve(traceDirectory, 'trace.bin'),
      '--output-path-overwrite',
      ORIGIN,
      'e2e/bombadil/spec.ts',
    ],
    { ...flow.env, CHROME: flow.chromePath },
    (seconds + 120) * 1000,
  );
});
