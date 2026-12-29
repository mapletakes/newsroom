import { NextRequest, NextResponse } from 'next/server';
import { requireShelf } from '@/lib/shelf-access';

// POST — reorder a shelf's blocks (list segments + the ungrouped sentinel).
export async function POST(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const shelf = await requireShelf(id);
  if (!shelf.ok) return shelf.response;
  const { sb, list } = shelf;

  const { ids } = await req.json().catch(() => ({ ids: [] }));
  if (!Array.isArray(ids) || ids.length === 0) {
    return NextResponse.json({ error: 'missing ids array' }, { status: 400 });
  }

  await Promise.all(
    ids.map((id: string, i: number) => {
      if (id === 'ungrouped') {
        return sb.from('lists').update({ ungrouped_position: i + 1 }).eq('id', list.id);
      }
      return sb.from('list_segments').update({ position: i + 1 }).eq('id', id).eq('list_id', list.id);
    }),
  );

  await shelf.changed();
  return NextResponse.json({ ok: true });
}
