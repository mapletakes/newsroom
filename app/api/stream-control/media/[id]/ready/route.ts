import { NextRequest } from 'next/server';
import { broadcastStreamControlChange, broadcastStreamControlCommand } from '@/lib/realtime';
import { MAX_MEDIA_BYTES, hasAnyControl, isUuid } from '@/lib/stream-control';
import { reply, requireStreamControl } from '@/lib/stream-control-http';
import { MEDIA_BUCKET, MEDIA_COLUMNS, toControlMedia } from '@/lib/stream-control-media';
import { supabaseAdmin } from '@/lib/supabase';

export const dynamic = 'force-dynamic';

// The browser says its upload finished. Checked against Storage itself: the
// file has to be there, within the cap, and of the type that was declared.
export async function POST(_req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const guard = await requireStreamControl();
  if (!guard.ok) return guard.response;
  const { session, access } = guard;
  if (!hasAnyControl(access)) return reply({ error: 'forbidden' }, 403);
  const { id } = await params;
  if (!isUuid(id)) return reply({ error: 'not found' }, 404);

  const sb = supabaseAdmin();
  const { data: media, error } = await sb
    .from('stream_control_media')
    .select('id, storage_path, mime, status')
    .eq('id', id)
    .eq('stream_id', session.streamId)
    .maybeSingle();
  if (error) return reply({ error: error.message }, 500);
  if (!media) return reply({ error: 'not found' }, 404);

  const slash = media.storage_path.lastIndexOf('/');
  const folder = media.storage_path.slice(0, slash);
  const file = media.storage_path.slice(slash + 1);
  const { data: listed, error: listErr } = await sb.storage.from(MEDIA_BUCKET).list(folder, { search: file, limit: 5 });
  if (listErr) return reply({ error: listErr.message }, 500);
  const object = (listed ?? []).find((o) => o.name === file);
  const size = Number(object?.metadata?.size);
  const mime = object?.metadata?.mimetype;
  if (!object || !Number.isFinite(size)) return reply({ error: 'upload-missing' }, 409);
  if (size > MAX_MEDIA_BYTES || (mime && mime !== media.mime)) {
    await sb.storage.from(MEDIA_BUCKET).remove([media.storage_path]);
    await sb.from('stream_control_media').delete().eq('id', id);
    return reply({ error: 'upload-rejected' }, 422);
  }

  const { data: row, error: updErr } = await sb
    .from('stream_control_media')
    .update({ status: 'ready', bytes: size })
    .eq('id', id)
    .select(MEDIA_COLUMNS)
    .single();
  if (updErr || !row) return reply({ error: updErr?.message ?? 'update failed' }, 500);
  await broadcastStreamControlChange(session.streamId).catch(() => {});
  // Wakes the relay, which saves the new upload into the media folder.
  await broadcastStreamControlCommand(session.streamId).catch(() => {});
  return reply({ media: toControlMedia(row) });
}
