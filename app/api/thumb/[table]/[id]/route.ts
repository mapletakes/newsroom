// Serves an item's thumbnail from our own domain (see lib/thumb.ts for why).
//
// Takes an item id, never a URL, so it can't be used to fetch arbitrary
// addresses. No session: shared shelves are public, the id is unguessable, and
// the image is a public page's preview picture.

import { NextRequest } from 'next/server';
import { supabaseAdmin } from '@/lib/supabase';
import { sniffMime } from '@/lib/archive-freeze';
import { safeFetchBytes } from '@/lib/safe-fetch';
import { thumbVersion } from '@/lib/thumb';

export const dynamic = 'force-dynamic';
export const maxDuration = 20;

const TABLES: Record<string, string> = { s: 'submissions', l: 'list_items' };
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const MAX_BYTES = 4 * 1024 * 1024; // under Vercel's response limit

// Cached for a while too, so a dead image isn't refetched on every render.
const notFound = () =>
  new Response(null, { status: 404, headers: { 'Cache-Control': 'public, max-age=60, s-maxage=300' } });

export async function GET(
  req: NextRequest,
  { params }: { params: Promise<{ table: string; id: string }> },
) {
  const { table, id } = await params;
  const name = Object.hasOwn(TABLES, table) ? TABLES[table] : null;
  if (!name || !UUID.test(id)) return notFound();

  const { data, error } = await supabaseAdmin().from(name).select('thumbnail_url').eq('id', id).maybeSingle();
  if (error) return new Response(null, { status: 503, headers: { 'Cache-Control': 'no-store' } });
  const url = data?.thumbnail_url as string | null | undefined;
  if (!url) return notFound();

  // Only the exact address thumbSrc() builds: inventing query strings to get
  // past the cache must not turn into repeated requests to someone's server.
  if (req.nextUrl.search !== `?v=${thumbVersion(url)}`) return notFound();

  try {
    const r = await safeFetchBytes(url, {
      headers: { 'User-Agent': 'Mozilla/5.0 (compatible; NewsroomLinkPreview/1.0)', Accept: 'image/*' },
      maxBytes: MAX_BYTES,
      timeoutMs: 8000,
    });
    if (r.status !== 200 || r.truncated || r.bytes.length < 12) return notFound();
    // Judged by its bytes, not its label. SVG is deliberately not recognised:
    // it can carry script, and this is our own domain.
    const mime = sniffMime(r.bytes);
    if (!mime?.startsWith('image/')) return notFound();
    return new Response(new Uint8Array(r.bytes), {
      headers: {
        'Content-Type': mime,
        'Cache-Control': 'public, max-age=86400, s-maxage=604800, immutable',
        'X-Robots-Tag': 'noindex',
      },
    });
  } catch {
    return notFound();
  }
}
