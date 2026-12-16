import { NextRequest } from 'next/server';
import { supabaseAdmin } from '@/lib/supabase';
import { ARCHIVE_BUCKET, ARCHIVE_SLUG_RE } from '@/lib/archive';
import { injectReaderTools } from '@/lib/archive-reader.mjs';

export const dynamic = 'force-dynamic';

// Public snapshot viewer. The sandboxing Content-Security-Policy, no-referrer
// and noindex headers are set for /a/:id in next.config.mjs — config headers
// override a route handler's own, so they can't be set from here.
// The reading tools (lib/archive-reader.mjs) are added on the way out, so
// every snapshot gets the current version; the CSP admits that script alone.

export async function GET(_req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  if (!ARCHIVE_SLUG_RE.test(id)) return notFound();

  const { data, error } = await supabaseAdmin().storage.from(ARCHIVE_BUCKET).download(`${id}.html`);
  if (error || !data) return notFound();

  return new Response(injectReaderTools(await data.text()), {
    headers: {
      'Content-Type': 'text/html; charset=utf-8',
      // Snapshots never change once written, but a takedown deletes one, so
      // the CDN copy is kept to a day rather than forever.
      'Cache-Control': 'public, max-age=3600, s-maxage=86400',
    },
  });
}

function notFound() {
  return new Response('Snapshot not found.', {
    status: 404,
    headers: { 'Content-Type': 'text/plain; charset=utf-8', 'X-Robots-Tag': 'noindex' },
  });
}
