import { NextRequest } from 'next/server';
import { checkRateLimit, hashKey } from '@/lib/ratelimit';
import { broadcastStreamControlChange, broadcastStreamControlCommand } from '@/lib/realtime';
import { sessionLogin } from '@/lib/session';
import {
  COMMAND_COLUMNS,
  accessAllows,
  isRelayOnline,
  MEDIA_SOURCE_PREFIX,
  isMediaSourceName,
  parsePanelCommand,
  parseSnapshot,
  resolveTarget,
  toControlRecord,
} from '@/lib/stream-control';
import { reply, requireStreamControl } from '@/lib/stream-control-http';
import { mediaExt } from '@/lib/stream-control-media';
import { supabaseAdmin } from '@/lib/supabase';

export const dynamic = 'force-dynamic';

const LOG_LIMIT = 100;

// The streamer's record of what was done through stream control, newest first.
export async function GET() {
  const guard = await requireStreamControl();
  if (!guard.ok) return guard.response;
  if (guard.session.role !== 'streamer') return reply({ error: 'forbidden' }, 403);

  const { data, error } = await supabaseAdmin()
    .from('stream_control_commands')
    .select(COMMAND_COLUMNS)
    .eq('stream_id', guard.session.streamId)
    .order('created_at', { ascending: false })
    .limit(LOG_LIMIT);
  if (error) return reply({ error: error.message }, 500);
  return reply({ commands: (data ?? []).map(toControlRecord) });
}

// Queue a scene switch or a show/hide for the relay. Checked here, in order:
// the person's grant, their rate limit, that the relay is there to run it (a
// command it can't run would only expire, and the person deserves to know
// now), and that the target is something the relay last reported. Sources can
// only be toggled in the live scene: that's what the panel offers, and a
// toggle aimed at a scene that has just been switched away from is almost
// certainly a stale click. Media can be added to any scene, and removed only
// from sources the relay added (the relay checks that again itself).
export async function POST(req: NextRequest) {
  const guard = await requireStreamControl();
  if (!guard.ok) return guard.response;
  const { session, access } = guard;

  const command = parsePanelCommand(await req.json().catch(() => null));
  if (!command) return reply({ error: 'invalid command' }, 400);
  if (!accessAllows(access, command.kind)) return reply({ error: 'forbidden' }, 403);

  const limit = await checkRateLimit('control', hashKey(`${session.streamId}:${session.accountId}`));
  if (!limit.ok) {
    return reply({ error: 'rate-limited', retryAfterSeconds: limit.retryAfterSeconds }, 429);
  }

  const sb = supabaseAdmin();
  const { data: state, error: stateErr } = await sb
    .from('stream_control_state')
    .select('snapshot, streamlabs_connected, relay_seen_at')
    .eq('stream_id', session.streamId)
    .maybeSingle();
  if (stateErr) return reply({ error: stateErr.message }, 500);
  if (!isRelayOnline(state?.relay_seen_at)) return reply({ error: 'relay-offline' }, 409);
  if (state?.streamlabs_connected !== true) return reply({ error: 'streamlabs-disconnected' }, 409);

  const snapshot = parseSnapshot(state.snapshot);
  let args: Record<string, unknown> = command.args;
  let targetName: string;
  if (command.kind === 'add_media') {
    if (!snapshot?.scenes.some((s) => s.id === command.args.sceneId)) return reply({ error: 'unknown-scene' }, 404);
    const { data: media, error: mediaErr } = await sb
      .from('stream_control_media')
      .select('name, mime, storage_path, kind, width, height')
      .eq('id', command.args.mediaId)
      .eq('stream_id', session.streamId)
      .eq('status', 'ready')
      .maybeSingle();
    if (mediaErr) return reply({ error: mediaErr.message }, 500);
    if (!media) return reply({ error: 'unknown-media' }, 404);
    // The relay gets the file's type and the source name from here, never from the
    // person asking.
    args = {
      ...command.args,
      ext: mediaExt(media),
      name: `${MEDIA_SOURCE_PREFIX}${media.name}`.slice(0, 150),
      kind: media.kind === 'video' ? 'video' : 'image',
      width: media.width ?? null,
      height: media.height ?? null,
    };
    targetName = media.name;
  } else if (command.kind === 'remove_media') {
    const item = snapshot?.scenes
      .find((s) => s.id === command.args.sceneId)
      ?.items.find((i) => i.id === command.args.itemId);
    if (!item || item.type !== 'item' || !isMediaSourceName(item.name)) return reply({ error: 'unknown-source' }, 404);
    targetName = item.name;
  } else {
    const target = resolveTarget(snapshot, command, { liveOnly: true });
    if (!target.ok) return reply({ error: target.error }, target.status);
    targetName = target.name;
  }

  const { data: row, error } = await sb
    .from('stream_control_commands')
    .insert({
      stream_id: session.streamId,
      kind: command.kind,
      args,
      actor_account_id: session.accountId,
      actor_login: sessionLogin(session),
      target_name: targetName || null,
    })
    .select(COMMAND_COLUMNS)
    .single();
  if (error || !row) return reply({ error: error?.message ?? 'insert failed' }, 500);

  await Promise.all([broadcastStreamControlCommand(session.streamId), broadcastStreamControlChange(session.streamId)]);
  return reply({ command: toControlRecord(row) }, 201);
}
