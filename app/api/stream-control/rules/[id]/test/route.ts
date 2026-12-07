import { NextRequest } from 'next/server';
import { checkRateLimit, hashKey } from '@/lib/ratelimit';
import { broadcastStreamControlChange, broadcastStreamControlCommand } from '@/lib/realtime';
import { sessionLogin } from '@/lib/session';
import { COMMAND_COLUMNS, isRelayOnline, parseCommand, resolveTarget, toControlRecord } from '@/lib/stream-control';
import { reply, requireStreamControl } from '@/lib/stream-control-http';
import { loadControlState, loadOwnSideRule } from '@/lib/stream-control-rules-http';
import { supabaseAdmin } from '@/lib/supabase';

export const dynamic = 'force-dynamic';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

// Run a rule's action now, to check it does what its writer meant. Queued
// like a panel click, recorded under the person who tested it, and limited to
// rules on their own side: a streamer testing a mod rule would spoil it.
export async function POST(_req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const guard = await requireStreamControl();
  if (!guard.ok) return guard.response;
  const { session, access } = guard;
  if (!access.canManageRules) return reply({ error: 'forbidden' }, 403);
  const { id } = await params;
  if (!UUID.test(id)) return reply({ error: 'not found' }, 404);

  const limit = await checkRateLimit('control', hashKey(`${session.streamId}:${session.accountId}`));
  if (!limit.ok) return reply({ error: 'rate-limited', retryAfterSeconds: limit.retryAfterSeconds }, 429);

  const sb = supabaseAdmin();
  const { rule, error: loadErr } = await loadOwnSideRule(sb, session, id);
  if (loadErr) return reply({ error: loadErr.message }, 500);
  if (!rule) return reply({ error: 'not found' }, 404);
  const command = parseCommand({ kind: rule.kind, args: rule.args });
  if (!command) return reply({ error: 'invalid rule' }, 500);

  const state = await loadControlState(sb, session.streamId);
  if (state.error) return reply({ error: state.error.message }, 500);
  if (!isRelayOnline(state.relaySeenAt)) return reply({ error: 'relay-offline' }, 409);
  if (!state.streamlabsConnected) return reply({ error: 'streamlabs-disconnected' }, 409);
  const target = resolveTarget(state.snapshot, command, { liveOnly: false });
  if (!target.ok) return reply({ error: target.error }, target.status);

  const { data: row, error } = await sb
    .from('stream_control_commands')
    .insert({
      stream_id: session.streamId,
      kind: command.kind,
      args: command.args,
      actor_account_id: session.accountId,
      actor_login: sessionLogin(session),
      target_name: target.name || rule.target_name,
    })
    .select(COMMAND_COLUMNS)
    .single();
  if (error || !row) return reply({ error: error?.message ?? 'insert failed' }, 500);

  await Promise.all([broadcastStreamControlCommand(session.streamId), broadcastStreamControlChange(session.streamId)]);
  return reply({ command: toControlRecord(row) }, 201);
}
