// Guards and response helpers shared by the raids API routes.

import { NextResponse } from 'next/server';
import { getRaidsAccess, type RaidsAccess } from './raids';
import { DirectoryError } from './raid-directory';
import { broadcastRaidsChange } from './realtime';
import { checkRateLimit, hashKey } from './ratelimit';
import { getApprovedSession, type Session } from './session';
import { supabaseAdmin } from './supabase';

// Never cached: every answer depends on who is asking.
export const reply = (body: unknown, status = 200) =>
  NextResponse.json(body, { status, headers: { 'Cache-Control': 'no-store' } });

type Guarded =
  | { ok: true; session: Session; access: Extract<RaidsAccess, { ok: true }>; sb: ReturnType<typeof supabaseAdmin> }
  | { ok: false; response: NextResponse };

/** Signed in as the streamer or a current mod, channel approved, module on.
 *  Edits are open to all of them. `rateLimit` counts the request against the
 *  person's raids budget: every edit, and the picker (it asks Twitch). */
export async function requireRaids(opts: { rateLimit?: boolean } = {}): Promise<Guarded> {
  const session = await getApprovedSession();
  if (!session) return { ok: false, response: reply({ error: 'unauthenticated' }, 401) };
  const sb = supabaseAdmin();
  const access = await getRaidsAccess(sb, session);
  if (!access.ok) return { ok: false, response: reply({ error: access.reason }, 403) };
  if (opts.rateLimit) {
    const limit = await checkRateLimit('raids', hashKey(`${session.streamId}:${session.accountId}`));
    if (!limit.ok) return { ok: false, response: reply({ error: 'rate-limited' }, 429) };
  }
  return { ok: true, session, access, sb };
}

const STATUS: Record<DirectoryError['code'], number> = {
  'not-found': 404,
  'bad-request': 400,
  duplicate: 409,
  'has-raids': 409,
  'no-such-user': 404,
  twitch: 502,
};

/** Runs a directory edit, tells open pages, and maps failures to answers. */
export async function directoryEdit<T>(streamId: string, run: () => Promise<T>): Promise<NextResponse> {
  try {
    const result = await run();
    await broadcastRaidsChange(streamId);
    return reply(result ?? { ok: true });
  } catch (err) {
    if (err instanceof DirectoryError) return reply({ error: err.code }, STATUS[err.code]);
    console.error('raids: directory edit failed:', err);
    return reply({ error: 'failed' }, 500);
  }
}
