// Events (first built as the subathon counter, hence the names), server side:
// a streamer's events, their channels, and the totals. See lib/subathon-reader.ts for where the subs come from.

import crypto from 'crypto';
import { helixGet } from './raids';
import type { Session } from './session';
import type { supabaseAdmin } from './supabase';
import { cleanDesign, defaultDesign } from './subathon-design';
import {
  GOAL_IMAGE_SAVED_PX,
  LOGO_SAVED_PX,
  MAX_EVENTS,
  MAX_SUBATHON_CHANNELS,
  newImageData,
  READER_STALE_MS,
  subathonStatus,
  type ReportedSub,
  type SubathonChannel,
  type SubathonEntry,
  type SubathonEvent,
  type SubathonGoal,
  type SubathonOverlayState,
  type SubathonState,
  type SubathonSummary,
} from './subathon-shared';
import { sanitizeOverlayTheme } from './theme';

type Sb = ReturnType<typeof supabaseAdmin>;

export class SubathonError extends Error {
  constructor(
    public code:
      | 'not-found'
      | 'too-many-events'
      | 'wrong-state'
      | 'no-such-user'
      | 'too-many-channels'
      | 'duplicate'
      | 'bad-image'
      | 'twitch',
    public detail?: string,
  ) {
    super(code);
  }
}

const RECENT_LIMIT = 25;
/** Leeway for Twitch's clock running ahead of ours. */
const CLOCK_SKEW_MS = 60_000;

const EVENT_COLUMNS = 'id, stream_id, title, goals, design, started_at, ended_at, count_key, view_key, created_at';

type EventRow = {
  id: string;
  stream_id: string;
  title: string;
  goals: SubathonGoal[];
  design: unknown;
  started_at: string | null;
  ended_at: string | null;
  count_key: string;
  view_key: string;
  created_at: string;
};

type ChannelRow = { twitch_user_id: string; login: string; display_name: string; last_seen_at: string | null };

const newKey = () => crypto.randomBytes(24).toString('base64url');

/** The streamer only: mods don't see the counting link or change the total. */
export async function canRunSubathon(sb: Sb, session: Session): Promise<boolean> {
  if (session.role !== 'streamer') return false;
  const { data } = await sb.from('streams').select('subathon_enabled').eq('id', session.streamId).maybeSingle();
  return data?.subathon_enabled === true;
}

// ── Reading ────────────────────────────────────────────────────

async function getTotals(sb: Sb, eventId: string): Promise<{ total: number; byChannel: Map<string, number> }> {
  const { data, error } = await sb.rpc('subathon_totals', { p_event_id: eventId });
  if (error) throw new Error(error.message);
  let total = 0;
  const byChannel = new Map<string, number>();
  for (const row of (data ?? []) as { twitch_user_id: string | null; total: number }[]) {
    total += Number(row.total);
    if (row.twitch_user_id) byChannel.set(row.twitch_user_id, Number(row.total));
  }
  return { total, byChannel };
}

async function getChannels(sb: Sb, eventId: string): Promise<ChannelRow[]> {
  const { data, error } = await sb
    .from('subathon_channels')
    .select('twitch_user_id, login, display_name, last_seen_at')
    .eq('event_id', eventId)
    .order('created_at', { ascending: true })
    .order('twitch_user_id', { ascending: true });
  if (error) throw new Error(error.message);
  return (data ?? []) as ChannelRow[];
}

const toChannel = (c: ChannelRow, byChannel: Map<string, number>): SubathonChannel => ({
  id: c.twitch_user_id,
  login: c.login,
  displayName: c.display_name,
  total: byChannel.get(c.twitch_user_id) ?? 0,
});

async function requireEvent(sb: Sb, streamId: string, eventId: string): Promise<EventRow> {
  const { data, error } = await sb
    .from('subathon_events')
    .select(EVENT_COLUMNS)
    .eq('id', eventId)
    .eq('stream_id', streamId)
    .maybeSingle();
  if (error) throw new Error(error.message);
  if (!data) throw new SubathonError('not-found');
  return data as EventRow;
}

/** An event's overlay design, and what it would be without one saved. */
function eventDesign(design: unknown, overlayTheme: unknown) {
  const fallback = defaultDesign(sanitizeOverlayTheme(overlayTheme));
  return { design: design ? cleanDesign(design, fallback) : fallback, defaultDesign: fallback };
}

async function getOverlayTheme(sb: Sb, streamId: string): Promise<unknown> {
  const { data, error } = await sb.from('streams').select('overlay_theme').eq('id', streamId).maybeSingle();
  if (error) throw new Error(error.message);
  return data?.overlay_theme;
}

const isFresh = (lastSeen: string | null) => !!lastSeen && Date.now() - Date.parse(lastSeen) < READER_STALE_MS;

/** All of a stream's events, newest first. */
export async function listEvents(sb: Sb, streamId: string): Promise<SubathonSummary[]> {
  const [events, totals] = await Promise.all([
    sb
      .from('subathon_events')
      .select('id, title, started_at, ended_at, created_at, subathon_channels(last_seen_at)')
      .eq('stream_id', streamId)
      .order('created_at', { ascending: false }),
    sb.rpc('subathon_stream_totals', { p_stream_id: streamId }),
  ]);
  if (events.error) throw new Error(events.error.message);
  if (totals.error) throw new Error(totals.error.message);
  const byEvent = new Map(
    ((totals.data ?? []) as { event_id: string; total: number }[]).map((r) => [r.event_id, Number(r.total)]),
  );
  return ((events.data ?? []) as (Omit<EventRow, 'design'> & { subathon_channels: { last_seen_at: string | null }[] })[]).map(
    (e) => ({
      id: e.id,
      title: e.title,
      status: subathonStatus(e),
      createdAt: e.created_at,
      endedAt: e.ended_at,
      total: byEvent.get(e.id) ?? 0,
      channelCount: e.subathon_channels.length,
      beingRead: e.subathon_channels.every((c) => isFresh(c.last_seen_at)),
    }),
  );
}

export async function getEventState(sb: Sb, streamId: string, eventId: string): Promise<SubathonState> {
  const row = await requireEvent(sb, streamId, eventId);
  const [channels, totals, recent, theme] = await Promise.all([
    getChannels(sb, row.id),
    getTotals(sb, row.id),
    sb.rpc('subathon_recent', { p_event_id: row.id, p_limit: RECENT_LIMIT }),
    getOverlayTheme(sb, streamId),
  ]);
  if (recent.error) throw new Error(recent.error.message);

  const event: SubathonEvent = {
    id: row.id,
    title: row.title,
    goals: row.goals,
    status: subathonStatus(row),
    startedAt: row.started_at,
    endedAt: row.ended_at,
    total: totals.total,
    channels: channels.map((c) => ({ ...toChannel(c, totals.byChannel), beingRead: isFresh(c.last_seen_at) })),
    recent: ((recent.data ?? []) as Record<string, unknown>[]).map(
      (r) =>
        ({
          id: r.id,
          channelId: r.twitch_user_id,
          kind: r.kind,
          tier: r.tier,
          amount: r.amount,
          userName: r.user_name,
          at: r.occurred_at,
        }) as SubathonEntry,
    ),
    countKey: row.count_key,
    viewKey: row.view_key,
  };
  return { event, ...eventDesign(row.design, theme) };
}

/** The event an overlay link opens, while its stream still has the module. */
async function eventByToken(sb: Sb, token: string) {
  // The two keys are random and unique, so at most one of these matches. Two
  // lookups rather than an or() filter: the token comes straight off the URL.
  for (const column of ['view_key', 'count_key'] as const) {
    const { data, error } = await sb
      .from('subathon_events')
      .select(`${EVENT_COLUMNS}, streams!inner(approved, subathon_enabled, overlay_theme)`)
      .eq(column, token)
      .maybeSingle();
    if (error) throw new Error(error.message);
    if (!data) continue;
    const row = data as unknown as EventRow & {
      streams: { approved: boolean | null; subathon_enabled: boolean | null; overlay_theme: unknown };
    };
    if (row.streams.subathon_enabled !== true || row.streams.approved === false) return null;
    const { design } = eventDesign(row.design, row.streams.overlay_theme);
    return { event: row as EventRow, canCount: column === 'count_key', design };
  }
  return null;
}

export async function getOverlayState(sb: Sb, token: string): Promise<SubathonOverlayState | null> {
  const found = await eventByToken(sb, token);
  if (!found) return null;
  const { event, canCount, design } = found;
  const [channels, totals] = await Promise.all([getChannels(sb, event.id), getTotals(sb, event.id)]);
  return {
    eventId: event.id,
    title: event.title,
    goals: event.goals,
    status: subathonStatus(event),
    total: totals.total,
    channels: channels.map((c) => toChannel(c, totals.byChannel)),
    design,
    canCount,
  };
}

// ── Counting ───────────────────────────────────────────────────

/**
 * Saves what a reader saw. Subs from outside the event's run, or from a
 * channel not in it, are dropped; ones another copy already reported are
 * skipped by the unique key. Returns null if the link can't count.
 */
export async function recordReport(
  sb: Sb,
  token: string,
  subs: ReportedSub[],
  joined: string[],
): Promise<{ eventId: string; recorded: number } | null> {
  const found = await eventByToken(sb, token);
  if (!found?.canCount) return null;
  const { event } = found;

  if (joined.length > 0) {
    const { error } = await sb
      .from('subathon_channels')
      .update({ last_seen_at: new Date().toISOString() })
      .eq('event_id', event.id)
      .in('twitch_user_id', joined);
    // Only the "being read" light depends on this; the subs matter more.
    if (error) console.error('subathon: heartbeat failed:', error.message);
  }

  if (subs.length === 0 || !event.started_at) return { eventId: event.id, recorded: 0 };
  const from = Date.parse(event.started_at);
  const to = event.ended_at ? Date.parse(event.ended_at) : Date.now() + CLOCK_SKEW_MS;
  const known = new Set((await getChannels(sb, event.id)).map((c) => c.twitch_user_id));
  // By key: one insert can't mention the same row twice.
  const rows = new Map(
    subs
      .filter((s) => s.at >= from && s.at <= to && known.has(s.channelId))
      .map((s) => [
        s.key,
        {
          event_id: event.id,
          twitch_user_id: s.channelId,
          event_key: s.key,
          kind: s.kind,
          tier: s.tier,
          amount: s.amount,
          gift_id: s.giftId,
          user_login: s.userLogin,
          user_name: s.userName,
          occurred_at: new Date(s.at).toISOString(),
        },
      ]),
  );
  if (rows.size === 0) return { eventId: event.id, recorded: 0 };

  const { data, error } = await sb
    .from('subathon_subs')
    .upsert([...rows.values()], { onConflict: 'event_id,event_key', ignoreDuplicates: true })
    .select('id');
  if (error) throw new Error(error.message);
  return { eventId: event.id, recorded: data?.length ?? 0 };
}

// ── The streamer's changes ─────────────────────────────────────

type TwitchUser = { id: string; login: string; displayName: string };

async function lookupChannel(login: string): Promise<TwitchUser> {
  let user: Record<string, unknown> | null;
  try {
    user = await helixGet('users', { login });
  } catch (err) {
    console.error('subathon: user lookup failed:', err);
    throw new SubathonError('twitch');
  }
  if (typeof user?.id !== 'string' || typeof user.login !== 'string') throw new SubathonError('no-such-user', login);
  return {
    id: user.id,
    login: user.login.toLowerCase(),
    displayName: typeof user.display_name === 'string' && user.display_name ? user.display_name : user.login,
  };
}

const channelRow = (eventId: string, u: TwitchUser) => ({
  event_id: eventId,
  twitch_user_id: u.id,
  login: u.login,
  display_name: u.displayName,
});

/** Whether a decoded picture is a PNG no bigger than the control page makes. */
function isSmallPng(png: Buffer, maxSide: number): boolean {
  if (png.length < 24 || png.toString('latin1', 0, 8) !== '\x89PNG\r\n\x1a\n') return false;
  const side = (at: number) => png.readUInt32BE(at);
  return side(16) >= 1 && side(16) <= maxSide && side(20) >= 1 && side(20) <= maxSide;
}

type ImageRow = { id: string; png_base64: string };

/** A new picture's row, from its base64. */
function imageRow(data: string, maxSide: number): ImageRow {
  if (!isSmallPng(Buffer.from(data, 'base64'), maxSide)) throw new SubathonError('bad-image');
  return { id: crypto.randomUUID(), png_base64: data };
}

/** Gives new pictures an id. `saved`: ids the event's goals already have; a picture
 *  that isn't one of them was replaced in another tab, and is dropped. */
function splitImages(goals: SubathonGoal[], saved: Set<string>): { goals: SubathonGoal[]; images: ImageRow[] } {
  const images: ImageRow[] = [];
  const out = goals.map(({ label, total, image }): SubathonGoal => {
    if (!image) return { label, total };
    const data = newImageData(image);
    if (data === null) return saved.has(image) ? { label, total, image } : { label, total };
    const row = imageRow(data, GOAL_IMAGE_SAVED_PX);
    images.push(row);
    return { label, total, image: row.id };
  });
  return { goals: out, images };
}

async function insertImages(sb: Sb, eventId: string, images: ImageRow[]): Promise<void> {
  if (images.length === 0) return;
  const { error } = await sb.from('subathon_images').insert(images.map((i) => ({ ...i, event_id: eventId })));
  if (error) throw new Error(error.message);
}

/** Clears out pictures nothing shows anymore. */
async function deleteImages(sb: Sb, ids: string[]): Promise<void> {
  if (ids.length === 0) return;
  const { error } = await sb.from('subathon_images').delete().in('id', ids);
  // Harmless leftovers: they go when the event does.
  if (error) console.error('subathon: image cleanup failed:', error.message);
}

async function imageData(sb: Sb, id: string): Promise<string | null> {
  const { data, error } = await sb.from('subathon_images').select('png_base64').eq('id', id).maybeSingle();
  if (error) throw new Error(error.message);
  return data ? data.png_base64 : null;
}

export async function getImage(sb: Sb, id: string): Promise<Buffer | null> {
  const data = await imageData(sb, id);
  return data === null ? null : Buffer.from(data, 'base64');
}

type SavedDesign = { logo?: string; logoSide?: string } & Record<string, unknown>;

/** A design for another event, with its own copy of the logo: a picture is
 *  deleted along with the event it belongs to. */
async function copyDesign(sb: Sb, design: SavedDesign): Promise<{ design: SavedDesign; images: ImageRow[] }> {
  const { logo, ...rest } = design;
  const data = logo ? await imageData(sb, logo) : null;
  if (data === null) return { design: rest, images: [] };
  const id = crypto.randomUUID();
  return { design: { ...rest, logo: id }, images: [{ id, png_base64: data }] };
}

export async function createEvent(
  sb: Sb,
  streamId: string,
  input: { title: string; goals: SubathonGoal[]; logins: string[] },
): Promise<string> {
  const { goals, images } = splitImages(input.goals, new Set());
  const { data: existing, error: listErr } = await sb
    .from('subathon_events')
    .select('design')
    .eq('stream_id', streamId)
    .order('created_at', { ascending: false });
  if (listErr) throw new Error(listErr.message);
  if ((existing ?? []).length >= MAX_EVENTS) throw new SubathonError('too-many-events');
  // Starts as a copy of the newest event's look, then goes its own way.
  const newest = existing?.[0]?.design as SavedDesign | null | undefined;
  const copy = newest ? await copyDesign(sb, newest) : { design: null, images: [] };
  const users = await Promise.all([...new Set(input.logins)].map(lookupChannel));
  const { data, error } = await sb
    .from('subathon_events')
    .insert({ stream_id: streamId, title: input.title, goals, design: copy.design, count_key: newKey(), view_key: newKey() })
    .select('id')
    .single();
  if (error) throw new Error(error.message);
  // Spaced a millisecond apart so they list in the order they were typed.
  const base = Date.now();
  const rows = users.map((u, i) => ({ ...channelRow(data.id, u), created_at: new Date(base + i).toISOString() }));
  try {
    const { error: channelErr } = await sb.from('subathon_channels').insert(rows);
    if (channelErr) throw new Error(channelErr.message);
    await insertImages(sb, data.id, [...images, ...copy.images]);
  } catch (err) {
    await sb.from('subathon_events').delete().eq('id', data.id);
    throw err;
  }
  return data.id;
}

export type EventChange = { action?: 'start' | 'stop' | 'reopen'; title?: string; goals?: SubathonGoal[] };

export async function updateEvent(sb: Sb, streamId: string, eventId: string, change: EventChange): Promise<string> {
  const event = await requireEvent(sb, streamId, eventId);
  const now = new Date().toISOString();
  const patch: Record<string, unknown> = {};
  if (change.title !== undefined) patch.title = change.title;

  const status = subathonStatus(event);
  if (change.action === 'start') {
    if (status !== 'ready') throw new SubathonError('wrong-state');
    patch.started_at = now;
  } else if (change.action === 'stop') {
    if (status !== 'live') throw new SubathonError('wrong-state');
    patch.ended_at = now;
  } else if (change.action === 'reopen') {
    if (status !== 'ended') throw new SubathonError('wrong-state');
    patch.ended_at = null;
  }
  let unused: string[] = [];
  if (change.goals !== undefined) {
    const saved = event.goals.flatMap((g) => g.image ?? []);
    const { goals, images } = splitImages(change.goals, new Set(saved));
    await insertImages(sb, event.id, images);
    patch.goals = goals;
    unused = saved.filter((id) => !goals.some((g) => g.image === id));
  }
  const { error } = await sb.from('subathon_events').update(patch).eq('id', event.id);
  if (error) throw new Error(error.message);
  await deleteImages(sb, unused);
  return event.id;
}

/** Sets the design of the event's overlays, or clears all but its logo. */
export async function saveDesign(sb: Sb, streamId: string, eventId: string, raw: object | null): Promise<string> {
  const event = await requireEvent(sb, streamId, eventId);
  const before = (event.design ?? {}) as SavedDesign;
  let design: SavedDesign | null;
  if (raw) {
    const { logo, ...rest } = cleanDesign(raw, eventDesign(null, await getOverlayTheme(sb, streamId)).defaultDesign);
    design = rest;
    const data = logo ? newImageData(logo) : null;
    if (data !== null) {
      const row = imageRow(data, LOGO_SAVED_PX);
      await insertImages(sb, event.id, [row]);
      design.logo = row.id;
    } else if (logo && logo === before.logo) {
      // Any other id was replaced in another tab, or isn't this event's.
      design.logo = logo;
    }
  } else {
    // What's missing here follows the main overlay, as with no design at all.
    design = before.logo ? { logo: before.logo, logoSide: before.logoSide } : null;
  }
  const { error } = await sb.from('subathon_events').update({ design }).eq('id', event.id);
  if (error) throw new Error(error.message);
  if (before.logo && before.logo !== design?.logo) await deleteImages(sb, [before.logo]);
  return event.id;
}

export async function deleteEvent(sb: Sb, streamId: string, eventId: string): Promise<string> {
  const { data, error } = await sb
    .from('subathon_events')
    .delete()
    .eq('id', eventId)
    .eq('stream_id', streamId)
    .select('id');
  if (error) throw new Error(error.message);
  if (!data?.length) throw new SubathonError('not-found');
  return eventId;
}

export async function addEventChannel(sb: Sb, streamId: string, eventId: string, login: string): Promise<string> {
  const event = await requireEvent(sb, streamId, eventId);
  const channels = await getChannels(sb, event.id);
  if (channels.length >= MAX_SUBATHON_CHANNELS) throw new SubathonError('too-many-channels');
  const user = await lookupChannel(login);
  const { error } = await sb.from('subathon_channels').insert(channelRow(event.id, user));
  if (error) {
    if (error.code === '23505') throw new SubathonError('duplicate');
    throw new Error(error.message);
  }
  return event.id;
}

/** Takes the channel's subs out of the total with it. */
export async function removeEventChannel(
  sb: Sb,
  streamId: string,
  eventId: string,
  channelId: string,
): Promise<string> {
  const event = await requireEvent(sb, streamId, eventId);
  const { error } = await sb
    .from('subathon_channels')
    .delete()
    .eq('event_id', event.id)
    .eq('twitch_user_id', channelId);
  if (error) throw new Error(error.message);
  return event.id;
}

export async function adjustTotal(
  sb: Sb,
  session: Session,
  eventId: string,
  input: { channelId: string | null; amount: number },
): Promise<string> {
  const event = await requireEvent(sb, session.streamId, eventId);
  const { error } = await sb.from('subathon_subs').insert({
    event_id: event.id,
    twitch_user_id: input.channelId,
    event_key: `manual:${crypto.randomUUID()}`,
    kind: 'manual',
    amount: input.amount,
    user_name: session.displayName,
    occurred_at: new Date().toISOString(),
  });
  if (error) {
    if (error.code === '23503') throw new SubathonError('not-found');
    throw new Error(error.message);
  }
  return event.id;
}
