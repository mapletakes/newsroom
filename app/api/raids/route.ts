import { NextRequest, NextResponse } from 'next/server';
import { getApprovedSession } from '@/lib/session';
import { supabaseAdmin } from '@/lib/supabase';
import { getRaidsAccess, listRaids, summarizeRaids } from '@/lib/raids';
import { isRaidFilter, type RaidsPage } from '@/lib/raids-shared';

export const dynamic = 'force-dynamic';

const reply = (body: unknown, status = 200) =>
  NextResponse.json(body, { status, headers: { 'Cache-Control': 'no-store' } });

// The raid log for the signed-in channel: newest first, filtered by direction,
// with the last month's totals on the first page.
export async function GET(req: NextRequest) {
  const session = await getApprovedSession();
  if (!session) return reply({ error: 'unauthenticated' }, 401);

  const sb = supabaseAdmin();
  const access = await getRaidsAccess(sb, session);
  if (!access.ok) return reply({ error: access.reason }, 403);

  const params = req.nextUrl.searchParams;
  const direction = params.get('direction') ?? 'all';
  if (!isRaidFilter(direction)) return reply({ error: 'bad direction' }, 400);
  const cursor = params.get('cursor');

  try {
    const [page, summary] = await Promise.all([
      listRaids(sb, session.streamId, { filter: direction, cursor }),
      summarizeRaids(sb, session.streamId),
    ]);
    const body: RaidsPage = {
      ...page,
      status: access.status,
      statusAt: access.statusAt,
      summary,
      isStreamer: access.isStreamer,
    };
    return reply(body);
  } catch (err) {
    return reply({ error: err instanceof Error ? err.message : String(err) }, 500);
  }
}
