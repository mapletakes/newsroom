// Guards and response helpers shared by the subathon API routes.

import { NextResponse } from 'next/server';
import { broadcastSubathonChange } from './realtime';
import { getApprovedSession, type Session } from './session';
import { canRunSubathon, SubathonError } from './subathon';
import { UUID } from './subathon-shared';
import { supabaseAdmin } from './supabase';

export const reply = (body: unknown, status = 200, headers: Record<string, string> = {}) =>
  NextResponse.json(body, { status, headers: { 'Cache-Control': 'no-store, must-revalidate', ...headers } });

/** Which event a request is about, or null if it doesn't say. */
export const cleanEventId = (v: unknown): string | null => (typeof v === 'string' && UUID.test(v) ? v : null);

type Guarded =
  | { ok: true; session: Session; sb: ReturnType<typeof supabaseAdmin> }
  | { ok: false; response: NextResponse };

export async function requireSubathon(): Promise<Guarded> {
  const session = await getApprovedSession();
  if (!session) return { ok: false, response: reply({ error: 'unauthenticated' }, 401) };
  const sb = supabaseAdmin();
  if (!(await canRunSubathon(sb, session))) return { ok: false, response: reply({ error: 'forbidden' }, 403) };
  return { ok: true, session, sb };
}

const STATUS: Record<SubathonError['code'], number> = {
  'not-found': 404,
  'too-many-events': 409,
  'wrong-state': 409,
  'no-such-user': 404,
  'too-many-channels': 409,
  duplicate: 409,
  'bad-image': 400,
  twitch: 502,
};

/** Runs one of the streamer's changes, which returns the event it touched,
 *  then tells open overlays and maps failures to answers. */
export async function subathonEdit(run: () => Promise<string>): Promise<NextResponse> {
  try {
    const id = await run();
    await broadcastSubathonChange(id);
    return reply({ ok: true, id });
  } catch (err) {
    if (err instanceof SubathonError) return reply({ error: err.code, detail: err.detail }, STATUS[err.code]);
    console.error('subathon: edit failed:', err);
    return reply({ error: 'failed' }, 500);
  }
}
