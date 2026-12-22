import { NextRequest } from 'next/server';
import { adjustTotal } from '@/lib/subathon';
import { cleanEventId, reply, requireSubathon, subathonEdit } from '@/lib/subathon-http';
import { MAX_ADJUSTMENT } from '@/lib/subathon-shared';

export const dynamic = 'force-dynamic';

// A manual correction, for subs missed while nothing was reading chat.
export async function POST(req: NextRequest) {
  const guard = await requireSubathon();
  if (!guard.ok) return guard.response;
  const body = await req.json().catch(() => null);
  const eventId = cleanEventId(body?.eventId);
  const amount = body?.amount;
  const channelId = body?.channelId ?? null;
  if (!eventId) return reply({ error: 'bad-request' }, 400);
  if (!Number.isInteger(amount) || amount === 0 || Math.abs(amount) > MAX_ADJUSTMENT) {
    return reply({ error: 'bad-request' }, 400);
  }
  if (channelId !== null && !(typeof channelId === 'string' && /^\d{1,20}$/.test(channelId))) {
    return reply({ error: 'bad-request' }, 400);
  }
  return subathonEdit(() => adjustTotal(guard.sb, guard.session, eventId, { channelId, amount }));
}
