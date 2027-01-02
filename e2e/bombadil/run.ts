import { chmod, mkdir, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { ORIGIN, withFlowEnvironment } from '../environment.ts';

const timeLimit = process.argv[2] ?? '5m';
const seconds =
  Number.parseInt(timeLimit, 10) * (timeLimit.endsWith('m') ? 60 : 1);
if (!/^\d+[sm]$/.test(timeLimit)) throw new Error('Time limit is <n>s or <n>m');
const traceDirectory = resolve('.cache/bombadil');
await mkdir(traceDirectory, { recursive: true });

const OFFLINE_CHROME_FLAGS = [
  '--proxy-server=http://127.0.0.1:9',
  '--proxy-bypass-list=localhost;127.0.0.1',
  '--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE localhost, EXCLUDE 127.0.0.1',
];

process.env.SCC_STUB_MODEL_FAILURES = '1';

await withFlowEnvironment(async (flow) => {
  const chrome = resolve(traceDirectory, 'chrome');
  await writeFile(
    chrome,
    `#!/bin/sh\nexec "$SCC_CHROME_BIN" ${OFFLINE_CHROME_FLAGS.map((flag) => `'${flag}'`).join(' ')} "$@"\n`,
  );
  await chmod(chrome, 0o755);
  await flow.run(
    [
      'node_modules/.bin/bombadil',
      'browser',
      'test',
      '--headless',
      '--exit-on-violation',
      '--time-limit',
      timeLimit,
      '--output-path',
      resolve(traceDirectory, 'trace.bin'),
      '--output-path-overwrite',
      ORIGIN,
      'e2e/bombadil/spec.ts',
    ],
    { ...flow.env, CHROME: chrome, SCC_CHROME_BIN: flow.chromePath },
    (seconds + 120) * 1000,
  );
});
