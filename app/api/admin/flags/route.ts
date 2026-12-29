import { NextRequest, NextResponse } from 'next/server';
import { supabaseAdmin } from '@/lib/supabase';
import { getSession } from '@/lib/session';
import { isAdmin, isChannelModuleKey, NO_CHAT_MODULES } from '@/lib/admin';
import { streamHasChat } from '@/lib/chat';
import { logAdminAction } from '@/lib/audit';
import { connectSuspiciousLog, disconnectSuspiciousLog, type SuspiciousLogStatus } from '@/lib/suspicious-log';
import { connectRaids, disconnectRaids } from '@/lib/raids';
import type { RaidsStatus } from '@/lib/raids-shared';
import { connectHypeTrains, disconnectHypeTrains } from '@/lib/stream-control-rules';
import type { HypeStatus } from '@/lib/stream-control-shared';

export const dynamic = 'force-dynamic';

// Enable/disable an opt-in module (lib/admin.ts CHANNEL_MODULES) for a
// channel. Super-admin only. Replaces one route per module — see
// CHANNEL_MODULES' doc comment for why. `flag` is checked against that
// registry rather than trusted from the body: it lands directly in an
// update() column name below.
export async function POST(req: NextRequest) {
  const session = await getSession();
  if (!session || !isAdmin(session.twitchUserId)) {
    return NextResponse.json({ error: 'forbidden' }, { status: 403 });
  }

  const body = await req.json().catch(() => ({}));
  const streamId = String(body.streamId || '');
  const flag = String(body.flag || '');
  const enabled = !!body.enabled;
  if (!streamId) return NextResponse.json({ error: 'missing streamId' }, { status: 400 });
  if (!isChannelModuleKey(flag)) return NextResponse.json({ error: 'unknown flag' }, { status: 400 });

  if (enabled && !NO_CHAT_MODULES.has(flag) && !(await streamHasChat(streamId))) {
    return NextResponse.json({ error: 'This channel has no linked Twitch account; chat modules need one.' }, { status: 409 });
  }

  const sb = supabaseAdmin();
  const { error } = await sb.from('streams').update({ [flag]: enabled }).eq('id', streamId);
  if (error) return NextResponse.json({ error: error.message }, { status: 500 });
  await logAdminAction(sb, session, 'flag', streamId, { flag, enabled });

  // The modules that need their own Twitch subscriptions.
  let logStatus: SuspiciousLogStatus | undefined;
  let raidsStatus: RaidsStatus | undefined;
  let hypeStatus: HypeStatus | undefined;
  if (flag === 'suspicious_log_enabled' || flag === 'raids_enabled' || flag === 'stream_control_enabled') {
    const { data: stream } = await sb.from('streams').select('id, twitch_user_id').eq('id', streamId).maybeSingle();
    if (stream?.twitch_user_id) {
      if (flag === 'suspicious_log_enabled') {
        logStatus = enabled ? await connectSuspiciousLog(sb, stream) : await disconnectSuspiciousLog(sb, stream);
      } else if (flag === 'raids_enabled') {
        raidsStatus = enabled ? await connectRaids(sb, stream) : await disconnectRaids(sb, stream);
      } else {
        hypeStatus = enabled ? await connectHypeTrains(sb, stream) : await disconnectHypeTrains(sb, stream);
      }
    }
  }

  return NextResponse.json({
    ok: true,
    flag,
    enabled,
    ...(logStatus ? { logStatus } : {}),
    ...(raidsStatus ? { raidsStatus } : {}),
    ...(hypeStatus ? { hypeStatus } : {}),
  });
}
