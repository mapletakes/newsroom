import { NextRequest } from 'next/server';
import { MEDIA_BOXES, MEDIA_POSITIONS, type MediaPosition } from '@/lib/stream-control-shared';
import { playableMediaUrl } from '@/lib/stream-control-media';
import { supabaseAdmin } from '@/lib/supabase';

export const dynamic = 'force-dynamic';

// The page an image media source loads inside Streamlabs: one upload,
// drawn on a transparent 1920×1080 page at the chosen spot. No sign-in
// (Streamlabs' browser source has none), so the ?k= key is what keeps it
// private; next.config.mjs gives it a CSP of its own allowing the file's
// Storage host. Anything wrong gives the same blank page, so a probe learns
// nothing and a source pointing at deleted media just goes empty.

// The same boxes the relay places videos in (MEDIA_BOXES), as CSS.
const pct = (n: number) => `${Math.round(n * 10000) / 100}%`;
const boxStyle = (position: MediaPosition) => {
  const b = MEDIA_BOXES[position];
  return `left:${pct(b.x)};top:${pct(b.y)};width:${pct(b.w)};height:${pct(b.h)};`;
};
const alignStyle = (position: MediaPosition) => {
  const b = MEDIA_BOXES[position];
  return `${b.alignX} ${b.alignY}`;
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

export async function GET(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const q = req.nextUrl.searchParams;
  const key = q.get('k') ?? '';
  const position = (MEDIA_POSITIONS as readonly string[]).includes(q.get('p') ?? '')
    ? (q.get('p') as MediaPosition)
    : 'center';
  const loop = q.get('loop') === '1';
  const media = await playableMediaUrl(supabaseAdmin(), id, key);
  if (!media) return page('');
  const src = escapeAttr(media.url);
  const fit = `object-fit:contain;object-position:${alignStyle(position)}`;

  // The relay plays videos in a native media source (./file), since
  // Streamlabs' browser can't decode every video. A video here still plays
  // for a source added before that: with sound, restarting each time it's
  // shown, and clearing itself after one play rather than freezing.
  const inner =
    media.kind === 'video'
      ? `<div class="box" style="${boxStyle(position)}"><video src="${src}" style="${fit}" autoplay playsinline${loop ? ' loop' : ''}${loop ? '' : ' onended="this.remove()"'}></video></div>`
      : `<div class="box" style="${boxStyle(position)}"><img src="${src}" alt="" style="${fit}"></div>`;
  return page(inner);
}
