export function retryAfterMs(retryAfter: string | undefined, now: number) {
  const value = retryAfter?.trim() ?? '';
  if (/^\d+$/.test(value)) return Number(value) * 1_000;
  if (!/[A-Za-z]/.test(value)) return undefined;
  const until = Date.parse(value);
  return Number.isFinite(until) ? Math.max(until - now, 0) : undefined;
}
