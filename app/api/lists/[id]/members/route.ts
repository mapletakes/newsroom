import { NextResponse } from 'next/server';
import { broadcastWatchChange } from '@/lib/realtime';
import { requireShelf } from '@/lib/shelf-access';

// DELETE { memberId } — the owner removes someone. Their old invite link would
// let them straight back in, so it stops working too.
// DELETE with no memberId — leave a shelf someone else shared with you.
export async function DELETE(req: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const body = await req.json().catch(() => ({}));
  const memberId = typeof body.memberId === 'string' ? body.memberId : null;

  const s = await requireShelf(id, memberId ? 'invite' : 'edit');
  if (!s.ok) return s.response;
  if (!memberId && s.access.role !== 'member') {
    return NextResponse.json({ error: 'missing memberId' }, { status: 400 });
  }

  if (memberId) {
    // The link first: if this fails, nobody has been half removed.
    const { error } = await s.sb.from('lists').update({ invite_token: null }).eq('id', s.list.id);
    if (error) return NextResponse.json({ error: error.message }, { status: 500 });
  }
  const mine = s.sb.from('list_members').delete().eq('list_id', s.list.id);
  const { error } = await (memberId ? mine.eq('id', memberId) : mine.eq('stream_id', s.session.streamId));
  if (error) return NextResponse.json({ error: error.message }, { status: 500 });
  await s.changed();
  await broadcastWatchChange(s.list.id); // their Watch page, if open, stops now
  return NextResponse.json({ ok: true });
}
