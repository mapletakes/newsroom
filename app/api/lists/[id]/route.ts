import { NextRequest, NextResponse } from 'next/server';
import { supabaseAdmin } from '@/lib/supabase';
import { getSession } from '@/lib/session';
import { getShelfAccess, requireShelf, shelfPeople } from '@/lib/shelf-access';

export const dynamic = 'force-dynamic';

// GET — one list plus its items, in display order.
export async function GET(_req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const session = await getSession();
  if (!session) return NextResponse.json({ error: 'unauthenticated' }, { status: 401 });

  const sb = supabaseAdmin();
  const access = await getShelfAccess(sb, session, id);
  if (!access) return NextResponse.json({ error: 'not found' }, { status: 404 });
  const { list, role, canEdit, canInvite, sharing } = access;

  const { data: items } = await sb
    .from('list_items')
    .select('*')
    .eq('list_id', list.id)
    .order('position', { ascending: true })
    .order('created_at', { ascending: true });

  const { data: segments } = await sb
    .from('list_segments')
    .select('id, name, position')
    .eq('list_id', list.id)
    .order('position', { ascending: true })
    .order('created_at', { ascending: true });

  const people = sharing ? await shelfPeople(sb, list) : null;

  return NextResponse.json({
    list: {
      id: list.id,
      name: list.name,
      position: list.position,
      share_token: role === 'owner' ? list.share_token : null,
      ungrouped_position: list.ungrouped_position,
      created_at: list.created_at,
      updated_at: list.updated_at,
    },
    items: items || [],
    segments: segments || [],
    access: { role, canEdit, canInvite, sharing },
    owner: people?.owner ?? null,
    members: people?.members ?? [],
    inviteToken: canInvite ? list.invite_token ?? null : null,
  });
}

// PATCH — rename a shelf.
export async function PATCH(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const shelf = await requireShelf(id);
  if (!shelf.ok) return shelf.response;

  const body = await req.json().catch(() => ({}));
  const patch: Record<string, unknown> = {};
  if (typeof body.name === 'string') patch.name = body.name.slice(0, 80) || 'Shelf';
  if (Object.keys(patch).length === 0) return NextResponse.json({ error: 'nothing to update' }, { status: 400 });
  patch.updated_at = new Date().toISOString();

  const { error } = await shelf.sb
    .from('lists')
    .update(patch)
    .eq('id', shelf.list.id);
  if (error) return NextResponse.json({ error: error.message }, { status: 500 });

  await shelf.changed();
  return NextResponse.json({ ok: true });
}

// DELETE — remove a shelf (items cascade).
export async function DELETE(_req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const shelf = await requireShelf(id, 'curate');
  if (!shelf.ok) return shelf.response;

  const { error } = await shelf.sb
    .from('lists')
    .delete()
    .eq('id', shelf.list.id);
  if (error) return NextResponse.json({ error: error.message }, { status: 500 });

  await shelf.changed();
  return NextResponse.json({ ok: true });
}
