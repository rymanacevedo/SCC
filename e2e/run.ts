import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { Browser, install } from '@puppeteer/browsers';
import pin from './browser.json' with { type: 'json' };

const children: ReturnType<typeof Bun.spawn>[] = [];
const varsPath = resolve('.dev.vars');
const previousVars = (await Bun.file(varsPath).exists())
  ? await readFile(varsPath)
  : undefined;
const downloadsDirectory = await mkdtemp(join(tmpdir(), 'scc-flow-'));
const stateDirectory = await mkdtemp(join(tmpdir(), 'scc-flow-state-'));
const STUB = 'http://127.0.0.1:8788';
const secret = () =>
  Buffer.from(crypto.getRandomValues(new Uint8Array(32))).toString('base64');
const webhookSecret = `whsec_${secret()}`;
const RESEND_COOLDOWN_SECONDS = '2';
const env: Record<string, string | undefined> = {
  ...process.env,
  CLOUDFLARE_CF_FETCH_PATH: resolve('e2e/cf-us.json'),
  SCC_E2E_STATE: stateDirectory,
};
function spawn(command: string[], childEnv = env) {
  const child = Bun.spawn(command, {
    env: childEnv,
    stdout: 'inherit',
    stderr: 'inherit',
  });
  children.push(child);
  return child;
}

async function run(command: string[], childEnv = env, timeoutMs = 120_000) {
  const child = spawn(command, childEnv);
  const timeout = setTimeout(() => child.kill(), timeoutMs);
  const code = await child.exited;
  clearTimeout(timeout);
  if (code) throw new Error(`${command.join(' ')} exited ${code}`);
}
async function ready(url: string, child: ReturnType<typeof Bun.spawn>) {
  for (let attempt = 0; attempt < 200; attempt++) {
    if (child.exitCode !== null)
      throw new Error(`Server exited before ${url} was ready`);
    try {
      if ((await fetch(url)).ok) return;
    } catch {}
    await Bun.sleep(100);
  }
  throw new Error(`Timed out waiting for ${url}`);
}
try {
  for (const url of ['http://localhost:5199', `${STUB}/health`]) {
    let occupied = false;
    try {
      await fetch(url);
      occupied = true;
    } catch {}
    if (occupied) throw new Error(`Local port already in use: ${url}`);
  }
  await writeFile(
    varsPath,
    [
      'OPENAI_API_KEY=flow-stub',
      `OPENAI_BASE_URL=${STUB}/v1`,
      'GITHUB_TOKEN=flow-stub',
      'RESEND_API_KEY=flow-stub',
      `RESEND_BASE_URL=${STUB}`,
      `RESEND_COOLDOWN_SECONDS=${RESEND_COOLDOWN_SECONDS}`,
      'USAJOBS_API_KEY=flow-stub',
      'USAJOBS_USER_AGENT=flow-stub',
      `USAJOBS_BASE_URL=${STUB}`,
      'JSEARCH_API_KEY=flow-stub',
      `JSEARCH_BASE_URL=${STUB}`,
      'JOOBLE_API_KEY=flow-stub',
      `JOOBLE_BASE_URL=${STUB}`,
      `EMAIL_HASH_PEPPER=${secret()}`,
      `RESEND_WEBHOOK_SECRET=${webhookSecret}`,
      '',
    ].join('\n'),
  );
  await run(['bun', 'run', 'build']);
  const chrome = await install({
    browser: Browser.CHROME,
    buildId: pin.buildId,
    cacheDir: resolve('.cache/scc-chrome'),
  });
  const stub = spawn(['bun', 'e2e/openai-stub.ts'], { ...env, PORT: '8788' });
  await ready(`${STUB}/health`, stub);
  const preview = spawn([
    'node',
    'node_modules/vite/bin/vite.js',
    'preview',
    '--port',
    '5199',
  ]);
  await ready('http://localhost:5199', preview);
  await run(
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
      ...env,
      SCC_E2E_ORIGIN: 'http://localhost:5199',
      SCC_E2E_CHROME: chrome.executablePath,
      SCC_E2E_DOWNLOADS: downloadsDirectory,
      SCC_E2E_STUB: STUB,
      SCC_E2E_WEBHOOK_SECRET: webhookSecret,
      SCC_E2E_RESEND_COOLDOWN_SECONDS: RESEND_COOLDOWN_SECONDS,
    },
    300_000,
  );
} finally {
  for (const child of children.reverse()) {
    if (child.exitCode === null) child.kill();
    await child.exited;
  }
  if (previousVars) await writeFile(varsPath, previousVars);
  else await rm(varsPath, { force: true });
  await rm(downloadsDirectory, { recursive: true, force: true });
  await rm(stateDirectory, { recursive: true, force: true });
}
