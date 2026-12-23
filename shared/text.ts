export function truncateText(value: string, maxLength: number) {
  if (value.length <= maxLength) return value;
  const lastKept = value.charCodeAt(maxLength - 1);
  const end =
    lastKept >= 0xd800 && lastKept <= 0xdbff ? maxLength - 1 : maxLength;
  return value.slice(0, Math.max(end, 0));
}

export const collapseWhitespace = (text: string) =>
  text.replace(/\s+/g, ' ').trim();

export const trimTrailingSlashes = (value: string) => value.replace(/\/+$/, '');

export function textsIn(value: unknown): string[] {
  if (typeof value === 'string') return [value];
  return typeof value === 'object' && value !== null
    ? Object.values(value).flatMap(textsIn)
    : [];
}
