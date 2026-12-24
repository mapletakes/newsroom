// A goal's picture or an event's logo. Open to anyone with the id, which is random: overlays
// load it from OBS with no session. A changed picture gets a new id, so the
// response can be cached for good.

import { NextRequest, NextResponse } from 'next/server';
import { getImage } from '@/lib/subathon';
import { reply } from '@/lib/subathon-http';
import { UUID } from '@/lib/subathon-shared';
import { supabaseAdmin } from '@/lib/supabase';

export const dynamic = 'force-dynamic';

export async function GET(_req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  if (!UUID.test(id)) return reply({ error: 'not-found' }, 404);
  try {
    const png = await getImage(supabaseAdmin(), id);
    if (!png) return reply({ error: 'not-found' }, 404);
    return new NextResponse(new Uint8Array(png), {
      headers: { 'Content-Type': 'image/png', 'Cache-Control': 'public, max-age=31536000, immutable' },
    });
  } catch (err) {
    console.error('subathon: image load failed:', err);
    return reply({ error: 'failed' }, 500);
  }
}
