// Stream control media: uploads wait in a private Storage bucket until the
// relay saves them into the streamer's media folder, then the Storage copy is
// deleted. See supabase/migrations/20261207150000_stream_control_media.sql and
// 20261207210000_stream_control_media_local.sql.

import { randomBytes } from 'node:crypto';
import { MEDIA_TYPES, mediaFileName, type ControlMedia } from './stream-control-shared';

export const MEDIA_BUCKET = 'stream-control-media';

/** How long an upload may sit unconfirmed before cleanup removes it. */
export const PENDING_MEDIA_MAX_AGE_MS = 24 * 60 * 60 * 1000;

/** How long the relay's download link for an upload lasts. */
export const MEDIA_DOWNLOAD_URL_TTL_S = 15 * 60;

export const MEDIA_COLUMNS = 'id, name, kind, bytes, uploaded_by_login, created_at, delivered_at';

/** Not used any more (media used to be shown through a keyed web page), but
 *  the column is still required. */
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
  delivered_at?: string | null;
}): ControlMedia {
  return {
    id: row.id,
    name: row.name,
    kind: row.kind === 'video' ? 'video' : 'image',
    bytes: row.bytes,
    uploadedBy: row.uploaded_by_login,
    createdAt: row.created_at,
    onPc: !!row.delivered_at,
  };
}

/** A name fit to show: one line, trimmed, within the cap. */
export function cleanMediaName(raw: unknown, max: number): string | null {
  if (typeof raw !== 'string') return null;
  const name = raw.replace(/[\u0000-\u001f\u007f]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, max);
  return name || null;
}

/** An upload's file extension, from its type. */
export function mediaExt(row: { mime: string; storage_path: string }): string {
  return MEDIA_TYPES[row.mime]?.ext ?? row.storage_path.slice(row.storage_path.lastIndexOf('.') + 1);
}

/** An upload's name in the streamer's media folder. */
export function localMediaFileName(row: { id: string; mime: string; storage_path: string }): string {
  return mediaFileName(row.id, mediaExt(row));
}
