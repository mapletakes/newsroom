import { afterEach, describe, expect, it, vi } from 'vitest';

vi.mock('./twitch-eventsub', () => ({ getAppAccessToken: vi.fn(async () => 'token') }));
vi.mock('./raids', () => ({
  helixGet: vi.fn(),
  twitchImageUrl: () => null,
}));

import { fetchLiveStreams, getPickerCandidates } from './raid-picker';

afterEach(() => vi.unstubAllGlobals());

const row = (id: string, over: Record<string, unknown> = {}) => ({
  id: `c-${id}`,
  twitch_user_id: id,
  login: `user${id}`,
  display_name: `User${id}`,
  profile_image_url: null,
  notes: '',
  no_suggest: false,
  last_category: null,
  added_by: 'raid',
  times_raided_out: 0,
  last_raided_out_at: null,
  times_raided_in: 0,
  last_raided_in_at: null,
  raid_channel_tags: [{ tag_id: 'animals' }],
  ...over,
});

function sbWith(rows: unknown[]) {
  const chain: Record<string, unknown> = {};
  chain.select = () => chain;
  chain.eq = () => chain;
  chain.limit = async () => ({ data: rows, error: null });
  return { from: () => chain } as never;
}

function stubStreams(liveIds: string[]) {
  const calls: URL[] = [];
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: URL) => {
      calls.push(input);
      const asked = input.searchParams.getAll('user_id');
      return new Response(
        JSON.stringify({
          data: asked
            .filter((id) => liveIds.includes(id))
            .map((id) => ({
              user_id: id,
              game_name: 'Animals & Nature',
              title: 'otters',
              viewer_count: 12,
              started_at: '2026-12-10T00:00:00Z',
            })),
        }),
        { status: 200 },
      );
    }),
  );
  return calls;
}

describe('fetchLiveStreams', () => {
  it('asks Twitch 100 channels at a time', async () => {
    const ids = Array.from({ length: 250 }, (_, i) => String(i));
    const calls = stubStreams(['5', '150']);
    const live = await fetchLiveStreams(ids);
    expect(calls).toHaveLength(3);
    expect(calls.map((u) => u.searchParams.getAll('user_id').length)).toEqual([100, 100, 50]);
    expect([...live.keys()].sort()).toEqual(['150', '5']);
  });

  it('throws rather than report nobody live when Twitch refuses', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response('', { status: 500 })));
    await expect(fetchLiveStreams(['1'])).rejects.toThrow();
  });
});

describe('getPickerCandidates', () => {
  const now = Date.parse('2026-12-10T12:00:00.000Z');

  it('offers only live, eligible channels, heaviest first, and counts the rest', async () => {
    stubStreams(['1', '2', '3', '4']);
    const result = await getPickerCandidates(
      sbWith([
        row('1', { times_raided_out: 2, last_raided_out_at: '2026-11-30T12:00:00Z' }), // 10 days → weight 10
        row('2'), // never → 30
        row('3', { last_raided_out_at: '2026-12-08T12:00:00Z' }), // inside cooldown
        row('4', { no_suggest: true }),
        row('5'), // offline
        row('6', { raid_channel_tags: [] }), // not tagged
      ]),
      's1',
      { tagIds: ['animals'], cooldownDays: 7, now },
    );

    expect(result.candidates.map((c) => [c.channel.login, c.weight])).toEqual([
      ['user2', 30],
      ['user1', 10],
    ]);
    expect(result.candidates[0].live).toEqual({
      category: 'Animals & Nature',
      title: 'otters',
      viewers: 12,
      startedAt: '2026-12-10T00:00:00Z',
    });
    expect(result.matched).toBe(5);
    expect(result.skipped).toEqual({ cooldown: 1, noSuggest: 1, offline: 1 });
    expect(result.candidates[0].channel).not.toHaveProperty('twitchUserId');
  });
});
