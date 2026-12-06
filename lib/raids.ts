// Raid tracking: turns Twitch's channel.raid events into stored raids, keeps
// a row per other channel, and tracks whether capture is running.
//
// One webhook subscription per direction. Which side of a raid we're on comes
// from the subscription's condition, never from comparing ids in the event:
// when two Broadside channels raid each other, Twitch delivers the same raid
// once to each subscription, and each delivery belongs to exactly one of them.

import type { supabaseAdmin } from './supabase';
import { broadcastRaidsChange } from './realtime';
import type { Session } from './session';
import {
  SUMMARY_DAYS,
  decodeRaidCursor,
  encodeRaidCursor,
  type RaidDirection,
  type RaidFilter,
  type RaidRecord,
  type RaidSummary,
  type RaidsStatus,
} from './raids-shared';
import { createRaidSubscriptions, deleteRaidSubscriptions, getAppAccessToken } from './twitch-eventsub';

type Sb = ReturnType<typeof supabaseAdmin>;

const text = (v: unknown): string | null => (typeof v === 'string' && v !== '' ? v : null);

export type ParsedRaid = {
  direction: RaidDirection;
  /** The Broadside channel's Twitch id. */
  ourUserId: string;
  other: { id: string; login: string; displayName: string };
  viewers: number;
};

/** What a channel.raid delivery means for the channel it was sent to, or null
 *  if it doesn't say enough to record. */
export function parseRaidEvent(condition: unknown, event: unknown): ParsedRaid | null {
  if (!condition || typeof condition !== 'object' || !event || typeof event !== 'object') return null;
  const c = condition as Record<string, unknown>;
  const e = event as Record<string, unknown>;

  const toId = text(c.to_broadcaster_user_id);
  const fromId = text(c.from_broadcaster_user_id);
  // Exactly one side is set on our subscriptions.
  if (!!toId === !!fromId) return null;
  const direction: RaidDirection = toId ? 'in' : 'out';
  const ourUserId = (toId ?? fromId)!;

  // The event must agree with the subscription about which side we're on.
  if (text(direction === 'in' ? e.to_broadcaster_user_id : e.from_broadcaster_user_id) !== ourUserId) return null;

  const side = direction === 'in' ? 'from' : 'to';
  const id = text(e[`${side}_broadcaster_user_id`]);
  const login = text(e[`${side}_broadcaster_user_login`]);
  if (!id || !login) return null;
  const displayName = text(e[`${side}_broadcaster_user_name`]) ?? login;

  const n = typeof e.viewers === 'number' ? e.viewers : Number(e.viewers);
  const viewers = Number.isFinite(n) && n > 0 ? Math.floor(n) : 0;

  return { direction, ourUserId, other: { id, login: login.toLowerCase(), displayName }, viewers };
}

export type RaidOutcome =
  | { kind: 'stored'; streamId: string; raidId: string; channelId: string; otherUserId: string }
  | { kind: 'duplicate' | 'ignored' | 'failed' };

/**
 * Stores one raid delivery. 'failed' means the caller should answer with an
 * error so Twitch retries: there's no way to fetch a missed raid later.
 */
export async function recordRaidEvent(
  sb: Sb,
  input: { condition: unknown; event: unknown; deliveryId: string; sentAt: string },
): Promise<RaidOutcome> {
  const raid = parseRaidEvent(input.condition, input.event);
  if (!raid) return { kind: 'ignored' };

  const { data: stream, error: streamErr } = await sb
    .from('streams')
    .select('id, raids_enabled, approved')
    .eq('twitch_user_id', raid.ourUserId)
    .maybeSingle();
  if (streamErr) {
    console.error('raids: stream lookup failed:', streamErr.message);
    return { kind: 'failed' };
  }
  if (!stream || stream.raids_enabled !== true || stream.approved === false) return { kind: 'ignored' };

  const { data: channel, error: channelErr } = await sb
    .from('raid_channels')
    .upsert(
      {
        stream_id: stream.id,
        twitch_user_id: raid.other.id,
        login: raid.other.login,
        display_name: raid.other.displayName,
        updated_at: new Date().toISOString(),
      },
      { onConflict: 'stream_id,twitch_user_id' },
    )
    .select('id')
    .single();
  if (channelErr || !channel) {
    console.error('raids: channel upsert failed:', channelErr?.message);
    return { kind: 'failed' };
  }

  // Millisecond precision, so the page cursor (which round-trips through JS
  // dates) matches stored times exactly. Twitch sends nanoseconds.
  const sent = Date.parse(input.sentAt);
  const occurredAt = new Date(Number.isNaN(sent) ? Date.now() : sent).toISOString();
  const { data: row, error: raidErr } = await sb
    .from('raids')
    .insert({
      stream_id: stream.id,
      channel_id: channel.id,
      direction: raid.direction,
      viewers: raid.viewers,
      occurred_at: occurredAt,
      source: 'twitch',
      twitch_event_id: input.deliveryId || null,
    })
    .select('id')
    .single();
  if (raidErr) {
    if (raidErr.code === '23505') return { kind: 'duplicate' };
    console.error('raids: insert failed:', raidErr.message);
    return { kind: 'failed' };
  }

  return { kind: 'stored', streamId: stream.id, raidId: row.id, channelId: channel.id, otherUserId: raid.other.id };
}

const LOOKUP_TIMEOUT_MS = 5000;

export async function helixGet(path: string, params: Record<string, string>): Promise<Record<string, unknown> | null> {
  const token = await getAppAccessToken();
  const u = new URL(`https://api.twitch.tv/helix/${path}`);
  for (const [k, v] of Object.entries(params)) u.searchParams.set(k, v);
  const r = await fetch(u, {
    headers: { Authorization: `Bearer ${token}`, 'Client-Id': process.env.NEXT_PUBLIC_TWITCH_CLIENT_ID! },
    signal: AbortSignal.timeout(LOOKUP_TIMEOUT_MS),
  });
  if (!r.ok) throw new Error(`Twitch ${path} lookup failed: ${r.status}`);
  const data = await r.json();
  return data.data?.[0] ?? null;
}

/** Only Twitch's own image host is stored, so a later page can show these
 *  without handing a viewer's IP address to anyone else. */
export function twitchImageUrl(v: unknown): string | null {
  const s = text(v);
  if (!s) return null;
  try {
    const u = new URL(s);
    return u.protocol === 'https:' && u.hostname === 'static-cdn.jtvnw.net' ? s : null;
  } catch {
    return null;
  }
}

/**
 * Fills in what the other channel was streaming and their picture, then tells
 * open pages. Runs after Twitch has its answer: a failed lookup leaves the raid
 * stored, just without a category.
 */
export async function enrichRaid(
  sb: Sb,
  stored: Extract<RaidOutcome, { kind: 'stored' }>,
): Promise<void> {
  const [info, user] = await Promise.allSettled([
    helixGet('channels', { broadcaster_id: stored.otherUserId }),
    helixGet('users', { id: stored.otherUserId }),
  ]);

  if (info.status === 'fulfilled' && info.value) {
    const category = text(info.value.game_name)?.slice(0, 200) ?? null;
    const title = text(info.value.title)?.slice(0, 300) ?? null;
    const { error } = await sb.from('raids').update({ category, stream_title: title }).eq('id', stored.raidId);
    if (error) console.error('raids: category update failed:', error.message);
  } else if (info.status === 'rejected') {
    console.error('raids: channel lookup failed:', info.reason);
  }

  if (user.status === 'fulfilled' && user.value) {
    const image = twitchImageUrl(user.value.profile_image_url);
    if (image) {
      const { error } = await sb.from('raid_channels').update({ profile_image_url: image }).eq('id', stored.channelId);
      if (error) console.error('raids: picture update failed:', error.message);
    }
  }

  await broadcastRaidsChange(stored.streamId);
}

async function writeStatus(sb: Sb, streamId: string, status: RaidsStatus): Promise<void> {
  const { error } = await sb
    .from('streams')
    .update({ raids_status: status, raids_status_at: new Date().toISOString() })
    .eq('id', streamId);
  if (error) console.error('raids: status update failed:', error.message);
}

/** Subscribes a channel to raids both ways and records whether it worked. */
export async function connectRaids(sb: Sb, stream: { id: string; twitch_user_id: string }): Promise<RaidsStatus> {
  const ok = await createRaidSubscriptions(stream.twitch_user_id).catch((err) => {
    console.error('raids: subscribe failed:', err);
    return false;
  });
  const status: RaidsStatus = ok ? 'active' : 'stopped';
  await writeStatus(sb, stream.id, status);
  return status;
}

/** Unsubscribes a channel whose module was turned off. Stored raids stay. */
export async function disconnectRaids(sb: Sb, stream: { id: string; twitch_user_id: string }): Promise<RaidsStatus> {
  const removed = await deleteRaidSubscriptions(stream.twitch_user_id).catch(() => false);
  if (!removed) console.error('raids: could not remove subscriptions for', stream.id);
  await writeStatus(sb, stream.id, 'off');
  return 'off';
}

/** Records that Twitch ended a raid subscription, so the page can say so. */
export async function markRaidsRevoked(sb: Sb, condition: unknown): Promise<void> {
  const c = (condition ?? {}) as Record<string, unknown>;
  const userId = text(c.to_broadcaster_user_id) ?? text(c.from_broadcaster_user_id);
  if (!userId) return;
  const { error } = await sb
    .from('streams')
    .update({ raids_status: 'stopped', raids_status_at: new Date().toISOString() })
    .eq('twitch_user_id', userId)
    .eq('raids_enabled', true);
  if (error) console.error('raids: revocation update failed:', error.message);
}

export type RaidsAccess =
  | { ok: true; isStreamer: boolean; status: RaidsStatus; statusAt: string | null; twitchUserId: string }
  | { ok: false; reason: 'disabled' | 'no-twitch' };

/**
 * The streamer and the channel's mods can see raids while the module is on.
 * Whether a mod still moderates the channel is settled before this runs:
 * getSession() re-checks every mod session against Twitch.
 */
export async function getRaidsAccess(sb: Sb, session: Session): Promise<RaidsAccess> {
  const { data: stream } = await sb
    .from('streams')
    .select('twitch_user_id, raids_enabled, raids_status, raids_status_at')
    .eq('id', session.streamId)
    .maybeSingle();
  if (stream?.raids_enabled !== true) return { ok: false, reason: 'disabled' };
  if (!stream.twitch_user_id) return { ok: false, reason: 'no-twitch' };
  return {
    ok: true,
    isStreamer: session.role === 'streamer',
    status: (stream.raids_status ?? 'off') as RaidsStatus,
    statusAt: stream.raids_status_at ?? null,
    twitchUserId: stream.twitch_user_id,
  };
}

export const RAIDS_PAGE_SIZE = 50;

type RaidRow = {
  id: string;
  direction: RaidDirection;
  viewers: number;
  category: string | null;
  stream_title: string | null;
  occurred_at: string;
  source: RaidRecord['source'];
  raid_channels: {
    id: string;
    login: string;
    display_name: string;
    raid_channel_tags?: { tag_id: string }[] | null;
  } | null;
};

export function toRaidRecord(row: RaidRow): RaidRecord {
  return {
    id: row.id,
    direction: row.direction,
    viewers: row.viewers,
    category: row.category,
    streamTitle: row.stream_title,
    occurredAt: new Date(row.occurred_at).toISOString(),
    source: row.source,
    channel: {
      id: row.raid_channels?.id ?? '',
      login: row.raid_channels?.login ?? '',
      displayName: row.raid_channels?.display_name ?? row.raid_channels?.login ?? 'unknown channel',
      tagIds: (row.raid_channels?.raid_channel_tags ?? []).map((t) => t.tag_id),
    },
  };
}

/** One page of the log, newest first. */
export async function listRaids(
  sb: Sb,
  streamId: string,
  opts: { filter: RaidFilter; tagId?: string | null; cursor?: string | null; limit?: number },
): Promise<{ raids: RaidRecord[]; nextCursor: string | null }> {
  const limit = opts.limit ?? RAIDS_PAGE_SIZE;

  // A tag narrows the log to its channels. The raids query is scoped to the
  // stream, so another channel's tag id can only ever match nothing.
  let channelIds: string[] | null = null;
  if (opts.tagId) {
    const { data, error } = await sb.from('raid_channel_tags').select('channel_id').eq('tag_id', opts.tagId);
    if (error) throw new Error(error.message);
    channelIds = (data ?? []).map((r) => r.channel_id as string);
    if (channelIds.length === 0) return { raids: [], nextCursor: null };
  }

  let q = sb
    .from('raids')
    .select(
      'id, direction, viewers, category, stream_title, occurred_at, source, raid_channels(id, login, display_name, raid_channel_tags(tag_id))',
    )
    .eq('stream_id', streamId)
    .order('occurred_at', { ascending: false })
    .order('id', { ascending: false })
    .limit(limit + 1);
  if (opts.filter !== 'all') q = q.eq('direction', opts.filter);
  if (channelIds) q = q.in('channel_id', channelIds);
  const after = decodeRaidCursor(opts.cursor);
  if (after) {
    q = q.or(`occurred_at.lt.${after.occurredAt},and(occurred_at.eq.${after.occurredAt},id.lt.${after.id})`);
  }

  const { data, error } = await q;
  if (error) throw new Error(error.message);
  const rows = ((data ?? []) as unknown as RaidRow[]).map(toRaidRecord);
  const more = rows.length > limit;
  const raids = more ? rows.slice(0, limit) : rows;
  return { raids, nextCursor: more ? encodeRaidCursor(raids[raids.length - 1]) : null };
}

/** Raids and viewers each way over the last SUMMARY_DAYS days. */
export async function summarizeRaids(sb: Sb, streamId: string, now = Date.now()): Promise<RaidSummary> {
  const since = new Date(now - SUMMARY_DAYS * 24 * 60 * 60 * 1000).toISOString();
  const { data, error } = await sb
    .from('raids')
    .select('direction, viewers')
    .eq('stream_id', streamId)
    .gte('occurred_at', since)
    .limit(5000);
  if (error) throw new Error(error.message);
  const summary: RaidSummary = { inCount: 0, inViewers: 0, outCount: 0, outViewers: 0 };
  for (const r of data ?? []) {
    if (r.direction === 'in') {
      summary.inCount++;
      summary.inViewers += r.viewers ?? 0;
    } else {
      summary.outCount++;
      summary.outViewers += r.viewers ?? 0;
    }
  }
  return summary;
}
