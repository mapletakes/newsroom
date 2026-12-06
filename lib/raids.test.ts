import { describe, expect, it, vi } from 'vitest';

vi.mock('./realtime', () => ({ broadcastRaidsChange: vi.fn(async () => {}) }));
vi.mock('./twitch-eventsub', () => ({
  createRaidSubscriptions: vi.fn(),
  deleteRaidSubscriptions: vi.fn(),
  getAppAccessToken: vi.fn(async () => 'token'),
}));

import { parseRaidEvent, recordRaidEvent, twitchImageUrl } from './raids';
import { decodeRaidCursor, encodeRaidCursor } from './raids-shared';

const event = {
  from_broadcaster_user_id: '200',
  from_broadcaster_user_login: 'Friend',
  from_broadcaster_user_name: 'FriendDisplay',
  to_broadcaster_user_id: '100',
  to_broadcaster_user_login: 'me',
  to_broadcaster_user_name: 'Me',
  viewers: 42,
};

describe('parseRaidEvent', () => {
  it('reads an incoming raid from the to-side subscription', () => {
    expect(parseRaidEvent({ to_broadcaster_user_id: '100' }, event)).toEqual({
      direction: 'in',
      ourUserId: '100',
      other: { id: '200', login: 'friend', displayName: 'FriendDisplay' },
      viewers: 42,
    });
  });

  it('reads an outgoing raid from the from-side subscription', () => {
    const out = { ...event, from_broadcaster_user_id: '100', from_broadcaster_user_login: 'me', to_broadcaster_user_id: '300', to_broadcaster_user_login: 'target', to_broadcaster_user_name: 'Target' };
    expect(parseRaidEvent({ from_broadcaster_user_id: '100' }, out)).toEqual({
      direction: 'out',
      ourUserId: '100',
      other: { id: '300', login: 'target', displayName: 'Target' },
      viewers: 42,
    });
  });

  it('rejects an event that disagrees with its subscription', () => {
    expect(parseRaidEvent({ to_broadcaster_user_id: '999' }, event)).toBeNull();
  });

  it('rejects a condition naming both sides or neither', () => {
    expect(parseRaidEvent({ to_broadcaster_user_id: '100', from_broadcaster_user_id: '200' }, event)).toBeNull();
    expect(parseRaidEvent({}, event)).toBeNull();
  });

  it('treats a missing or bad viewer count as zero', () => {
    expect(parseRaidEvent({ to_broadcaster_user_id: '100' }, { ...event, viewers: 'lots' })?.viewers).toBe(0);
    expect(parseRaidEvent({ to_broadcaster_user_id: '100' }, { ...event, viewers: -3 })?.viewers).toBe(0);
  });
});

describe('twitchImageUrl', () => {
  it("keeps only Twitch's own image host over https", () => {
    expect(twitchImageUrl('https://static-cdn.jtvnw.net/jtv_user_pictures/a.png')).toBe(
      'https://static-cdn.jtvnw.net/jtv_user_pictures/a.png',
    );
    expect(twitchImageUrl('http://static-cdn.jtvnw.net/a.png')).toBeNull();
    expect(twitchImageUrl('https://evil.test/a.png')).toBeNull();
    expect(twitchImageUrl('not a url')).toBeNull();
  });
});

describe('raid cursor', () => {
  it('round-trips', () => {
    const id = '0f8b3c1e-1234-4abc-9def-0123456789ab';
    const cursor = encodeRaidCursor({ occurredAt: '2026-12-06T12:00:00.123Z', id });
    expect(decodeRaidCursor(cursor)).toEqual({ occurredAt: '2026-12-06T12:00:00.123Z', id });
  });

  it('refuses anything that could reach the query unchecked', () => {
    expect(decodeRaidCursor('2026-12-06T12:00:00Z|x),id.gt.0')).toBeNull();
    expect(decodeRaidCursor('nope')).toBeNull();
    expect(decodeRaidCursor(null)).toBeNull();
  });
});

// A stand-in client that answers each table with a fixed result.
function fakeSb(results: Record<string, { data: unknown; error: unknown }>) {
  const inserts: Record<string, unknown[]> = {};
  const sb = {
    from(table: string) {
      const chain: Record<string, unknown> = {};
      const done = async () => results[table];
      chain.select = () => chain;
      chain.eq = () => chain;
      chain.upsert = (row: unknown) => ((inserts[table] ??= []).push(row), chain);
      chain.insert = (row: unknown) => ((inserts[table] ??= []).push(row), chain);
      chain.single = done;
      chain.maybeSingle = done;
      return chain;
    },
  };
  return { sb: sb as never, inserts };
}

const input = {
  condition: { to_broadcaster_user_id: '100' },
  event,
  deliveryId: 'delivery-1',
  sentAt: '2026-12-06T12:00:00.123456789Z',
};

describe('recordRaidEvent', () => {
  it('stores the raid against the other channel', async () => {
    const { sb, inserts } = fakeSb({
      streams: { data: { id: 's1', raids_enabled: true, approved: true }, error: null },
      raid_channels: { data: { id: 'c1' }, error: null },
      raids: { data: { id: 'r1' }, error: null },
    });
    expect(await recordRaidEvent(sb, input)).toEqual({
      kind: 'stored',
      streamId: 's1',
      raidId: 'r1',
      channelId: 'c1',
      otherUserId: '200',
    });
    expect(inserts.raids[0]).toMatchObject({
      stream_id: 's1',
      channel_id: 'c1',
      direction: 'in',
      viewers: 42,
      occurred_at: '2026-12-06T12:00:00.123Z',
      twitch_event_id: 'delivery-1',
    });
  });

  it('ignores channels with the module off', async () => {
    const { sb, inserts } = fakeSb({
      streams: { data: { id: 's1', raids_enabled: false, approved: true }, error: null },
    });
    expect(await recordRaidEvent(sb, input)).toEqual({ kind: 'ignored' });
    expect(inserts.raids).toBeUndefined();
  });

  it('reports a retried delivery as a duplicate', async () => {
    const { sb } = fakeSb({
      streams: { data: { id: 's1', raids_enabled: true, approved: true }, error: null },
      raid_channels: { data: { id: 'c1' }, error: null },
      raids: { data: null, error: { code: '23505', message: 'duplicate' } },
    });
    expect(await recordRaidEvent(sb, input)).toEqual({ kind: 'duplicate' });
  });

  it('fails (so Twitch retries) when the raid cannot be written', async () => {
    const { sb } = fakeSb({
      streams: { data: { id: 's1', raids_enabled: true, approved: true }, error: null },
      raid_channels: { data: { id: 'c1' }, error: null },
      raids: { data: null, error: { code: '42P01', message: 'no table' } },
    });
    expect(await recordRaidEvent(sb, input)).toEqual({ kind: 'failed' });
  });
});
