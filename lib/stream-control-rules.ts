// Hype train surprises: the server side. Twitch tells the EventSub webhook
// about a channel's hype train; this picks the rules that should fire, claims
// each once per train, and queues their commands for the relay exactly as a
// mod's click would be queued. See
// supabase/migrations/20261207130000_stream_control_rules.sql.

import type { supabaseAdmin } from './supabase';
import { broadcastStreamControlChange, broadcastStreamControlCommand } from './realtime';
import { isRelayOnline, parseCommand, type HypeStatus } from './stream-control-shared';
import {
  createHypeTrainSubscriptions,
  deleteHypeTrainSubscriptions,
  type HypeTrainSubscription,
} from './twitch-eventsub';

type Sb = ReturnType<typeof supabaseAdmin>;

/** Who rule-fired commands are recorded as. */
export const RULE_ACTOR_LOGIN = 'hype train';

export type HypeTrainEvent = { trainId: string; broadcasterUserId: string; level: number; ended: boolean };

/** The parts of a Twitch hype train notification this uses, or null if it
 *  isn't one we can act on. */
export function parseHypeTrainEvent(type: HypeTrainSubscription, event: unknown): HypeTrainEvent | null {
  if (!event || typeof event !== 'object') return null;
  const e = event as Record<string, unknown>;
  if (typeof e.id !== 'string' || !e.id || e.id.length > 200) return null;
  if (typeof e.broadcaster_user_id !== 'string' || !e.broadcaster_user_id) return null;
  const level = typeof e.level === 'number' && Number.isFinite(e.level) ? Math.floor(e.level) : 0;
  return {
    trainId: e.id,
    broadcasterUserId: e.broadcaster_user_id,
    level,
    ended: type === 'channel.hype_train.end',
  };
}

export type StoredRule = {
  id: string;
  trigger: 'level' | 'end';
  level: number | null;
  kind: string;
  args: unknown;
  target_name: string | null;
  author_role?: string;
  created_at: string;
};

/** The rules this event should fire, in the order they should run. While a
 *  train runs: every level rule at or below its level, lowest first, so a
 *  train that jumps from 3 to 10 still plays the level 5 surprise before the
 *  level 10 one. When it ends: the end rules, and nothing else. Whether a rule
 *  already fired for this train is settled afterwards, by the firings claim. */
export function rulesToFire(rules: StoredRule[], event: HypeTrainEvent): StoredRule[] {
  const picked = event.ended
    ? rules.filter((r) => r.trigger === 'end')
    : rules.filter((r) => r.trigger === 'level' && r.level !== null && r.level <= event.level);
  return [...picked].sort(
    (a, b) => (a.level ?? 0) - (b.level ?? 0) || a.created_at.localeCompare(b.created_at),
  );
}

export type HypeOutcome = 'ignored' | 'queued' | 'failed';

/** Acts on one hype train notification. 'failed' asks Twitch to retry; the
 *  firings claim makes that safe. */
export async function handleHypeTrainEvent(sb: Sb, event: HypeTrainEvent, now = Date.now()): Promise<HypeOutcome> {
  const { data: stream, error: streamErr } = await sb
    .from('streams')
    .select('id, stream_control_enabled, stream_control_rules_paused')
    .eq('twitch_user_id', event.broadcasterUserId)
    .maybeSingle();
  if (streamErr) return 'failed';
  if (!stream || stream.stream_control_enabled !== true) return 'ignored';

  // With no relay to run them, queued commands would only sit there and
  // expire. Leaving the rules unclaimed instead means a relay that comes back
  // mid-train still catches the next level-up.
  const { data: state, error: stateErr } = await sb
    .from('stream_control_state')
    .select('streamlabs_connected, relay_seen_at')
    .eq('stream_id', stream.id)
    .maybeSingle();
  if (stateErr) return 'failed';
  if (!isRelayOnline(state?.relay_seen_at, now) || state?.streamlabs_connected !== true) return 'ignored';

  const { data: rules, error: rulesErr } = await sb
    .from('stream_control_rules')
    .select('id, trigger, level, kind, args, target_name, author_role, created_at')
    .eq('stream_id', stream.id)
    .eq('enabled', true);
  if (rulesErr) return 'failed';
  // The streamer's pause switch covers mod rules only; their own rules each
  // have their own switch.
  const active = ((rules ?? []) as StoredRule[]).filter(
    (r) => !(stream.stream_control_rules_paused === true && r.author_role === 'mod'),
  );
  const candidates = rulesToFire(active, event);
  if (candidates.length === 0) return 'ignored';

  // Claim each rule for this train. Only a fresh insert fires: progress
  // notifications repeat within a level, and Twitch retries deliveries.
  const { data: claimed, error: claimErr } = await sb
    .from('stream_control_rule_firings')
    .upsert(
      candidates.map((r) => ({ rule_id: r.id, train_id: event.trainId })),
      { onConflict: 'rule_id,train_id', ignoreDuplicates: true },
    )
    .select('rule_id');
  if (claimErr) return 'failed';
  const won = new Set((claimed ?? []).map((c: { rule_id: string }) => c.rule_id));
  const firing = candidates.filter((r) => won.has(r.id));
  if (firing.length === 0) return 'ignored';

  // created_at a millisecond apart so the relay, which claims oldest first,
  // runs them in rule order.
  const rows = firing.flatMap((r, i) => {
    const command = parseCommand({ kind: r.kind, args: r.args });
    if (!command) return [];
    return [
      {
        stream_id: stream.id,
        kind: command.kind,
        args: command.args,
        actor_account_id: `rule:${r.id}`,
        actor_login: RULE_ACTOR_LOGIN,
        target_name: r.target_name,
        created_at: new Date(now + i).toISOString(),
      },
    ];
  });
  if (rows.length === 0) return 'ignored';
  const { error: insertErr } = await sb.from('stream_control_commands').insert(rows);
  if (insertErr) {
    // Give the claims back so Twitch's retry can fire them.
    await sb
      .from('stream_control_rule_firings')
      .delete()
      .eq('train_id', event.trainId)
      .in('rule_id', firing.map((r) => r.id));
    return 'failed';
  }

  await Promise.all([broadcastStreamControlCommand(stream.id), broadcastStreamControlChange(stream.id)]);
  return 'queued';
}

async function writeHypeStatus(sb: Sb, streamId: string, status: HypeStatus): Promise<void> {
  const { error } = await sb
    .from('streams')
    .update({ stream_control_hype_status: status, stream_control_hype_status_at: new Date().toISOString() })
    .eq('id', streamId);
  if (error) console.error('stream-control: hype status update failed:', error.message);
}

/** Subscribes a channel to its hype trains and records whether it worked. */
export async function connectHypeTrains(sb: Sb, stream: { id: string; twitch_user_id: string }): Promise<HypeStatus> {
  const status = await createHypeTrainSubscriptions(stream.twitch_user_id).catch((err) => {
    console.error('stream-control: hype train subscribe failed:', err);
    return 'stopped' as const;
  });
  await writeHypeStatus(sb, stream.id, status);
  return status;
}

/** Unsubscribes a channel whose module was turned off. The webhook ignores
 *  hype trains for such a channel anyway. */
export async function disconnectHypeTrains(sb: Sb, stream: { id: string; twitch_user_id: string }): Promise<HypeStatus> {
  const removed = await deleteHypeTrainSubscriptions(stream.twitch_user_id).catch(() => false);
  if (!removed) console.error('stream-control: could not remove hype train subscriptions for', stream.id);
  await writeHypeStatus(sb, stream.id, 'off');
  return 'off';
}

/** Records that Twitch ended a channel's hype train subscription. */
export async function markHypeTrainsRevoked(sb: Sb, broadcasterUserId: string, reason: unknown): Promise<void> {
  const status: HypeStatus = reason === 'authorization_revoked' ? 'needs_reconnect' : 'stopped';
  const { error } = await sb
    .from('streams')
    .update({ stream_control_hype_status: status, stream_control_hype_status_at: new Date().toISOString() })
    .eq('twitch_user_id', broadcasterUserId)
    .eq('stream_control_enabled', true);
  if (error) console.error('stream-control: hype revocation update failed:', error.message);
}

/** How long firing claims are kept: far longer than any train. */
export const RULE_FIRINGS_RETENTION_MS = 30 * 24 * 60 * 60 * 1000;
