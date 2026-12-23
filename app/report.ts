/** Sends one usage report. It carries no credentials or referrer and outlives the page. */
export async function sendReport(path: string, body: string) {
  return fetch(path, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    credentials: 'omit',
    referrerPolicy: 'no-referrer',
    body,
    keepalive: true,
    signal: AbortSignal.timeout(5000),
  });
}
