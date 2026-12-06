import { NextRequest } from 'next/server';
import { deleteChannel, parseChannelPatch, updateChannel } from '@/lib/raid-directory';
import { directoryEdit, requireRaids } from '@/lib/raids-http';

export const dynamic = 'force-dynamic';

type Ctx = { params: Promise<{ id: string }> };

// Notes, "don't suggest", and the channel's whole tag set.
export async function PATCH(req: NextRequest, { params }: Ctx) {
  const guard = await requireRaids({ rateLimit: true });
  if (!guard.ok) return guard.response;
  const { id } = await params;
  const body = await req.json().catch(() => null);
  const { sb, session } = guard;
  return directoryEdit(session.streamId, async () => {
    const patch = parseChannelPatch(body);
    return updateChannel(sb, session.streamId, id, patch);
  });
}

// Only channels added by hand and never raided.
export async function DELETE(_req: NextRequest, { params }: Ctx) {
  const guard = await requireRaids({ rateLimit: true });
  if (!guard.ok) return guard.response;
  const { id } = await params;
  const { sb, session } = guard;
  return directoryEdit(session.streamId, async () => {
    await deleteChannel(sb, session.streamId, id);
    return { ok: true };
  });
}

