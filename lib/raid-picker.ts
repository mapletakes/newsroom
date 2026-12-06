// The raid picker: which tagged channels are live right now and fair game,
// each with a weight so the page can pick one at random, favouring channels
// we haven't raided in a while.
//
// Twitch only tells us who's live by asking, so this reads the directory,
// drops the channels the rules rule out (don't suggest, raided within the
// cooldown), and asks Twitch about the rest, 100 at a time.

import type { supabaseAdmin } from './supabase';
import { CHANNEL_COLUMNS, toRaidChannel, type ChannelRow } from './raid-directory';
import { eligibleChannels, pickWeight, type LiveCandidate, type PickerResult } from './raids-shared';
import { getAppAccessToken } from './twitch-eventsub';

type Sb = ReturnType<typeof supabaseAdmin>;

const BATCH = 100; // Twitch's cap on user_id per Get Streams request
const DIRECTORY_LIMIT = 2000;
const TIMEOUT_MS = 8000;

export type LiveStream = { userId: string; category: string | null; title: string | null; viewers: number; startedAt: string | null };

/** Which of these Twitch users are live. Throws if Twitch can't be asked, so
 *  a failure never reads as "nobody's live". */
export async function fetchLiveStreams(userIds: string[]): Promise<Map<string, LiveStream>> {
  const live = new Map<string, LiveStream>();
  if (userIds.length === 0) return live;
  const token = await getAppAccessToken();
  const headers = { Authorization: `Bearer ${token}`, 'Client-Id': process.env.NEXT_PUBLIC_TWITCH_CLIENT_ID! };

  const batches: string[][] = [];
  for (let i = 0; i < userIds.length; i += BATCH) batches.push(userIds.slice(i, i + BATCH));

  await Promise.all(
    batches.map(async (ids) => {
      const u = new URL('https://api.twitch.tv/helix/streams');
      for (const id of ids) u.searchParams.append('user_id', id);
      u.searchParams.set('type', 'live');
      u.searchParams.set('first', String(BATCH));
      const r = await fetch(u, { headers, signal: AbortSignal.timeout(TIMEOUT_MS) });
      if (!r.ok) throw new Error(`Twitch streams lookup failed: ${r.status}`);
      const data = await r.json();
      for (const s of data.data ?? []) {
        if (typeof s.user_id !== 'string') continue;
        live.set(s.user_id, {
          userId: s.user_id,
          category: typeof s.game_name === 'string' && s.game_name ? s.game_name : null,
          title: typeof s.title === 'string' && s.title ? s.title : null,
          viewers: typeof s.viewer_count === 'number' ? s.viewer_count : 0,
          startedAt: typeof s.started_at === 'string' ? s.started_at : null,
        });
      }
    }),
  );
  return live;
}

/** Live, eligible channels with any of `tagIds` (all channels when empty),
 *  heaviest first. */
export async function getPickerCandidates(
  sb: Sb,
  streamId: string,
  opts: { tagIds: string[]; cooldownDays: number; now?: number },
): Promise<PickerResult> {
  const now = opts.now ?? Date.now();
  const { data, error } = await sb
    .from('raid_channels')
    .select(`${CHANNEL_COLUMNS}, twitch_user_id`)
    .eq('stream_id', streamId)
    .limit(DIRECTORY_LIMIT);
  if (error) throw new Error(error.message);

  const rows = (data ?? []) as unknown as (ChannelRow & { twitch_user_id: string })[];
  const channels = rows.map((r) => ({ ...toRaidChannel(r), twitchUserId: r.twitch_user_id }));
  const { eligible, matched, skipped } = eligibleChannels(channels, {
    tagIds: opts.tagIds,
    cooldownDays: opts.cooldownDays,
    now,
  });

  const live = await fetchLiveStreams(eligible.map((c) => c.twitchUserId));
  const candidates: LiveCandidate[] = [];
  for (const { twitchUserId, ...channel } of eligible) {
    const stream = live.get(twitchUserId);
    if (!stream) continue;
    candidates.push({
      channel,
      live: { category: stream.category, title: stream.title, viewers: stream.viewers, startedAt: stream.startedAt },
      weight: pickWeight(channel.lastOutAt, now),
    });
  }
  candidates.sort((a, b) => b.weight - a.weight || a.channel.displayName.localeCompare(b.channel.displayName));

  return {
    candidates,
    matched,
    skipped: { ...skipped, offline: eligible.length - candidates.length },
    checkedAt: new Date(now).toISOString(),
  };
}
