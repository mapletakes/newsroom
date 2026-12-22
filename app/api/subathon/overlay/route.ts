// What an event's overlay shows. Auth is the event's own link key, not the
// stream's add token: this link gets handed to other streamers.

import { NextRequest } from 'next/server';
import { checkRateLimit, hashKey } from '@/lib/ratelimit';
import { getOverlayState } from '@/lib/subathon';
import { reply } from '@/lib/subathon-http';
import { supabaseAdmin } from '@/lib/supabase';

export const dynamic = 'force-dynamic';

export async function GET(req: NextRequest) {
  const token = req.nextUrl.searchParams.get('token') || '';
  if (!token) return reply({ error: 'missing token' }, 400);
  const limited = await checkRateLimit('subathon', hashKey(token));
  if (!limited.ok) {
    return reply({ error: 'rate-limited' }, 429, { 'Retry-After': String(limited.retryAfterSeconds) });
  }
  try {
    const state = await getOverlayState(supabaseAdmin(), token);
    return state ? reply(state) : reply({ error: 'invalid token' }, 401);
  } catch (err) {
    console.error('subathon: overlay load failed:', err);
    return reply({ error: 'failed' }, 500);
  }
}
