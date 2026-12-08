import { reply, requireRelay } from '@/lib/stream-control-http';
import { MEDIA_BUCKET, MEDIA_DOWNLOAD_URL_TTL_S, localMediaFileName } from '@/lib/stream-control-media';
import { supabaseAdmin } from '@/lib/supabase';

export const dynamic = 'force-dynamic';

// What the relay's media folder should hold. `files` is every upload in the
// library by its file name there, so the relay can tidy away files whose
// upload was deleted. `downloads` are the ones still in Storage, each with a
// short-lived signed URL: the relay saves them into the folder, then reports
// each one delivered, and the Storage copy is deleted.
export async function POST() {
  const guard = await requireRelay();
  if (!guard.ok) return guard.response;
  const sb = supabaseAdmin();
  const { data, error } = await sb
    .from('stream_control_media')
    .select('id, name, mime, bytes, storage_path, delivered_at')
    .eq('stream_id', guard.session.streamId)
    .eq('status', 'ready');
  if (error) return reply({ error: error.message }, 500);

  const rows = data ?? [];
  const downloads = [];
  for (const m of rows) {
    if (m.delivered_at) continue;
    const { data: signed } = await sb.storage.from(MEDIA_BUCKET).createSignedUrl(m.storage_path, MEDIA_DOWNLOAD_URL_TTL_S);
    if (!signed?.signedUrl) continue;
    downloads.push({ id: m.id, name: m.name, file: localMediaFileName(m), bytes: m.bytes, url: signed.signedUrl });
  }
  return reply({ files: rows.map(localMediaFileName), downloads });
}
