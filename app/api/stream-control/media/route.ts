import { NextRequest } from 'next/server';
import { checkRateLimit, hashKey } from '@/lib/ratelimit';
import { broadcastStreamControlChange } from '@/lib/realtime';
import { sessionLogin } from '@/lib/session';
import {
  MAX_MEDIA_BYTES,
  MAX_MEDIA_NAME_LENGTH,
  MAX_MEDIA_PER_STREAM,
  MEDIA_TYPES,
  hasAnyControl,
} from '@/lib/stream-control';
import { reply, requireStreamControl } from '@/lib/stream-control-http';
import { MEDIA_BUCKET, MEDIA_COLUMNS, cleanMediaName, newMediaKey, toControlMedia } from '@/lib/stream-control-media';
import { supabaseAdmin } from '@/lib/supabase';

export const dynamic = 'force-dynamic';

// The channel's media library: anyone with stream control (the streamer, or a
// mod with any stream control grant) can list, upload and add to scenes.

export async function GET() {
  const guard = await requireStreamControl();
  if (!guard.ok) return guard.response;
  if (!hasAnyControl(guard.access)) return reply({ error: 'forbidden' }, 403);

  const { data, error } = await supabaseAdmin()
    .from('stream_control_media')
    .select(MEDIA_COLUMNS)
    .eq('stream_id', guard.session.streamId)
    .eq('status', 'ready')
    .order('created_at', { ascending: false });
  if (error) return reply({ error: error.message }, 500);
  return reply({ media: (data ?? []).map(toControlMedia) });
}

// Start an upload. The file itself goes straight from the browser to Storage
// with the signed URL returned here (Vercel won't take a 50 MB request body),
// and Storage enforces the size cap and file types on its own. The upload is
// confirmed with POST /api/stream-control/media/<id>/ready.
export async function POST(req: NextRequest) {
  const guard = await requireStreamControl();
  if (!guard.ok) return guard.response;
  const { session, access } = guard;
  if (!hasAnyControl(access)) return reply({ error: 'forbidden' }, 403);

  const body = await req.json().catch(() => null);
  const name = cleanMediaName(body?.name, MAX_MEDIA_NAME_LENGTH);
  const type = typeof body?.mime === 'string' ? MEDIA_TYPES[body.mime] : undefined;
  const bytes = body?.bytes;
  if (!name) return reply({ error: 'missing-name' }, 400);
  if (!type) return reply({ error: 'unsupported-type' }, 400);
  if (typeof bytes !== 'number' || !Number.isFinite(bytes) || bytes <= 0) return reply({ error: 'invalid' }, 400);
  if (bytes > MAX_MEDIA_BYTES) return reply({ error: 'too-large' }, 413);
  // Measured in the uploader's browser, so only ever a hint for placement.
  const dimension = (v: unknown) => (typeof v === 'number' && Number.isInteger(v) && v >= 1 && v <= 16384 ? v : null);
  const width = dimension(body?.width);
  const height = dimension(body?.height);

  const limit = await checkRateLimit('control', hashKey(`${session.streamId}:${session.accountId}`));
  if (!limit.ok) return reply({ error: 'rate-limited', retryAfterSeconds: limit.retryAfterSeconds }, 429);

  const sb = supabaseAdmin();
  const { count, error: countErr } = await sb
    .from('stream_control_media')
    .select('id', { count: 'exact', head: true })
    .eq('stream_id', session.streamId);
  if (countErr) return reply({ error: countErr.message }, 500);
  if ((count ?? 0) >= MAX_MEDIA_PER_STREAM) return reply({ error: 'too-many-media' }, 409);

  const id = crypto.randomUUID();
  const path = `${session.streamId}/${id}.${type.ext}`;
  const { error: insertErr } = await sb.from('stream_control_media').insert({
    id,
    stream_id: session.streamId,
    name,
    kind: type.kind,
    mime: body.mime,
    storage_path: path,
    width: width && height ? width : null,
    height: width && height ? height : null,
    access_key: newMediaKey(),
    uploaded_by_account_id: session.accountId,
    uploaded_by_login: sessionLogin(session),
  });
  if (insertErr) return reply({ error: insertErr.message }, 500);

  const { data: signed, error: signErr } = await sb.storage.from(MEDIA_BUCKET).createSignedUploadUrl(path);
  if (signErr || !signed) {
    await sb.from('stream_control_media').delete().eq('id', id);
    return reply({ error: signErr?.message ?? 'could not start upload' }, 500);
  }
  await broadcastStreamControlChange(session.streamId).catch(() => {});
  return reply({ id, uploadUrl: signed.signedUrl }, 201);
}
