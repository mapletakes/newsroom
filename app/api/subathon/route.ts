import { NextRequest } from 'next/server';
import { cleanTwitchLogin } from '@/lib/raids-shared';
import { createEvent, deleteEvent, getEventState, SubathonError, updateEvent, type EventChange } from '@/lib/subathon';
import { cleanEventId, reply, requireSubathon, subathonEdit } from '@/lib/subathon-http';
import { cleanGoals, MAX_SUBATHON_CHANNELS, MAX_TITLE_CHARS } from '@/lib/subathon-shared';

export const dynamic = 'force-dynamic';

function cleanTitle(v: unknown): string | null {
  const s = typeof v === 'string' ? v.trim() : '';
  return s && s.length <= MAX_TITLE_CHARS ? s : null;
}

// One event, for its page. /api/subathon/list has all of them.
export async function GET(req: NextRequest) {
  const guard = await requireSubathon();
  if (!guard.ok) return guard.response;
  const id = cleanEventId(req.nextUrl.searchParams.get('id'));
  if (!id) return reply({ error: 'bad-request' }, 400);
  try {
    return reply(await getEventState(guard.sb, guard.session.streamId, id));
  } catch (err) {
    if (err instanceof SubathonError) return reply({ error: err.code }, 404);
    console.error('subathon: load failed:', err);
    return reply({ error: 'failed' }, 500);
  }
}

export async function POST(req: NextRequest) {
  const guard = await requireSubathon();
  if (!guard.ok) return guard.response;
  const body = await req.json().catch(() => null);
  const title = cleanTitle(body?.title);
  const goals = cleanGoals(body?.goals ?? []);
  const typed: unknown[] = Array.isArray(body?.channels) ? body.channels : [];
  if (!title || typed.length === 0) return reply({ error: 'bad-request' }, 400);
  if (!goals) return reply({ error: 'bad-goals' }, 400);
  if (typed.length > MAX_SUBATHON_CHANNELS) return reply({ error: 'too-many-channels' }, 409);
  const logins: string[] = [];
  for (const t of typed) {
    const login = cleanTwitchLogin(t);
    if (!login) return reply({ error: 'no-such-user', detail: String(t).slice(0, 60) }, 404);
    logins.push(login);
  }
  return subathonEdit(() => createEvent(guard.sb, guard.session.streamId, { title, goals, logins }));
}

export async function PATCH(req: NextRequest) {
  const guard = await requireSubathon();
  if (!guard.ok) return guard.response;
  const body = await req.json().catch(() => null);
  const eventId = cleanEventId(body?.eventId);
  if (!eventId) return reply({ error: 'bad-request' }, 400);
  const change: EventChange = {};
  if (body?.action !== undefined) {
    if (!['start', 'stop', 'reopen'].includes(body.action)) return reply({ error: 'bad-request' }, 400);
    change.action = body.action;
  }
  if (body?.title !== undefined) {
    const title = cleanTitle(body.title);
    if (!title) return reply({ error: 'bad-request' }, 400);
    change.title = title;
  }
  if (body?.goals !== undefined) {
    const goals = cleanGoals(body.goals);
    if (!goals) return reply({ error: 'bad-goals' }, 400);
    change.goals = goals;
  }
  if (Object.keys(change).length === 0) return reply({ error: 'bad-request' }, 400);
  return subathonEdit(() => updateEvent(guard.sb, guard.session.streamId, eventId, change));
}

export async function DELETE(req: NextRequest) {
  const guard = await requireSubathon();
  if (!guard.ok) return guard.response;
  const id = cleanEventId(req.nextUrl.searchParams.get('id'));
  if (!id) return reply({ error: 'bad-request' }, 400);
  return subathonEdit(() => deleteEvent(guard.sb, guard.session.streamId, id));
}
