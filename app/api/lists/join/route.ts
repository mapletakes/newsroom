import { NextResponse } from 'next/server';
import { broadcastShelfChange } from '@/lib/realtime';
import { getApprovedSession } from '@/lib/session';
import { findInvite } from '@/lib/shelf-access';
import { supabaseAdmin } from '@/lib/supabase';

// POST { token } — accept an invite to work on someone's shelf.
export async function POST(req: Request) {
  const session = await getApprovedSession();
  if (!session) return NextResponse.json({ error: 'unauthenticated' }, { status: 401 });
  const body = await req.json().catch(() => ({}));
  const sb = supabaseAdmin();
  const invite = await findInvite(sb, typeof body.token === 'string' ? body.token : '');
  if (!invite) return NextResponse.json({ error: 'not found' }, { status: 404 });
  // The invite is for a streamer. Acting as someone's mod right now, joining
  // would put that other channel on the shelf instead.
  if (session.role !== 'streamer') return NextResponse.json({ error: 'not-your-channel' }, { status: 409 });

  if (invite.ownerStreamId !== session.streamId) {
    const { error } = await sb
      .from('list_members')
      .upsert({ list_id: invite.listId, stream_id: session.streamId }, { onConflict: 'list_id,stream_id', ignoreDuplicates: true });
    if (error) return NextResponse.json({ error: error.message }, { status: 500 });
    await broadcastShelfChange(invite.listId);
  }
  return NextResponse.json({ listId: invite.listId });
}
