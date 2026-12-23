import { readBoundedText } from '../../shared/boundedText.ts';
import { jobFunnelEventSchema } from '../../shared/job-funnel.ts';
import { JOB_SEARCH_REQUEST_SIZE } from '../../shared/schemas/jobs.ts';
import { ROLE_IDEAS_REQUEST_SIZE } from '../../shared/schemas/role-ideas.ts';
import { SAVE_REQUEST_SIZE } from '../../shared/schemas/timeline.ts';

const MAX_JSON_BYTES_PER_CODE_UNIT = 6;
const JSON_STRUCTURE_BYTES = 1024;

export function jsonBodyLimit(maxStringLength: number) {
  return maxStringLength * MAX_JSON_BYTES_PER_CODE_UNIT + JSON_STRUCTURE_BYTES;
}

const sizedBodyLimit = (size: {
  stringLength: number;
  structureBytes: number;
}) => jsonBodyLimit(size.stringLength) + size.structureBytes;

export const saveRequestBodyLimit = sizedBodyLimit(SAVE_REQUEST_SIZE);
export const jobSearchBodyLimit = sizedBodyLimit(JOB_SEARCH_REQUEST_SIZE);
export const roleIdeasBodyLimit = sizedBodyLimit(ROLE_IDEAS_REQUEST_SIZE);

const longestValue = (values: Iterable<unknown> = []) =>
  Math.max(0, ...Array.from(values, (value) => String(value).length));

export const jobFunnelBodyLimit = jsonBodyLimit(
  Math.max(
    ...jobFunnelEventSchema.def.options.map(({ def }) =>
      Object.values(def.shape).reduce(
        (length, field) => length + longestValue(field._zod.values),
        0,
      ),
    ),
  ),
);

export type BoundedJson =
  | { ok: true; value: unknown }
  | { ok: false; reason: 'too_large' };

export type BoundedBody =
  | { ok: true; text: string }
  | { ok: false; reason: 'too_large' };

export async function readBoundedBody(
  message: Request | Response,
  maxBytes: number,
  signal?: AbortSignal,
): Promise<BoundedBody> {
  const declared = Number(message.headers.get('Content-Length'));
  if (declared > maxBytes) {
    await message.body?.cancel();
    return { ok: false, reason: 'too_large' };
  }
  const { text, truncated } = await readBoundedText(
    message.body,
    maxBytes,
    signal,
  );
  if (truncated) return { ok: false, reason: 'too_large' };
  return { ok: true, text };
}

export async function readBoundedJson(
  message: Request | Response,
  maxBytes: number,
  signal?: AbortSignal,
): Promise<BoundedJson> {
  const body = await readBoundedBody(message, maxBytes, signal);
  return body.ok ? { ok: true, value: JSON.parse(body.text) } : body;
}
