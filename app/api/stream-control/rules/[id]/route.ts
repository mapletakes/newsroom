import { NextRequest } from 'next/server';
import { broadcastStreamControlChange } from '@/lib/realtime';
import { RULE_COLUMNS, parseRuleInput, toControlRule } from '@/lib/stream-control';
import { reply, requireStreamControl } from '@/lib/stream-control-http';
import { loadControlState, loadOwnSideRule, ruleRow } from '@/lib/stream-control-rules-http';
import { supabaseAdmin } from '@/lib/supabase';

export const dynamic = 'force-dynamic';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

type Ctx = { params: Promise<{ id: string }> };

// Change or delete one rule on the caller's own side. A body of just
// { enabled } flips the switch; anything else replaces the whole rule.
export async function PATCH(req: NextRequest, { params }: Ctx) {
  const guard = await requireStreamControl();
  if (!guard.ok) return guard.response;
  const { session, access } = guard;
  if (!access.canManageRules) return reply({ error: 'forbidden' }, 403);
  const { id } = await params;
  if (!UUID.test(id)) return reply({ error: 'not found' }, 404);

  const sb = supabaseAdmin();
  const { rule, error: loadErr } = await loadOwnSideRule(sb, session, id);
  if (loadErr) return reply({ error: loadErr.message }, 500);
  if (!rule) return reply({ error: 'not found' }, 404);

  const body = await req.json().catch(() => null);
  let patch: Record<string, unknown>;
  if (body && typeof body === 'object' && Object.keys(body).length === 1 && typeof body.enabled === 'boolean') {
    patch = { enabled: body.enabled };
  } else {
    const input = parseRuleInput(body);
    if (!input) return reply({ error: 'invalid rule' }, 400);
    const state = await loadControlState(sb, session.streamId);
    if (state.error) return reply({ error: state.error.message }, 500);
    const built = ruleRow(state.snapshot, input);
    if (!built.ok) return reply({ error: built.error }, built.status);
    patch = built.row;
  }

  const { data, error } = await sb
    .from('stream_control_rules')
    .update({ ...patch, updated_at: new Date().toISOString() })
    .eq('id', id)
    .select(RULE_COLUMNS)
    .single();
  if (error || !data) return reply({ error: error?.message ?? 'update failed' }, 500);
  await broadcastStreamControlChange(session.streamId);
  return reply({ rule: toControlRule(data) });
}

export async function DELETE(_req: NextRequest, { params }: Ctx) {
  const guard = await requireStreamControl();
  if (!guard.ok) return guard.response;
  const { session, access } = guard;
  if (!access.canManageRules) return reply({ error: 'forbidden' }, 403);
  const { id } = await params;
  if (!UUID.test(id)) return reply({ error: 'not found' }, 404);

  const sb = supabaseAdmin();
  const { rule, error: loadErr } = await loadOwnSideRule(sb, session, id);
  if (loadErr) return reply({ error: loadErr.message }, 500);
  if (!rule) return reply({ error: 'not found' }, 404);

  const { error } = await sb.from('stream_control_rules').delete().eq('id', id);
  if (error) return reply({ error: error.message }, 500);
  await broadcastStreamControlChange(session.streamId);
  return reply({ ok: true });
}
