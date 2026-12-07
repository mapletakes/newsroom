import { timingSafeEqual } from 'node:crypto';
import { NextRequest } from 'next/server';
import { MEDIA_POSITIONS, isUuid, type MediaPosition } from '@/lib/stream-control-shared';
import { MEDIA_BUCKET, MEDIA_FILE_URL_TTL_S } from '@/lib/stream-control-media';
import { supabaseAdmin } from '@/lib/supabase';

export const dynamic = 'force-dynamic';

// The page a stream control media source loads inside Streamlabs: one upload,
// drawn on a transparent 1920×1080 page at the chosen spot. No sign-in
// (Streamlabs' browser source has none), so the ?k= key is what keeps it
// private; next.config.mjs gives it a CSP of its own allowing the file's
// Storage host. Anything wrong gives the same blank page, so a probe learns
// nothing and a source pointing at deleted media just goes empty.

const BOX: Record<MediaPosition, string> = {
  full: 'inset:0;',
  center: 'inset:0;margin:auto;width:60%;height:60%;',
  'lower-third': 'left:15%;right:15%;bottom:4%;height:28%;',
  'top-left': 'left:3%;top:4%;width:32%;height:32%;',
  'top-right': 'right:3%;top:4%;width:32%;height:32%;',
  'bottom-left': 'left:3%;bottom:4%;width:32%;height:32%;',
  'bottom-right': 'right:3%;bottom:4%;width:32%;height:32%;',
};

const ALIGN: Record<MediaPosition, string> = {
  full: 'center',
  center: 'center',
  'lower-third': 'bottom',
  'top-left': 'left top',
  'top-right': 'right top',
  'bottom-left': 'left bottom',
  'bottom-right': 'right bottom',
};

const escapeAttr = (s: string) => s.replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;');

function page(inner: string): Response {
  const html = `<!DOCTYPE html><html><head><meta charset="utf-8"><title>Broadside media</title><style>
html,body{margin:0;width:100%;height:100%;overflow:hidden;background:transparent}
.box{position:absolute;display:flex}
.box>*{width:100%;height:100%}
</style></head><body>${inner}</body></html>`;
  return new Response(html, {
    headers: { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' },
  });
}

const sameKey = (a: string, b: string) => {
  const x = Buffer.from(a);
  const y = Buffer.from(b);
  return x.length === y.length && timingSafeEqual(x, y);
};

export async function GET(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const q = req.nextUrl.searchParams;
  const key = q.get('k') ?? '';
  const position = (MEDIA_POSITIONS as readonly string[]).includes(q.get('p') ?? '')
    ? (q.get('p') as MediaPosition)
    : 'center';
  const loop = q.get('loop') === '1';
  if (!isUuid(id) || !key) return page('');

  const sb = supabaseAdmin();
  const { data: media } = await sb
    .from('stream_control_media')
    .select('stream_id, kind, storage_path, access_key, status')
    .eq('id', id)
    .maybeSingle();
  if (!media || media.status !== 'ready' || !sameKey(media.access_key, key)) return page('');

  // Turning the module off takes everything off stream.
  const { data: stream } = await sb
    .from('streams')
    .select('stream_control_enabled')
    .eq('id', media.stream_id)
    .maybeSingle();
  if (stream?.stream_control_enabled !== true) return page('');

  const { data: signed } = await sb.storage.from(MEDIA_BUCKET).createSignedUrl(media.storage_path, MEDIA_FILE_URL_TTL_S);
  if (!signed?.signedUrl) return page('');
  const src = escapeAttr(signed.signedUrl);
  const fit = `object-fit:contain;object-position:${ALIGN[position]}`;

  // Video plays with sound (the source sends its audio through Streamlabs)
  // and starts over each time the source is shown. Played once, it clears
  // itself at the end rather than freezing on the last frame.
  const inner =
    media.kind === 'video'
      ? `<div class="box" style="${BOX[position]}"><video src="${src}" style="${fit}" autoplay playsinline${loop ? ' loop' : ''}${loop ? '' : ' onended="this.remove()"'}></video></div>`
      : `<div class="box" style="${BOX[position]}"><img src="${src}" alt="" style="${fit}"></div>`;
  return page(inner);
}
