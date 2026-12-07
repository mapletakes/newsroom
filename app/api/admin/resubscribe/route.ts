import { NextRequest, NextResponse } from 'next/server';
import { supabaseAdmin } from '@/lib/supabase';
import { getSession } from '@/lib/session';
import { isAdmin } from '@/lib/admin';
import { createChatSubscription } from '@/lib/twitch-eventsub';
import { logAdminAction } from '@/lib/audit';
import { connectSuspiciousLog } from '@/lib/suspicious-log';
import { connectRaids } from '@/lib/raids';
import { connectHypeTrains } from '@/lib/stream-control-rules';

export const dynamic = 'force-dynamic';

// (Re)create the chat EventSub subscription for a channel.
export async function POST(req: NextRequest) {
  const session = await getSession();
  if (!session || !isAdmin(session.twitchUserId)) {
    return NextResponse.json({ error: 'forbidden' }, { status: 403 });
  }

  const body = await req.json().catch(() => ({}));
  const streamId = String(body.streamId || '');
  if (!streamId) return NextResponse.json({ error: 'missing streamId' }, { status: 400 });

  const sb = supabaseAdmin();
  const { data: stream } = await sb
    .from('streams')
    .select('twitch_user_id, suspicious_log_enabled, raids_enabled, stream_control_enabled')
    .eq('id', streamId)
    .maybeSingle();
  if (!stream) return NextResponse.json({ error: 'stream not found' }, { status: 404 });

  try {
    const id = await createChatSubscription(stream.twitch_user_id);
    await logAdminAction(sb, session, 'resubscribe', streamId, { subscriptionId: id });
    const logStatus = stream.suspicious_log_enabled === true
      ? await connectSuspiciousLog(sb, { id: streamId, twitch_user_id: stream.twitch_user_id })
      : undefined;
    const raidsStatus = stream.raids_enabled === true
      ? await connectRaids(sb, { id: streamId, twitch_user_id: stream.twitch_user_id })
      : undefined;
    const hypeStatus = stream.stream_control_enabled === true
      ? await connectHypeTrains(sb, { id: streamId, twitch_user_id: stream.twitch_user_id })
      : undefined;
    return NextResponse.json({
      ok: !!id,
      subscriptionId: id,
      ...(logStatus ? { logStatus } : {}),
      ...(raidsStatus ? { raidsStatus } : {}),
      ...(hypeStatus ? { hypeStatus } : {}),
    });
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    return NextResponse.json({ ok: false, error: message }, { status: 500 });
  }
}
