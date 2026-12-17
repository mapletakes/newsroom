import { NextRequest } from 'next/server';
import { supabaseAdmin } from '@/lib/supabase';
import { ARCHIVE_ASSET_RE, ARCHIVE_BUCKET, ARCHIVE_SLUG_RE } from '@/lib/archive';

export const dynamic = 'force-dynamic';

// A picture stored beside a snapshot (too big to inline into its page; see
// lib/archive-freeze.ts). Only raster types are ever stored, under names we
// chose, and they're served as their sniffed type; next.config.mjs adds a
// sandboxing CSP for this path as a backstop.

const TYPES: Record<string, string> = {
  jpg: 'image/jpeg',
  png: 'image/png',
  gif: 'image/gif',
  webp: 'image/webp',
  avif: 'image/avif',
};

export async function GET(_req: NextRequest, { params }: { params: Promise<{ id: string; file: string }> }) {
  const { id, file } = await params;
  if (!ARCHIVE_SLUG_RE.test(id) || !ARCHIVE_ASSET_RE.test(file)) return notFound();

  const { data, error } = await supabaseAdmin().storage.from(ARCHIVE_BUCKET).download(`${id}/i/${file}`);
  if (error || !data) return notFound();

  return new Response(data.stream(), {
    headers: {
      'Content-Type': TYPES[file.slice(file.lastIndexOf('.') + 1)],
      // Never changes; a takedown deletes it, so the CDN keeps it a day, like
      // the page.
      'Cache-Control': 'public, max-age=86400, s-maxage=86400',
    },
  });
}

function notFound() {
  return new Response('Not found.', { status: 404, headers: { 'Content-Type': 'text/plain; charset=utf-8' } });
}
