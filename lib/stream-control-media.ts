// Stream control media: uploads kept in a private Storage bucket and shown on
// stream through the /sc/<id> page. See
// supabase/migrations/20261207150000_stream_control_media.sql.

import { randomBytes } from 'node:crypto';
import type { ControlMedia } from './stream-control-shared';

export const MEDIA_BUCKET = 'stream-control-media';

/** How long an upload may sit unconfirmed before cleanup removes it. */
export const PENDING_MEDIA_MAX_AGE_MS = 24 * 60 * 60 * 1000;

/** How long the signed file URL handed to a media page lasts. The page asks
 *  for a fresh one each time the browser source loads it, which with
 *  "restart when shown" is every time it's shown. */
export const MEDIA_FILE_URL_TTL_S = 6 * 60 * 60;

export const MEDIA_COLUMNS = 'id, name, kind, bytes, uploaded_by_login, created_at';

export function newMediaKey(): string {
  return randomBytes(24).toString('base64url');
}

export function toControlMedia(row: {
  id: string;
  name: string;
  kind: string;
  bytes: number | null;
  uploaded_by_login: string;
  created_at: string;
}): ControlMedia {
  return {
    id: row.id,
    name: row.name,
    kind: row.kind === 'video' ? 'video' : 'image',
    bytes: row.bytes,
    uploadedBy: row.uploaded_by_login,
    createdAt: row.created_at,
  };
}

/** A name fit to show: one line, trimmed, within the cap. */
export function cleanMediaName(raw: unknown, max: number): string | null {
  if (typeof raw !== 'string') return null;
  const name = raw.replace(/[\u0000-\u001f\u007f]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, max);
  return name || null;
}
