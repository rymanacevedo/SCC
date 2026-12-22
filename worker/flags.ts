import {
  FLAG_DEFAULTS,
  type FlagDefaults,
  type FlagSet,
  flagNames,
  resolveFlags,
} from '../shared/flags.ts';
import { EMAIL_CODE_ACTION } from '../shared/visitor.ts';
import { flowStubbed } from './lib/turnstile.ts';

export interface FlagsEnv {
  FLAGS: Pick<Flagship, 'getBooleanValue'>;
}

const reportedMissing = new WeakSet<object>();

export function flagsBinding(env: object): FlagsEnv['FLAGS'] {
  if (
    'FLAGS' in env &&
    typeof env.FLAGS === 'object' &&
    env.FLAGS !== null &&
    'getBooleanValue' in env.FLAGS
  ) {
    return env.FLAGS as FlagsEnv['FLAGS'];
  }
  if (!reportedMissing.has(env)) {
    reportedMissing.add(env);
    console.error({
      event: 'flags_binding_missing',
      category: 'configuration',
      detail: 'no FLAGS binding in env; every flag reads as its default',
    });
  }
  return {
    getBooleanValue: (_key, defaultValue) => Promise.resolve(defaultValue),
  };
}

export async function adminDashboardEnabled(env: object) {
  const { adminDashboard } = await readFlags(
    { FLAGS: flagsBinding(env) },
    { adminDashboard: FLAG_DEFAULTS.adminDashboard },
  );
  return adminDashboard;
}

export async function workerFlags(env: object) {
  const flags = await readFlags({ FLAGS: flagsBinding(env) }, FLAG_DEFAULTS);
  if (flowStubbed(env, EMAIL_CODE_ACTION)) flags.personalHistory = true;
  return flags;
}

export async function readFlags<D extends FlagDefaults>(
  env: FlagsEnv,
  defaults: D,
): Promise<FlagSet<D>> {
  const raw: Record<string, boolean> = {};
  const failed: Record<string, string> = {};
  await Promise.all(
    flagNames(defaults).map(async (name) => {
      try {
        raw[name] = await env.FLAGS.getBooleanValue(name, defaults[name]);
      } catch (error) {
        failed[name] = error instanceof Error ? error.message : String(error);
      }
    }),
  );
  if (Object.keys(failed).length > 0) {
    console.error({
      event: 'flags_read_failed',
      category: 'configuration',
      flags: failed,
    });
  }
  return resolveFlags(raw, defaults);
}
