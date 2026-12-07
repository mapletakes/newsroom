// What the rules routes share: loading the relay's last snapshot, and turning
// a rule into the row stored for it.

import type { Session } from './session';
import {
  parseSnapshot,
  resolveTarget,
  type ControlSnapshot,
  type RuleAuthorRole,
  type RuleInput,
} from './stream-control-shared';
import type { supabaseAdmin } from './supabase';

type Sb = ReturnType<typeof supabaseAdmin>;

export async function loadControlState(sb: Sb, streamId: string) {
  const { data, error } = await sb
    .from('stream_control_state')
    .select('snapshot, streamlabs_connected, relay_seen_at')
    .eq('stream_id', streamId)
    .maybeSingle();
  return {
    error,
    snapshot: (data ? parseSnapshot(data.snapshot) : null) as ControlSnapshot | null,
    streamlabsConnected: data?.streamlabs_connected === true,
    relaySeenAt: (data?.relay_seen_at ?? null) as string | null,
  };
}

/** The columns a rule is stored with, once its target checks out against the
 *  last snapshot. Rules can be written while the relay is offline, as long as
 *  it has reported the scene at some point. */
export function ruleRow(snapshot: ControlSnapshot | null, input: RuleInput) {
  const target = resolveTarget(snapshot, input.command, { liveOnly: false });
  if (!target.ok) return target;
  return {
    ok: true as const,
    row: {
      trigger: input.trigger,
      level: input.level,
      kind: input.command.kind,
      args: input.command.args,
      target_name: target.name || null,
      note: input.note,
      enabled: input.enabled,
    },
  };
}

/** The side of the rules this person writes for. */
export function ruleSide(session: Pick<Session, 'role'>): RuleAuthorRole {
  return session.role === 'streamer' ? 'streamer' : 'mod';
}

/** Loads one of this channel's rules if the caller may change it: only rules
 *  on their own side. A streamer asking about a mod rule gets the same 404 as
 *  for a rule that doesn't exist, so the answer gives nothing away. */
export async function loadOwnSideRule(sb: Sb, session: Pick<Session, 'role' | 'streamId'>, id: string) {
  const { data, error } = await sb
    .from('stream_control_rules')
    .select('id, kind, args, target_name, author_role')
    .eq('id', id)
    .eq('stream_id', session.streamId)
    .eq('author_role', ruleSide(session))
    .maybeSingle();
  return { rule: data as { id: string; kind: string; args: unknown; target_name: string | null } | null, error };
}
