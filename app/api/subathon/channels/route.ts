import { NextRequest } from 'next/server';
import { cleanTwitchLogin } from '@/lib/raids-shared';
import { addEventChannel, removeEventChannel } from '@/lib/subathon';
import { cleanEventId, reply, requireSubathon, subathonEdit } from '@/lib/subathon-http';

export const dynamic = 'force-dynamic';

export async function POST(req: NextRequest) {
  const guard = await requireSubathon();
  if (!guard.ok) return guard.response;
  const body = await req.json().catch(() => null);
  const eventId = cleanEventId(body?.eventId);
  const login = cleanTwitchLogin(body?.login);
  if (!eventId || !login) return reply({ error: 'bad-request' }, 400);
  return subathonEdit(() => addEventChannel(guard.sb, guard.session.streamId, eventId, login));
}

export async function DELETE(req: NextRequest) {
  const guard = await requireSubathon();
  if (!guard.ok) return guard.response;
  const id = req.nextUrl.searchParams.get('id') ?? '';
  const eventId = cleanEventId(req.nextUrl.searchParams.get('eventId'));
  if (!eventId || !/^\d{1,20}$/.test(id)) return reply({ error: 'bad-request' }, 400);
  return subathonEdit(() => removeEventChannel(guard.sb, guard.session.streamId, eventId, id));
}
