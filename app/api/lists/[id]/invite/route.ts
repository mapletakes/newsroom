import crypto from 'crypto';
import { NextResponse } from 'next/server';
import { requireShelf } from '@/lib/shelf-access';

type Ctx = { params: Promise<{ id: string }> };

// POST — the "invite to edit" link, made on first use. { regenerate: true }
// replaces it, so the old link stops working. People already on the shelf stay.
export async function POST(req: Request, { params }: Ctx) {
  const s = await requireShelf((await params).id, 'invite');
  if (!s.ok) return s.response;
  const body = await req.json().catch(() => ({}));
  if (s.list.invite_token && !body.regenerate) return NextResponse.json({ token: s.list.invite_token });

  const token = 'ci_' + crypto.randomBytes(24).toString('hex');
  const { error } = await s.sb.from('lists').update({ invite_token: token }).eq('id', s.list.id);
  if (error) return NextResponse.json({ error: error.message }, { status: 500 });
  return NextResponse.json({ token });
}

// DELETE — turn the link off. People already on the shelf stay.
export async function DELETE(_req: Request, { params }: Ctx) {
  const s = await requireShelf((await params).id, 'invite');
  if (!s.ok) return s.response;
  const { error } = await s.sb.from('lists').update({ invite_token: null }).eq('id', s.list.id);
  if (error) return NextResponse.json({ error: error.message }, { status: 500 });
  return NextResponse.json({ ok: true });
}
