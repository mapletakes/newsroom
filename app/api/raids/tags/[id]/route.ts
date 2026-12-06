import { NextRequest } from 'next/server';
import { deleteTag, updateTag } from '@/lib/raid-directory';
import { directoryEdit, reply, requireRaids } from '@/lib/raids-http';
import { cleanTagName, isTagColor, type TagColor } from '@/lib/raids-shared';

export const dynamic = 'force-dynamic';

type Ctx = { params: Promise<{ id: string }> };

// Rename or recolour.
export async function PATCH(req: NextRequest, { params }: Ctx) {
  const guard = await requireRaids({ rateLimit: true });
  if (!guard.ok) return guard.response;
  const { id } = await params;
  const body = await req.json().catch(() => ({}));

  const patch: { name?: string; color?: TagColor | null } = {};
  if (body && 'name' in body) {
    const name = cleanTagName(body.name);
    if (!name) return reply({ error: 'bad-request' }, 400);
    patch.name = name;
  }
  if (body && 'color' in body) {
    if (body.color !== null && !isTagColor(body.color)) return reply({ error: 'bad-request' }, 400);
    patch.color = body.color;
  }
  if (Object.keys(patch).length === 0) return reply({ error: 'bad-request' }, 400);

  const { sb, session } = guard;
  return directoryEdit(session.streamId, () => updateTag(sb, session.streamId, id, patch));
}

// Takes the tag off every channel that had it.
export async function DELETE(_req: NextRequest, { params }: Ctx) {
  const guard = await requireRaids({ rateLimit: true });
  if (!guard.ok) return guard.response;
  const { id } = await params;
  const { sb, session } = guard;
  return directoryEdit(session.streamId, async () => {
    await deleteTag(sb, session.streamId, id);
    return { ok: true };
  });
}
