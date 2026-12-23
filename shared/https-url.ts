/** The URL of an https link with no username or password; undefined for anything else. */
export function parseHttpsUrl(value: string) {
  if (!URL.canParse(value)) return undefined;
  const url = new URL(value);
  return url.protocol === 'https:' && !url.username && !url.password
    ? url
    : undefined;
}
