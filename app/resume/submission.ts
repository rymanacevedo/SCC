import {
  type ExportReport,
  isValidDurationMinutes,
} from '../../shared/exports.ts';
import { hmacHex } from '../../shared/hash.ts';
import { EXPORT_PATH } from '../../shared/routes.ts';
import { flags } from '../flags.ts';
import { syncStorage } from '../timeline/sync-state.ts';
import type { Outline } from './outline.ts';

const GUEST_KEY = 'scc:guest-export-key';
function guestSecret() {
  const storage = window.sessionStorage;
  let key = storage.getItem(GUEST_KEY);
  if (!key) {
    key = crypto.randomUUID();
    storage.setItem(GUEST_KEY, key);
  }
  return key;
}

// Use only the text and structure the renderers see. Local ids, hidden fields,
// file metadata and the requested format do not define a different version.
export async function exportReport(
  outline: Outline,
  format: ExportReport['format'],
  secret: string,
  durationMinutes?: number,
): Promise<ExportReport> {
  const groups = Object.groupBy(outline, (block) => block.section);
  const pairs = await Promise.all(
    Object.entries(groups).map(async ([name, blocks]) => [
      name,
      await hmacHex(
        secret,
        'export-section:' +
          name +
          ':' +
          JSON.stringify(blocks?.map(({ kind, text }) => [kind, text])),
      ),
    ]),
  );
  return {
    format,
    visitor: await hmacHex(secret, 'export-visitor'),
    sections: Object.fromEntries(pairs),
    ...(isValidDurationMinutes(durationMinutes) ? { durationMinutes } : {}),
  };
}

export async function reportExport(
  outline: Outline,
  format: ExportReport['format'],
  durationMinutes?: number,
) {
  try {
    const owner = syncStorage.signedIn() && syncStorage.owner();
    if (!flags.current().adminDashboard && !(await flags.load()).adminDashboard)
      return;
    const body = JSON.stringify(
      await exportReport(
        outline,
        format,
        owner || guestSecret(),
        durationMinutes,
      ),
    );
    for (let attempt = 0; attempt < 2; attempt++) {
      try {
        const response = await fetch(EXPORT_PATH, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          credentials: 'omit',
          referrerPolicy: 'no-referrer',
          body,
          keepalive: true,
          signal: AbortSignal.timeout(5000),
        });
        if (response.status < 500) return;
      } catch {
        /* A retry uses the exact same report. */
      }
    }
  } catch {
    /* Analytics must never prevent a local Export. */
  }
}
