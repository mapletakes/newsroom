import { describe, expect, it, vi } from 'vitest';

vi.mock('./raids', () => ({
  helixGet: vi.fn(),
  twitchImageUrl: (v: unknown) =>
    typeof v === 'string' && v.startsWith('https://static-cdn.jtvnw.net/') ? v : null,
}));

import { DirectoryError, deleteChannel, parseChannelPatch, toRaidChannel } from './raid-directory';

const TAG = '0f8b3c1e-1234-4abc-9def-0123456789ab';

describe('parseChannelPatch', () => {
  it('takes notes, the suggest switch and a deduplicated tag set', () => {
    expect(parseChannelPatch({ notes: 'hi', noSuggest: true, tagIds: [TAG, TAG] })).toEqual({
      notes: 'hi',
      noSuggest: true,
      tagIds: [TAG],
    });
    expect(parseChannelPatch({ tagIds: [] })).toEqual({ tagIds: [] });
  });

  it('refuses anything off', () => {
    for (const body of [null, {}, { notes: 5 }, { notes: 'x'.repeat(1001) }, { noSuggest: 'yes' }, { tagIds: ['nope'] }, { tagIds: TAG }]) {
      expect(() => parseChannelPatch(body)).toThrow(DirectoryError);
    }
  });
});

describe('toRaidChannel', () => {
  it('maps a row and drops a picture from anywhere but Twitch', () => {
    const c = toRaidChannel({
      id: 'c1',
      login: 'cats',
      display_name: 'Cats',
      profile_image_url: 'https://evil.test/a.png',
      notes: null,
      no_suggest: null,
      last_category: 'Animals & Nature',
      added_by: 'manual',
      times_raided_out: 2,
      last_raided_out_at: '2026-12-01T00:00:00+00:00',
      times_raided_in: null,
      last_raided_in_at: null,
      raid_channel_tags: [{ tag_id: TAG }],
    });
    expect(c).toEqual({
      id: 'c1',
      login: 'cats',
      displayName: 'Cats',
      profileImageUrl: null,
      notes: '',
      noSuggest: false,
      lastCategory: 'Animals & Nature',
      addedBy: 'manual',
      timesOut: 2,
      lastOutAt: '2026-12-01T00:00:00.000Z',
      timesIn: 0,
      lastInAt: null,
      tagIds: [TAG],
    });
  });
});

function channelSb(row: Record<string, unknown> | null) {
  const deleted: unknown[] = [];
  const sb = {
    from() {
      const chain: Record<string, unknown> = {};
      chain.select = () => chain;
      chain.eq = () => chain;
      chain.maybeSingle = async () => ({ data: row, error: null });
      chain.delete = () => {
        deleted.push(true);
        const d: Record<string, unknown> = {};
        d.eq = () => d;
        d.then = (res: (v: unknown) => void) => res({ error: null });
        return d;
      };
      return chain;
    },
  };
  return { sb: sb as never, deleted };
}

const row = (over: Record<string, unknown>) => ({
  id: TAG,
  login: 'cats',
  display_name: 'Cats',
  times_raided_out: 0,
  times_raided_in: 0,
  raid_channel_tags: [],
  ...over,
});

describe('deleteChannel', () => {
  it('removes a channel that was never raided', async () => {
    const { sb, deleted } = channelSb(row({}));
    await deleteChannel(sb, 's1', TAG);
    expect(deleted).toHaveLength(1);
  });

  it('keeps a channel with raid history', async () => {
    const { sb, deleted } = channelSb(row({ times_raided_in: 1 }));
    await expect(deleteChannel(sb, 's1', TAG)).rejects.toMatchObject({ code: 'has-raids' });
    expect(deleted).toHaveLength(0);
  });

  it("can't find another stream's channel or a bad id", async () => {
    await expect(deleteChannel(channelSb(null).sb, 's1', TAG)).rejects.toMatchObject({ code: 'not-found' });
    await expect(deleteChannel(channelSb(row({})).sb, 's1', 'nope')).rejects.toMatchObject({ code: 'not-found' });
  });
});
