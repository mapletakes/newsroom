import { NextRequest } from 'next/server';
import { createTag } from '@/lib/raid-directory';
import { directoryEdit, reply, requireRaids } from '@/lib/raids-http';
import { cleanTagName, isTagColor } from '@/lib/raids-shared';

export const dynamic = 'force-dynamic';

export async function POST(req: NextRequest) {
  const guard = await requireRaids({ rateLimit: true });
  if (!guard.ok) return guard.response;
  const body = await req.json().catch(() => ({}));
  const name = cleanTagName(body?.name);
  const color = body?.color ?? null;
  if (!name || (color !== null && !isTagColor(color))) return reply({ error: 'bad-request' }, 400);
  const { sb, session } = guard;
  return directoryEdit(session.streamId, () => createTag(sb, session.streamId, { name, color }));
}
