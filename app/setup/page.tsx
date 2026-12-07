import { redirect } from 'next/navigation';
import { getSession } from '@/lib/session';
import { supabaseAdmin } from '@/lib/supabase';
import { isAdmin } from '@/lib/admin';
import { StreamTheme } from '@/components/StreamTheme';
import { sanitizeAppTheme, sanitizeOverlayTheme } from '@/lib/theme';
import { SetupForm } from './SetupForm';

export const dynamic = 'force-dynamic';

export default async function SetupPage({
  searchParams,
}: {
  searchParams: Promise<{ twitch?: string }>;
}) {
  const { twitch } = await searchParams;
  const session = await getSession();
  if (!session) redirect('/login');

  // Mods have no business on this page: it configures the channel (chat
  // commands, brand, ignored users) and hands the streamer's add_token to
  // whoever renders it. Hiding the nav link was never a gate — the page had
  // to be entered by hand to get here, but nothing stopped that. Their own
  // appearance lives at /preferences, which is scoped to just them.
  if (session.role !== 'streamer') redirect('/preferences');

  const sb = supabaseAdmin();
  const { data: stream } = await sb
    .from('streams')
    .select('*')
    .eq('id', session.streamId)
    .single();

  if (stream?.approved === false) redirect('/blocked');

  const { data: mods } = await sb
    .from('moderators')
    .select('twitch_user_id, twitch_login, can_curate, can_set_now_playing, can_switch_scenes, can_toggle_sources, can_manage_rules')
    .eq('stream_id', session.streamId)
    .order('twitch_login', { ascending: true });

  return (
    <>
      <StreamTheme />
      <SetupForm
        streamId={session.streamId}
        displayName={session.displayName}
        submitCommand={stream?.submit_command ?? ''}
        videoCommand={stream?.video_command ?? ''}
        allowAnyone={stream?.allow_anyone ?? true}
        allowDuplicates={stream?.allow_duplicates ?? false}
        markerOnOpen={stream?.marker_on_open === true}
        ignoredUsers={stream?.ignored_users ?? []}
        preferredSources={stream?.preferred_sources ?? []}
        addToken={stream?.add_token ?? null}
        discordWebhookConfigured={!!stream?.discord_webhook_url}
        appTheme={sanitizeAppTheme(stream?.app_theme)}
        overlayTheme={sanitizeOverlayTheme(stream?.overlay_theme)}
        questionsEnabled={!!stream?.twitch_user_id && stream?.questions_enabled === true}
        questionCommand={stream?.question_command ?? ''}
        questionsOpen={stream?.questions_open !== false}
        isAdmin={isAdmin(session.twitchUserId)}
        chatEnabled={!!stream?.twitch_user_id}
        twitchLinkStatus={twitch}
        moderators={(mods ?? []).map((m) => ({
          twitchUserId: m.twitch_user_id,
          login: m.twitch_login,
          canCurate: m.can_curate === true,
          canSetNowPlaying: m.can_set_now_playing === true,
          canSwitchScenes: m.can_switch_scenes === true,
          canToggleSources: m.can_toggle_sources === true,
          canManageRules: m.can_manage_rules === true,
        }))}
        streamControlEnabled={!!stream?.twitch_user_id && stream?.stream_control_enabled === true}
      />
    </>
  );
}
