import { NextResponse } from 'next/server';
import crypto from 'crypto';
import { requireShelf } from '@/lib/shelf-access';

// POST — generate a share link for this shelf (idempotent: returns the
// existing token if one's already set, so re-clicking "Share" in the UI
// doesn't invalidate a link someone already sent out). Pass
// { regenerate: true } to force a fresh token, revoking the old link.
export async function POST(req: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const shelf = await requireShelf(id, 'curate');
  if (!shelf.ok) return shelf.response;
  const { sb, list } = shelf;

  const body = await req.json().catch(() => ({}));

  if (list.share_token && !body.regenerate) {
    return NextResponse.json({ token: list.share_token });
  }

  const token = 'cf_' + crypto.randomBytes(24).toString('hex');
  const { error } = await sb.from('lists').update({ share_token: token }).eq('id', list.id);
  if (error) return NextResponse.json({ error: error.message }, { status: 500 });

  return NextResponse.json({ token });
}

// DELETE — revoke the share link.
export async function DELETE(_req: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const shelf = await requireShelf(id, 'curate');
  if (!shelf.ok) return shelf.response;
  const { sb, session } = shelf;

  const { error } = await sb
    .from('lists')
    .update({ share_token: null })
    .eq('id', id)
    .eq('stream_id', session.streamId);
  if (error) return NextResponse.json({ error: error.message }, { status: 500 });

  return NextResponse.json({ ok: true });
}
