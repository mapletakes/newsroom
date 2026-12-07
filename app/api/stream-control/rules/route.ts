import { NextRequest } from 'next/server';
import { broadcastStreamControlChange } from '@/lib/realtime';
import { sessionLogin } from '@/lib/session';
import {
  MAX_RULES_PER_STREAM,
  RULE_COLUMNS,
  parseRuleInput,
  toControlRule,
  type ControlRule,
  type HypeStatus,
  type RulesView,
} from '@/lib/stream-control';
import { reply, requireStreamControl } from '@/lib/stream-control-http';
import { loadControlState, ruleRow, ruleSide } from '@/lib/stream-control-rules-http';
import { supabaseAdmin } from '@/lib/supabase';

export const dynamic = 'force-dynamic';

// Hype train rules. Two sides: the streamer's own rules, and mod rules written
// by mods the streamer granted it. Mod rules are a surprise for the streamer,
// so nothing here ever sends the streamer what one does: they get a count and
// the authors, a pause switch and a delete-all. Mods see every rule but change
// only mod rules.

export async function GET() {
  const guard = await requireStreamControl();
  if (!guard.ok) return guard.response;
  const { session, access } = guard;
  if (!access.canManageRules) return reply({ error: 'forbidden' }, 403);
  const side = ruleSide(session);

  const sb = supabaseAdmin();
  const [{ data: stream }, { data, error }] = await Promise.all([
    sb
      .from('streams')
      .select('stream_control_rules_paused, stream_control_hype_status')
      .eq('id', session.streamId)
      .maybeSingle(),
    sb
      .from('stream_control_rules')
      .select(RULE_COLUMNS)
      .eq('stream_id', session.streamId)
      .order('created_at', { ascending: true }),
  ]);
  if (error) return reply({ error: error.message }, 500);

  const all = (data ?? []).map(toControlRule).filter((r): r is ControlRule => r !== null);
  const modRules = all.filter((r) => r.authorRole === 'mod');
  const view: RulesView = {
    // The streamer's copy leaves mod rules out entirely, not just unrendered.
    rules: side === 'streamer' ? all.filter((r) => r.authorRole === 'streamer') : all,
    hidden:
      side === 'streamer'
        ? {
            count: modRules.length,
            enabledCount: modRules.filter((r) => r.enabled).length,
            authors: [...new Set(modRules.map((r) => r.createdBy))].sort(),
          }
        : null,
    paused: stream?.stream_control_rules_paused === true,
    hypeStatus: ((stream?.stream_control_hype_status as HypeStatus | undefined) ?? 'off') as HypeStatus,
    role: side,
  };
  return reply(view);
}

// Write a new rule, on the writer's own side.
export async function POST(req: NextRequest) {
  const guard = await requireStreamControl();
  if (!guard.ok) return guard.response;
  const { session, access } = guard;
  if (!access.canManageRules) return reply({ error: 'forbidden' }, 403);

  const input = parseRuleInput(await req.json().catch(() => null));
  if (!input) return reply({ error: 'invalid rule' }, 400);

  const sb = supabaseAdmin();
  const { count, error: countErr } = await sb
    .from('stream_control_rules')
    .select('id', { count: 'exact', head: true })
    .eq('stream_id', session.streamId);
  if (countErr) return reply({ error: countErr.message }, 500);
  if ((count ?? 0) >= MAX_RULES_PER_STREAM) return reply({ error: 'too-many-rules' }, 409);

  const state = await loadControlState(sb, session.streamId);
  if (state.error) return reply({ error: state.error.message }, 500);
  const built = ruleRow(state.snapshot, input);
  if (!built.ok) return reply({ error: built.error }, built.status);

  const { data, error } = await sb
    .from('stream_control_rules')
    .insert({
      stream_id: session.streamId,
      ...built.row,
      author_role: ruleSide(session),
      created_by_account_id: session.accountId,
      created_by_login: sessionLogin(session),
    })
    .select(RULE_COLUMNS)
    .single();
  if (error || !data) return reply({ error: error?.message ?? 'insert failed' }, 500);
  await broadcastStreamControlChange(session.streamId);
  return reply({ rule: toControlRule(data) }, 201);
}

// The streamer pauses or resumes every mod rule at once.
export async function PATCH(req: NextRequest) {
  const guard = await requireStreamControl();
  if (!guard.ok) return guard.response;
  if (guard.session.role !== 'streamer') return reply({ error: 'forbidden' }, 403);
  const body = await req.json().catch(() => null);
  if (typeof body?.paused !== 'boolean') return reply({ error: 'invalid' }, 400);

  const { error } = await supabaseAdmin()
    .from('streams')
    .update({ stream_control_rules_paused: body.paused })
    .eq('id', guard.session.streamId);
  if (error) return reply({ error: error.message }, 500);
  await broadcastStreamControlChange(guard.session.streamId);
  return reply({ paused: body.paused });
}

// The streamer deletes every mod rule, unseen.
export async function DELETE() {
  const guard = await requireStreamControl();
  if (!guard.ok) return guard.response;
  if (guard.session.role !== 'streamer') return reply({ error: 'forbidden' }, 403);

  const { error, count } = await supabaseAdmin()
    .from('stream_control_rules')
    .delete({ count: 'exact' })
    .eq('stream_id', guard.session.streamId)
    .eq('author_role', 'mod');
  if (error) return reply({ error: error.message }, 500);
  await broadcastStreamControlChange(guard.session.streamId);
  return reply({ deleted: count ?? 0 });
}
