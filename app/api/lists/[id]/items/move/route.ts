import { NextRequest, NextResponse } from 'next/server';
import { requireShelf } from '@/lib/shelf-access';

export const dynamic = 'force-dynamic';

// Move a shelf item into a block (a list segment id, or null for ungrouped)
// and set the full ordering of that block in one shot. Mirrors
// /api/queue/move — `ids` are the items being moved, `orderedIds` is the
// complete final order of the target block, used to renumber positions 1..N.
export async function POST(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const shelf = await requireShelf(id);
  if (!shelf.ok) return shelf.response;
  const { sb, list } = shelf;

  const body = await req.json().catch(() => ({}));
  const ids: string[] = Array.isArray(body.ids) ? body.ids.map(String) : [];
  const orderedIds: string[] = Array.isArray(body.orderedIds) ? body.orderedIds.map(String) : [];
  const segmentId: string | null = body.segmentId == null ? null : String(body.segmentId);
  if (ids.length === 0) return NextResponse.json({ error: 'missing ids' }, { status: 400 });

  await sb
    .from('list_items')
    .update({ segment_id: segmentId })
    .in('id', ids)
    .eq('list_id', list.id);

  await Promise.all(
    orderedIds.map((id, i) =>
      sb.from('list_items').update({ position: i + 1 }).eq('id', id).eq('list_id', list.id),
    ),
  );

  await shelf.changed();
  return NextResponse.json({ ok: true });
}
