import { NextRequest } from 'next/server';
import { broadcastStreamControlChange, broadcastStreamControlCommand } from '@/lib/realtime';
import { hasAnyControl, isUuid } from '@/lib/stream-control';
import { reply, requireStreamControl } from '@/lib/stream-control-http';
import { MEDIA_BUCKET } from '@/lib/stream-control-media';
import { supabaseAdmin } from '@/lib/supabase';

export const dynamic = 'force-dynamic';

// Delete an upload from the library. The relay then removes its file from the
// media folder (once Streamlabs lets go of it), and any source still playing
// it goes blank.
export async function DELETE(_req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const guard = await requireStreamControl();
  if (!guard.ok) return guard.response;
  const { session, access } = guard;
  if (!hasAnyControl(access)) return reply({ error: 'forbidden' }, 403);
  const { id } = await params;
  if (!isUuid(id)) return reply({ error: 'not found' }, 404);

  const sb = supabaseAdmin();
  const { data: media, error } = await sb
    .from('stream_control_media')
    .select('id, storage_path, delivered_at')
    .eq('id', id)
    .eq('stream_id', session.streamId)
    .maybeSingle();
  if (error) return reply({ error: error.message }, 500);
  if (!media) return reply({ error: 'not found' }, 404);

  if (!media.delivered_at) {
    const { error: rmErr } = await sb.storage.from(MEDIA_BUCKET).remove([media.storage_path]);
    if (rmErr) return reply({ error: rmErr.message }, 500);
  }
  const { error: delErr } = await sb.from('stream_control_media').delete().eq('id', id);
  if (delErr) return reply({ error: delErr.message }, 500);
  await broadcastStreamControlChange(session.streamId).catch(() => {});
  await broadcastStreamControlCommand(session.streamId).catch(() => {});
  return reply({ ok: true });
}
