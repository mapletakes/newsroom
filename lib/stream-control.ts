import { supabaseAdmin } from './supabase';
import type { Session } from './session';
import type { ControlCommandKind } from './stream-control-shared';

export * from './stream-control-shared';

// Stream control: permitted mods switch the streamer's Streamlabs scenes and
// show/hide sources. See supabase/migrations/20261126120000_add_stream_control.sql
// for the shape of it — the short version is that a relay page on the
// streamer's PC is the only thing that ever talks to Streamlabs, and this file
// is everything the server needs to decide what reaches that relay.

// ---------------------------------------------------------------------------
// Access.

export type StreamControlAccess = {
  /** The module switch for this channel. */
  enabled: boolean;
  canSwitchScenes: boolean;
  canToggleSources: boolean;
  /** Writing hype train rules. The streamer writes their own; a mod with the
   *  grant writes mod rules, which the streamer can't read. */
  canManageRules: boolean;
  /** Only the streamer runs the relay: it's their PC and their token. */
  canRunRelay: boolean;
};

const NO_ACCESS: StreamControlAccess = {
  enabled: false,
  canSwitchScenes: false,
  canToggleSources: false,
  canManageRules: false,
  canRunRelay: false,
};

/** What this session may do with stream control. The streamer has everything
 *  while the module is on; a mod has only what the streamer granted them. With
 *  the module off, nobody has anything. */
export async function getStreamControlAccess(session: Session): Promise<StreamControlAccess> {
  const sb = supabaseAdmin();
  const { data: stream } = await sb
    .from('streams')
    .select('stream_control_enabled')
    .eq('id', session.streamId)
    .maybeSingle();
  if (stream?.stream_control_enabled !== true) return NO_ACCESS;

  if (session.role === 'streamer') {
    return { enabled: true, canSwitchScenes: true, canToggleSources: true, canManageRules: true, canRunRelay: true };
  }
  // Whether this person still moderates the channel is settled before this
  // runs: getSession() re-checks every mod session against Twitch
  // (lib/session-guard.ts), so a removed mod never gets this far.
  if (!session.twitchUserId) return { ...NO_ACCESS, enabled: true };
  const { data: mod } = await sb
    .from('moderators')
    .select('can_switch_scenes, can_toggle_sources, can_manage_rules')
    .eq('stream_id', session.streamId)
    .eq('twitch_user_id', session.twitchUserId)
    .maybeSingle();
  const canSwitchScenes = mod?.can_switch_scenes === true;
  const canToggleSources = mod?.can_toggle_sources === true;
  const canManageRules = mod?.can_manage_rules === true;
  return { enabled: true, canSwitchScenes, canToggleSources, canManageRules, canRunRelay: false };
}

/** Whether this person has any reason to open the control panel. */
export function hasAnyControl(access: Pick<StreamControlAccess, 'enabled' | 'canSwitchScenes' | 'canToggleSources' | 'canManageRules'>): boolean {
  return access.enabled && (access.canSwitchScenes || access.canToggleSources || access.canManageRules);
}

/** Whether `access` covers this kind of command. */
export function accessAllows(access: StreamControlAccess, kind: ControlCommandKind): boolean {
  if (kind === 'switch_scene') return access.canSwitchScenes;
  if (kind === 'set_visibility') return access.canToggleSources;
  // Media is for anyone with stream control at all.
  return hasAnyControl(access);
}

