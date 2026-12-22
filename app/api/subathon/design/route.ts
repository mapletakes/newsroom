import { NextRequest } from 'next/server';
import { saveDesign } from '@/lib/subathon';
import { cleanEventId, reply, requireSubathon, subathonEdit } from '@/lib/subathon-http';

export const dynamic = 'force-dynamic';

/** Saves an event's overlay design; null goes back to the main overlay's look. */
export async function PUT(req: NextRequest) {
  const guard = await requireSubathon();
  if (!guard.ok) return guard.response;
  const body = await req.json().catch(() => null);
  const eventId = cleanEventId(body?.eventId);
  const design = body?.design;
  if (!eventId || design === undefined || typeof design !== 'object' || Array.isArray(design)) {
    return reply({ error: 'bad-request' }, 400);
  }
  return subathonEdit(() => saveDesign(guard.sb, guard.session.streamId, eventId, design));
}
