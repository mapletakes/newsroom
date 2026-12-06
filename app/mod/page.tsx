import { redirect } from 'next/navigation';
import { getSession, sessionLogin } from '@/lib/session';
import { supabaseAdmin } from '@/lib/supabase';
import { isAdmin } from '@/lib/admin';
import { canMemberCurate } from '@/lib/curate';
import { getStreamControlAccess } from '@/lib/stream-control';
import { StreamTheme } from '@/components/StreamTheme';
import { ModView } from './ModView';

export const dynamic = 'force-dynamic';

export default async function ModPage() {
  const session = await getSession();
  if (!session) redirect('/login');

  const sb = supabaseAdmin();
  const { data: stream } = await sb
    .from('streams')
    .select('*')
    .eq('id', session.streamId)
    .single();

  if (stream?.approved === false) redirect('/blocked');
  // The mod view is the chat-submission triage queue; with no Twitch channel
  // there's nothing to triage.
  if (!stream?.twitch_user_id) redirect('/deck');

  const isModRole = session.role === 'mod';
  // Streamers always reach the deck; mods only if authorized to curate.
  const canCurate = isModRole ? await canMemberCurate(session.streamId, session.twitchUserId) : true;
  const control = stream?.stream_control_enabled === true ? await getStreamControlAccess(session) : null;

  return (
    <>
      <StreamTheme />
      <ModView
        channel={stream?.twitch_login || sessionLogin(session)}
        displayName={session.displayName}
        streamDisplayName={stream?.display_name || session.displayName}
        submitCommand={stream?.submit_command || null}
        streamId={session.streamId}
        isMod={isModRole}
        isAdmin={isAdmin(session.twitchUserId)}
        canCurate={canCurate}
        questionsEnabled={stream?.questions_enabled === true}
        questionsOpen={stream?.questions_open !== false}
        modStatusEnabled={stream?.mod_status_enabled === true}
        raffleEnabled={stream?.raffle_enabled === true}
        suspiciousLogEnabled={stream?.suspicious_log_enabled === true}
        raidsEnabled={stream?.raids_enabled === true}
        streamControl={!!control && (control.canSwitchScenes || control.canToggleSources)}
      />
    </>
  );
}
