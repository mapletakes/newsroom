import { NextRequest } from 'next/server';
import { isUuid } from '@/lib/raid-directory';
import { listRaids, summarizeRaids } from '@/lib/raids';
import { reply, requireRaids } from '@/lib/raids-http';
import { isRaidFilter, type RaidsPage } from '@/lib/raids-shared';

export const dynamic = 'force-dynamic';

// The raid log for the signed-in channel: newest first, filtered by direction
// and optionally by a channel tag, with the last month's totals.
export async function GET(req: NextRequest) {
  const guard = await requireRaids();
  if (!guard.ok) return guard.response;
  const { session, access, sb } = guard;

  const params = req.nextUrl.searchParams;
  const direction = params.get('direction') ?? 'all';
  if (!isRaidFilter(direction)) return reply({ error: 'bad direction' }, 400);
  const tag = params.get('tag');
  if (tag && !isUuid(tag)) return reply({ error: 'bad tag' }, 400);
  const cursor = params.get('cursor');

  try {
    const [page, summary] = await Promise.all([
      listRaids(sb, session.streamId, { filter: direction, tagId: tag, cursor }),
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
