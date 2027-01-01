import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { Browser, install } from '@puppeteer/browsers';
import pin from './browser.json' with { type: 'json' };

export const ORIGIN = 'http://localhost:5199';
export const STUB = 'http://127.0.0.1:8788';
const RESEND_COOLDOWN_SECONDS = '2';
const GITHUB_PLACEHOLDER_REPO = 'flow-stub/flow-stub';

export type FlowEnvironment = {
  /** Environment for commands run against the preview. */
  env: Record<string, string | undefined>;
  chromePath: string;
  downloadsDirectory: string;
  webhookSecret: string;
  resendCooldownSeconds: string;
  run(
    command: string[],
    childEnv?: Record<string, string | undefined>,
    timeoutMs?: number,
  ): Promise<void>;
};

/**
 * Builds the app, installs the pinned Chrome for Testing, starts the loopback
 * stub and the Vite preview at ORIGIN, runs `body`, then stops every child and
 * restores `.dev.vars` and the temporary directories.
 */
export async function withFlowEnvironment(
  body: (environment: FlowEnvironment) => Promise<void>,
) {
  const children: ReturnType<typeof Bun.spawn>[] = [];
  const varsPath = resolve('.dev.vars');
  const previousVars = (await Bun.file(varsPath).exists())
    ? await readFile(varsPath)
    : undefined;
  const downloadsDirectory = await mkdtemp(join(tmpdir(), 'scc-flow-'));
  const stateDirectory = await mkdtemp(join(tmpdir(), 'scc-flow-state-'));
  const secret = () =>
    Buffer.from(crypto.getRandomValues(new Uint8Array(32))).toString('base64');
  const webhookSecret = `whsec_${secret()}`;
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
    for (const url of [ORIGIN, `${STUB}/health`]) {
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
        // The sandbox proxy swaps the placeholder token for a real GitHub App
        // token, so name a repository that token has no grant on: issue
        // reports from a flow run then fail with 404 instead of filing issues.
        `GITHUB_REPO=${GITHUB_PLACEHOLDER_REPO}`,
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
    await ready(ORIGIN, preview);
    await body({
      env,
      chromePath: chrome.executablePath,
      downloadsDirectory,
      webhookSecret,
      resendCooldownSeconds: RESEND_COOLDOWN_SECONDS,
      run,
    });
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
}
