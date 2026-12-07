// Stream control media: uploads kept in a private Storage bucket and shown on
// stream through the /sc/<id> page. See
// supabase/migrations/20261207150000_stream_control_media.sql.

import { randomBytes, timingSafeEqual } from 'node:crypto';
import { isUuid, type ControlMedia } from './stream-control-shared';
import type { supabaseAdmin } from './supabase';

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

const sameKey = (a: string, b: string) => {
  const x = Buffer.from(a);
  const y = Buffer.from(b);
  return x.length === y.length && timingSafeEqual(x, y);
};

/** A fresh signed Storage URL for media that may be shown: the key matches,
 *  the upload finished, and the channel still has stream control on. Null for
 *  anything else, without saying which. */
export async function playableMediaUrl(
  sb: ReturnType<typeof supabaseAdmin>,
  id: string,
  key: string,
): Promise<{ url: string; kind: 'image' | 'video' } | null> {
  if (!isUuid(id) || !key) return null;
  const { data: media } = await sb
    .from('stream_control_media')
    .select('stream_id, kind, storage_path, access_key, status')
    .eq('id', id)
    .maybeSingle();
  if (!media || media.status !== 'ready' || !sameKey(media.access_key, key)) return null;

  // Turning the module off takes everything off stream.
  const { data: stream } = await sb
    .from('streams')
    .select('stream_control_enabled')
    .eq('id', media.stream_id)
    .maybeSingle();
  if (stream?.stream_control_enabled !== true) return null;

  const { data: signed } = await sb.storage.from(MEDIA_BUCKET).createSignedUrl(media.storage_path, MEDIA_FILE_URL_TTL_S);
  if (!signed?.signedUrl) return null;
  return { url: signed.signedUrl, kind: media.kind === 'video' ? 'video' : 'image' };
}
