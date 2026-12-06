// The raid channel directory: everyone a streamer has raided or been raided
// by (plus channels added by hand), with their tags, notes and the "don't
// suggest" switch. The streamer and all their mods may edit it.
//
// Every function takes the stream id and scopes each read and write to it: a
// channel or tag id from the request is only ever acted on if it's this
// stream's.

import type { supabaseAdmin } from './supabase';
import { helixGet, twitchImageUrl } from './raids';
import {
  NOTES_MAX,
  type RaidChannel,
  type RaidDirectory,
  type RaidTag,
  type TagColor,
} from './raids-shared';

type Sb = ReturnType<typeof supabaseAdmin>;

export class DirectoryError extends Error {
  constructor(
    public code: 'not-found' | 'bad-request' | 'duplicate' | 'has-raids' | 'no-such-user' | 'twitch',
    message?: string,
  ) {
    super(message ?? code);
  }
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export const isUuid = (v: unknown): v is string => typeof v === 'string' && UUID.test(v);

// Plenty for one streamer's raid history; the page filters and sorts locally.
const DIRECTORY_LIMIT = 2000;

export const CHANNEL_COLUMNS =
  'id, login, display_name, profile_image_url, notes, no_suggest, last_category, added_by, times_raided_out, last_raided_out_at, times_raided_in, last_raided_in_at, raid_channel_tags(tag_id)';

export type ChannelRow = {
  id: string;
  login: string;
  display_name: string;
  profile_image_url: string | null;
  notes: string | null;
  no_suggest: boolean | null;
  last_category: string | null;
  added_by: string | null;
  times_raided_out: number | null;
  last_raided_out_at: string | null;
  times_raided_in: number | null;
  last_raided_in_at: string | null;
  raid_channel_tags: { tag_id: string }[] | null;
};

const iso = (v: string | null) => (v ? new Date(v).toISOString() : null);

export function toRaidChannel(row: ChannelRow): RaidChannel {
  return {
    id: row.id,
    login: row.login,
    displayName: row.display_name || row.login,
    profileImageUrl: twitchImageUrl(row.profile_image_url),
    notes: row.notes ?? '',
    noSuggest: row.no_suggest === true,
    lastCategory: row.last_category,
    addedBy: row.added_by === 'manual' ? 'manual' : 'raid',
    timesOut: row.times_raided_out ?? 0,
    lastOutAt: iso(row.last_raided_out_at),
    timesIn: row.times_raided_in ?? 0,
    lastInAt: iso(row.last_raided_in_at),
    tagIds: (row.raid_channel_tags ?? []).map((t) => t.tag_id),
  };
}

type TagRow = { id: string; name: string; color: string | null };

const toRaidTag = (row: TagRow): RaidTag => ({
  id: row.id,
  name: row.name,
  color: (row.color as TagColor | null) ?? null,
});

export async function listTags(sb: Sb, streamId: string): Promise<RaidTag[]> {
  const { data, error } = await sb.from('raid_tags').select('id, name, color').eq('stream_id', streamId);
  if (error) throw new Error(error.message);
  return ((data ?? []) as TagRow[])
    .map(toRaidTag)
    .sort((a, b) => a.name.localeCompare(b.name, undefined, { sensitivity: 'base' }));
}

export async function getDirectory(sb: Sb, streamId: string): Promise<RaidDirectory> {
  const [{ data, error }, tags] = await Promise.all([
    sb.from('raid_channels').select(CHANNEL_COLUMNS).eq('stream_id', streamId).limit(DIRECTORY_LIMIT),
    listTags(sb, streamId),
  ]);
  if (error) throw new Error(error.message);
  return { channels: ((data ?? []) as unknown as ChannelRow[]).map(toRaidChannel), tags };
}

async function getChannel(sb: Sb, streamId: string, channelId: string): Promise<RaidChannel> {
  if (!isUuid(channelId)) throw new DirectoryError('not-found');
  const { data, error } = await sb
    .from('raid_channels')
    .select(CHANNEL_COLUMNS)
    .eq('stream_id', streamId)
    .eq('id', channelId)
    .maybeSingle();
  if (error) throw new Error(error.message);
  if (!data) throw new DirectoryError('not-found');
  return toRaidChannel(data as unknown as ChannelRow);
}

/**
 * Adds a channel to the directory by Twitch username, so it can be tagged
 * before the first raid. A channel that's already there is returned as is.
 */
export async function addChannel(sb: Sb, streamId: string, login: string): Promise<RaidChannel> {
  let user: Record<string, unknown> | null;
  try {
    user = await helixGet('users', { login });
  } catch (err) {
    console.error('raids: user lookup failed:', err);
    throw new DirectoryError('twitch');
  }
  const id = typeof user?.id === 'string' ? user.id : null;
  const userLogin = typeof user?.login === 'string' ? user.login : null;
  if (!id || !userLogin) throw new DirectoryError('no-such-user');

  const { data: existing, error: findErr } = await sb
    .from('raid_channels')
    .select('id')
    .eq('stream_id', streamId)
    .eq('twitch_user_id', id)
    .maybeSingle();
  if (findErr) throw new Error(findErr.message);
  if (existing) return getChannel(sb, streamId, existing.id);

  const { data, error } = await sb
    .from('raid_channels')
    .insert({
      stream_id: streamId,
      twitch_user_id: id,
      login: userLogin.toLowerCase(),
      display_name: typeof user?.display_name === 'string' && user.display_name ? user.display_name : userLogin,
      profile_image_url: twitchImageUrl(user?.profile_image_url),
      added_by: 'manual',
    })
    .select(CHANNEL_COLUMNS)
    .single();
  if (error) {
    // Lost a race with a raid or another mod adding the same channel.
    if (error.code === '23505') {
      const { data: again } = await sb
        .from('raid_channels')
        .select('id')
        .eq('stream_id', streamId)
        .eq('twitch_user_id', id)
        .maybeSingle();
      if (again) return getChannel(sb, streamId, again.id);
    }
    throw new Error(error.message);
  }
  return toRaidChannel(data as unknown as ChannelRow);
}

export type ChannelPatch = { notes?: string; noSuggest?: boolean; tagIds?: string[] };

/** Reads a channel edit from a request body; throws bad-request on anything off. */
export function parseChannelPatch(body: unknown): ChannelPatch {
  if (!body || typeof body !== 'object') throw new DirectoryError('bad-request');
  const b = body as Record<string, unknown>;
  const patch: ChannelPatch = {};
  if ('notes' in b) {
    if (typeof b.notes !== 'string' || b.notes.length > NOTES_MAX) throw new DirectoryError('bad-request', 'notes');
    patch.notes = b.notes;
  }
  if ('noSuggest' in b) {
    if (typeof b.noSuggest !== 'boolean') throw new DirectoryError('bad-request', 'noSuggest');
    patch.noSuggest = b.noSuggest;
  }
  if ('tagIds' in b) {
    if (!Array.isArray(b.tagIds) || b.tagIds.length > 100 || !b.tagIds.every(isUuid)) {
      throw new DirectoryError('bad-request', 'tagIds');
    }
    patch.tagIds = [...new Set(b.tagIds as string[])];
  }
  if (Object.keys(patch).length === 0) throw new DirectoryError('bad-request');
  return patch;
}

export async function updateChannel(
  sb: Sb,
  streamId: string,
  channelId: string,
  patch: ChannelPatch,
): Promise<RaidChannel> {
  await getChannel(sb, streamId, channelId);

  if (patch.notes !== undefined || patch.noSuggest !== undefined) {
    const { error } = await sb
      .from('raid_channels')
      .update({
        ...(patch.notes !== undefined ? { notes: patch.notes } : {}),
        ...(patch.noSuggest !== undefined ? { no_suggest: patch.noSuggest } : {}),
        updated_at: new Date().toISOString(),
      })
      .eq('stream_id', streamId)
      .eq('id', channelId);
    if (error) throw new Error(error.message);
  }

  if (patch.tagIds) {
    const wanted = patch.tagIds;
    if (wanted.length > 0) {
      const { data: owned, error } = await sb
        .from('raid_tags')
        .select('id')
        .eq('stream_id', streamId)
        .in('id', wanted);
      if (error) throw new Error(error.message);
      if ((owned ?? []).length !== wanted.length) throw new DirectoryError('bad-request', 'unknown tag');
    }

    // Replace the set: drop what's no longer wanted, add what's new.
    let del = sb.from('raid_channel_tags').delete().eq('channel_id', channelId);
    if (wanted.length > 0) del = del.not('tag_id', 'in', `(${wanted.join(',')})`);
    const { error: delErr } = await del;
    if (delErr) throw new Error(delErr.message);
    if (wanted.length > 0) {
      const { error: insErr } = await sb
        .from('raid_channel_tags')
        .upsert(
          wanted.map((tag_id) => ({ channel_id: channelId, tag_id })),
          { onConflict: 'channel_id,tag_id', ignoreDuplicates: true },
        );
      if (insErr) throw new Error(insErr.message);
    }
  }

  return getChannel(sb, streamId, channelId);
}

/** Removes a channel added by hand. Channels with raids stay: their history
 *  is the point of the log. */
export async function deleteChannel(sb: Sb, streamId: string, channelId: string): Promise<void> {
  const channel = await getChannel(sb, streamId, channelId);
  if (channel.timesIn + channel.timesOut > 0) throw new DirectoryError('has-raids');
  const { error } = await sb.from('raid_channels').delete().eq('stream_id', streamId).eq('id', channelId);
  if (error) throw new Error(error.message);
}

export async function createTag(
  sb: Sb,
  streamId: string,
  tag: { name: string; color: TagColor | null },
): Promise<RaidTag> {
  const { data, error } = await sb
    .from('raid_tags')
    .insert({ stream_id: streamId, name: tag.name, color: tag.color })
    .select('id, name, color')
    .single();
  if (error) {
    if (error.code === '23505') throw new DirectoryError('duplicate');
    throw new Error(error.message);
  }
  return toRaidTag(data as TagRow);
}

export async function updateTag(
  sb: Sb,
  streamId: string,
  tagId: string,
  patch: { name?: string; color?: TagColor | null },
): Promise<RaidTag> {
  if (!isUuid(tagId)) throw new DirectoryError('not-found');
  const { data, error } = await sb
    .from('raid_tags')
    .update(patch)
    .eq('stream_id', streamId)
    .eq('id', tagId)
    .select('id, name, color')
    .maybeSingle();
  if (error) {
    if (error.code === '23505') throw new DirectoryError('duplicate');
    throw new Error(error.message);
  }
  if (!data) throw new DirectoryError('not-found');
  return toRaidTag(data as TagRow);
}

/** Deletes a tag; it comes off every channel that had it. */
export async function deleteTag(sb: Sb, streamId: string, tagId: string): Promise<void> {
  if (!isUuid(tagId)) throw new DirectoryError('not-found');
  const { data, error } = await sb
    .from('raid_tags')
    .delete()
    .eq('stream_id', streamId)
    .eq('id', tagId)
    .select('id');
  if (error) throw new Error(error.message);
  if (!data || data.length === 0) throw new DirectoryError('not-found');
}
