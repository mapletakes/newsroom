import { listEvents } from '@/lib/subathon';
import { reply, requireSubathon } from '@/lib/subathon-http';

export const dynamic = 'force-dynamic';

// All of the streamer's events. Not on /api/subathon itself: control pages
// opened before there were several events poll that one for a different shape,
// and must keep counting on what they last got.
export async function GET() {
  const guard = await requireSubathon();
  if (!guard.ok) return guard.response;
  try {
    return reply(await listEvents(guard.sb, guard.session.streamId));
  } catch (err) {
    console.error('subathon: list failed:', err);
    return reply({ error: 'failed' }, 500);
  }
}
