import { NextRequest } from 'next/server';
import { cleanTwitchLogin } from '@/lib/raids-shared';
import { createEvent, deleteEvent, getSubathonState, updateEvent, type EventChange } from '@/lib/subathon';
import { reply, requireSubathon, subathonEdit } from '@/lib/subathon-http';
import { MAX_GOAL, MAX_SUBATHON_CHANNELS, MAX_TITLE_CHARS } from '@/lib/subathon-shared';

export const dynamic = 'force-dynamic';

const UUID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;

function cleanTitle(v: unknown): string | null {
  const s = typeof v === 'string' ? v.trim() : '';
  return s && s.length <= MAX_TITLE_CHARS ? s : null;
}

/** A goal, null for none, or undefined if it isn't valid. */
function cleanGoal(v: unknown): number | null | undefined {
  if (v === null || v === undefined || v === '') return null;
  const n = Number(v);
  return Number.isInteger(n) && n >= 1 && n <= MAX_GOAL ? n : undefined;
}

// The streamer's control page: the current event, its totals, past events.
export async function GET() {
  const guard = await requireSubathon();
  if (!guard.ok) return guard.response;
  try {
    return reply(await getSubathonState(guard.sb, guard.session.streamId));
  } catch (err) {
    console.error('subathon: load failed:', err);
    return reply({ error: 'failed' }, 500);
  }
}

export async function POST(req: NextRequest) {
  const guard = await requireSubathon();
  if (!guard.ok) return guard.response;
  const body = await req.json().catch(() => null);
  const title = cleanTitle(body?.title);
  const goal = cleanGoal(body?.goal);
  const typed: unknown[] = Array.isArray(body?.channels) ? body.channels : [];
  if (!title || goal === undefined || typed.length === 0) return reply({ error: 'bad-request' }, 400);
  if (typed.length > MAX_SUBATHON_CHANNELS) return reply({ error: 'too-many-channels' }, 409);
  const logins: string[] = [];
  for (const t of typed) {
    const login = cleanTwitchLogin(t);
    if (!login) return reply({ error: 'no-such-user', detail: String(t).slice(0, 60) }, 404);
    logins.push(login);
  }
  return subathonEdit(() => createEvent(guard.sb, guard.session.streamId, { title, goal, logins }));
}

export async function PATCH(req: NextRequest) {
  const guard = await requireSubathon();
  if (!guard.ok) return guard.response;
  const body = await req.json().catch(() => null);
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
  if (body?.goal !== undefined) {
    const goal = cleanGoal(body.goal);
    if (goal === undefined) return reply({ error: 'bad-request' }, 400);
    change.goal = goal;
  }
  if (Object.keys(change).length === 0) return reply({ error: 'bad-request' }, 400);
  return subathonEdit(() => updateEvent(guard.sb, guard.session.streamId, change));
}

export async function DELETE(req: NextRequest) {
  const guard = await requireSubathon();
  if (!guard.ok) return guard.response;
  const id = req.nextUrl.searchParams.get('id') ?? '';
  if (!UUID.test(id)) return reply({ error: 'bad-request' }, 400);
  return subathonEdit(() => deleteEvent(guard.sb, guard.session.streamId, id));
}
