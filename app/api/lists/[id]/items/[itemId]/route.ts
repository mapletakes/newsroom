import { NextRequest, NextResponse } from 'next/server';
import { broadcastWatchChange } from '@/lib/realtime';
import { requireShelf } from '@/lib/shelf-access';

// PATCH — edit an item's curator note, or mark it watched or not.
export async function PATCH(req: NextRequest, { params }: { params: Promise<{ id: string; itemId: string }> }) {
  const { id, itemId } = await params;
  const shelf = await requireShelf(id);
  if (!shelf.ok) return shelf.response;
  const { sb, list } = shelf;

  const body = await req.json().catch(() => ({}));
  const patch: { note?: string | null; watched_at?: string | null } = {};
  if (typeof body.note === 'string' || body.note === null) patch.note = body.note;
  if (typeof body.watched === 'boolean') patch.watched_at = body.watched ? new Date().toISOString() : null;
  if (Object.keys(patch).length === 0) {
    return NextResponse.json({ error: 'nothing to update' }, { status: 400 });
  }

  const { error } = await sb
    .from('list_items')
    .update(patch)
    .eq('id', itemId)
    .eq('list_id', list.id);
  if (error) return NextResponse.json({ error: error.message }, { status: 500 });

  await shelf.changed();
  return NextResponse.json({ ok: true });
}

// DELETE — remove one item from a shelf.
export async function DELETE(_req: NextRequest, { params }: { params: Promise<{ id: string; itemId: string }> }) {
  const { id, itemId } = await params;
  const shelf = await requireShelf(id);
  if (!shelf.ok) return shelf.response;
  const { sb, list } = shelf;

  const { error } = await sb
    .from('list_items')
    .delete()
    .eq('id', itemId)
    .eq('list_id', list.id);
  if (error) return NextResponse.json({ error: error.message }, { status: 500 });

  // It may be the video people are watching.
  if (shelf.access.sharing) await broadcastWatchChange(list.id);

  await shelf.changed();
  return NextResponse.json({ ok: true });
}
