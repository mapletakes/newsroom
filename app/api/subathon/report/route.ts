// Readers report the subs they saw in chat, and which chats they're in. A
// reader keeps resending until it gets a 200, so malformed entries are skipped
// rather than refused: one bad entry must not block the rest forever.

import { NextRequest } from 'next/server';
import { checkRateLimit, hashKey } from '@/lib/ratelimit';
import { broadcastSubathonChange } from '@/lib/realtime';
import { recordReport } from '@/lib/subathon';
import { reply } from '@/lib/subathon-http';
import {
  MAX_REPORT_SUBS,
  MAX_SUBATHON_CHANNELS,
  cleanReportedSub,
  type ReportedSub,
} from '@/lib/subathon-shared';
import { supabaseAdmin } from '@/lib/supabase';

export const dynamic = 'force-dynamic';

export async function POST(req: NextRequest) {
  const body = await req.json().catch(() => null);
  const token = typeof body?.token === 'string' ? body.token : '';
  if (!token) return reply({ error: 'missing token' }, 400);
  const limited = await checkRateLimit('subathon', hashKey(token));
  if (!limited.ok) {
    return reply({ error: 'rate-limited' }, 429, { 'Retry-After': String(limited.retryAfterSeconds) });
  }

  const subs = (Array.isArray(body.subs) ? body.subs : [])
    .slice(0, MAX_REPORT_SUBS)
    .map(cleanReportedSub)
    .filter((s: ReportedSub | null): s is ReportedSub => s !== null);
  const joined = (Array.isArray(body.joined) ? body.joined : [])
    .filter((id: unknown): id is string => typeof id === 'string' && /^\d{1,20}$/.test(id))
    .slice(0, MAX_SUBATHON_CHANNELS);

  try {
    const result = await recordReport(supabaseAdmin(), token, subs, joined);
    if (!result) return reply({ error: 'invalid token' }, 401);
    if (result.recorded > 0) await broadcastSubathonChange(result.eventId);
    return reply({ ok: true, recorded: result.recorded });
  } catch (err) {
    console.error('subathon: report failed:', err);
    return reply({ error: 'failed' }, 500);
  }
}
