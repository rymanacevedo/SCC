import { readBoundedText } from '../../shared/boundedText.ts';
import { SAVE_REQUEST_SIZE } from '../../shared/schemas/timeline.ts';

const MAX_JSON_BYTES_PER_CODE_UNIT = 6;
const JSON_STRUCTURE_BYTES = 1024;

export function jsonBodyLimit(maxStringLength: number) {
  return maxStringLength * MAX_JSON_BYTES_PER_CODE_UNIT + JSON_STRUCTURE_BYTES;
}

// Derived from the shared User caps, so a Resume the Builder accepts is never
// refused as too large (ADR-0004).
export const saveRequestBodyLimit =
  jsonBodyLimit(SAVE_REQUEST_SIZE.stringLength) +
  SAVE_REQUEST_SIZE.structureBytes;

export type BoundedJson =
  | { ok: true; value: unknown }
  | { ok: false; reason: 'too_large' };

export type BoundedBody =
  | { ok: true; text: string }
  | { ok: false; reason: 'too_large' };

// The raw request body, read no further than the Body limit.
export async function readBoundedBody(
  request: Request,
  maxBytes: number,
): Promise<BoundedBody> {
  const declared = Number(request.headers.get('Content-Length'));
  if (declared > maxBytes) {
    await request.body?.cancel();
    return { ok: false, reason: 'too_large' };
  }
  const { text, truncated } = await readBoundedText(request.body, maxBytes);
  if (truncated) return { ok: false, reason: 'too_large' };
  return { ok: true, text };
}

export async function readBoundedJson(
  request: Request,
  maxBytes: number,
): Promise<BoundedJson> {
  const body = await readBoundedBody(request, maxBytes);
  return body.ok ? { ok: true, value: JSON.parse(body.text) } : body;
}
