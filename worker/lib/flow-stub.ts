import { trimTrailingSlashes } from '../../shared/text.ts';
import type { EnvSchema } from './environment.ts';

const FLOW_STUB = 'http://127.0.0.1:8788';
const FLOW_STUB_KEY = 'flow-stub';

type Env = Partial<EnvSchema>;

const isStubbed = (baseUrl: string | undefined, key: string | undefined) =>
  baseUrl !== undefined &&
  trimTrailingSlashes(baseUrl) === FLOW_STUB &&
  key === FLOW_STUB_KEY;

export const modelStubbed = (env: Env) =>
  env.OPENAI_BASE_URL === `${FLOW_STUB}/v1` &&
  env.OPENAI_API_KEY === FLOW_STUB_KEY;

export const emailStubbed = (env: Env) =>
  modelStubbed(env) && isStubbed(env.RESEND_BASE_URL, env.RESEND_API_KEY);

export const jobSearchStubbed = (env: Env) =>
  modelStubbed(env) &&
  isStubbed(env.USAJOBS_BASE_URL, env.USAJOBS_API_KEY) &&
  isStubbed(env.JSEARCH_BASE_URL, env.JSEARCH_API_KEY) &&
  isStubbed(env.JOOBLE_BASE_URL, env.JOOBLE_API_KEY);
