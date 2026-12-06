import { NextRequest } from 'next/server';
import { addChannel, getDirectory } from '@/lib/raid-directory';
import { directoryEdit, reply, requireRaids } from '@/lib/raids-http';
import { cleanTwitchLogin } from '@/lib/raids-shared';

export const dynamic = 'force-dynamic';

// The channel directory and the channel's tag list, in one answer.
export async function GET() {
  const guard = await requireRaids();
  if (!guard.ok) return guard.response;
  try {
    return reply(await getDirectory(guard.sb, guard.session.streamId));
  } catch (err) {
    return reply({ error: err instanceof Error ? err.message : String(err) }, 500);
  }
}

// Adds a channel by Twitch username, before it's ever been raided.
export async function POST(req: NextRequest) {
  const guard = await requireRaids({ rateLimit: true });
  if (!guard.ok) return guard.response;
  const body = await req.json().catch(() => ({}));
  const login = cleanTwitchLogin(body?.login);
  if (!login) return reply({ error: 'bad-request' }, 400);
  const { sb, session } = guard;
  return directoryEdit(session.streamId, () => addChannel(sb, session.streamId, login));
}
