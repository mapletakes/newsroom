import { NextRequest, NextResponse } from 'next/server';
import { playableMediaUrl } from '@/lib/stream-control-media';
import { supabaseAdmin } from '@/lib/supabase';

export const dynamic = 'force-dynamic';

// Where a video's native media source in Streamlabs fetches the file: a
// redirect to a fresh signed Storage URL each time the source starts, so it
// keeps working long after any one signed URL would have expired. Same key
// and checks as the media page; anything wrong is a plain 404.
export async function GET(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const media = await playableMediaUrl(supabaseAdmin(), id, req.nextUrl.searchParams.get('k') ?? '');
  if (!media) return new NextResponse('not found', { status: 404, headers: { 'Cache-Control': 'no-store' } });
  return NextResponse.redirect(media.url, {
    status: 302,
    headers: { 'Cache-Control': 'no-store', 'Referrer-Policy': 'no-referrer' },
  });
}
