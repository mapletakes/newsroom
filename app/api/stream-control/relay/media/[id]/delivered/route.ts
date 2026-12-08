import { NextRequest } from 'next/server';
import { broadcastStreamControlChange } from '@/lib/realtime';
import { isUuid } from '@/lib/stream-control';
import { reply, requireRelay } from '@/lib/stream-control-http';
import { MEDIA_BUCKET } from '@/lib/stream-control-media';
import { supabaseAdmin } from '@/lib/supabase';

export const dynamic = 'force-dynamic';

// The relay saved an upload into the streamer's media folder. Its size has
// to match what Storage held, so a cut-off download doesn't cost the only
// copy; then the Storage copy is deleted.
export async function POST(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const guard = await requireRelay();
  if (!guard.ok) return guard.response;
  const { id } = await params;
  if (!isUuid(id)) return reply({ error: 'not found' }, 404);
  const body = await req.json().catch(() => null);

  const sb = supabaseAdmin();
  const { data: media, error } = await sb
    .from('stream_control_media')
    .select('id, bytes, storage_path, status, delivered_at')
    .eq('id', id)
    .eq('stream_id', guard.session.streamId)
    .maybeSingle();
  if (error) return reply({ error: error.message }, 500);
  if (!media || media.status !== 'ready') return reply({ error: 'not found' }, 404);
  if (media.delivered_at) return reply({ ok: true });
  if (typeof body?.bytes !== 'number' || body.bytes !== media.bytes) return reply({ error: 'size-mismatch' }, 409);

  const { error: rmErr } = await sb.storage.from(MEDIA_BUCKET).remove([media.storage_path]);
  if (rmErr) return reply({ error: rmErr.message }, 500);
  const { error: updErr } = await sb
    .from('stream_control_media')
    .update({ delivered_at: new Date().toISOString() })
    .eq('id', id);
  if (updErr) return reply({ error: updErr.message }, 500);
  await broadcastStreamControlChange(guard.session.streamId).catch(() => {});
  return reply({ ok: true });
}
