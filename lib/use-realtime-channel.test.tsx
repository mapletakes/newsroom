// The fake client mirrors the supabase-js behavior that caused the bug:
// channel(topic) returns the existing channel for a topic whatever its state
// (leaving included), subscribe() is a no-op on a channel that isn't closed,
// and a channel only leaves the client's list once the server acks the leave.

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, renderHook } from '@testing-library/react';

type FakeChannel = {
  topic: string;
  state: 'closed' | 'joined' | 'leaving';
  joinedOnce: boolean;
  handlers: (() => void)[];
  on: (type: string, filter: unknown, cb: () => void) => FakeChannel;
  subscribe: (cb?: (status: string) => void) => FakeChannel;
};

const fake = vi.hoisted(() => ({
  channels: [] as FakeChannel[],
  leaves: [] as { channel: FakeChannel; finish: () => void }[],
  created: 0,
}));

vi.mock('@supabase/supabase-js', () => ({
  createClient: () => ({
    channel(topic: string) {
      const existing = fake.channels.find((c) => c.topic === topic);
      if (existing) return existing;
      const ch: FakeChannel = {
        topic,
        state: 'closed',
        joinedOnce: false,
        handlers: [],
        on(_type, _filter, cb) {
          ch.handlers.push(cb);
          return ch;
        },
        subscribe() {
          if (ch.state !== 'closed') return ch;
          if (ch.joinedOnce) throw new Error('tried to join multiple times');
          ch.joinedOnce = true;
          ch.state = 'joined';
          return ch;
        },
      };
      fake.created++;
      fake.channels.push(ch);
      return ch;
    },
    removeChannel(ch: FakeChannel) {
      ch.state = 'leaving';
      return new Promise<string>((resolve) => {
        fake.leaves.push({
          channel: ch,
          finish: () => {
            ch.state = 'closed';
            ch.handlers = [];
            fake.channels = fake.channels.filter((c) => c.topic !== ch.topic);
            resolve('ok');
          },
        });
      });
    },
  }),
}));

import { RELEASE_DELAY_MS, __resetRealtimeChannelsForTests, useRealtimeChannel } from './use-realtime-channel';

/** What the server does on a broadcast: ping every joined channel's handlers. */
function broadcast(topic: string) {
  for (const ch of fake.channels) {
    if (ch.topic === topic && ch.state === 'joined') ch.handlers.forEach((h) => h());
  }
}

async function finishLeaves() {
  await act(async () => {
    for (const leave of fake.leaves.splice(0)) leave.finish();
  });
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.stubEnv('NEXT_PUBLIC_SUPABASE_URL', 'http://supabase.test');
  vi.stubEnv('NEXT_PUBLIC_SUPABASE_ANON_KEY', 'anon');
  fake.channels = [];
  fake.leaves = [];
  fake.created = 0;
  __resetRealtimeChannelsForTests();
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
});

describe('useRealtimeChannel', () => {
  it('keeps the channel live across a navigation from one page to another on the same topic', async () => {
    const deck = vi.fn();
    const mod = vi.fn();
    const deckHook = renderHook(() => useRealtimeChannel('queue:s1', deck));
    deckHook.unmount(); // navigate away…
    renderHook(() => useRealtimeChannel('queue:s1', mod)); // …and the next page mounts

    await act(async () => vi.advanceTimersByTime(RELEASE_DELAY_MS * 2));
    await finishLeaves();

    broadcast('queue:s1');
    expect(mod).toHaveBeenCalledTimes(1);
    expect(deck).not.toHaveBeenCalled();
    expect(fake.created).toBe(1); // reused, never torn down
  });

  it('waits for a channel to finish leaving before opening a new one for its topic', async () => {
    const first = renderHook(() => useRealtimeChannel('queue:s1', vi.fn()));
    first.unmount();
    await act(async () => vi.advanceTimersByTime(RELEASE_DELAY_MS));
    expect(fake.leaves).toHaveLength(1); // now leaving, still in the client's list

    const onChange = vi.fn();
    renderHook(() => useRealtimeChannel('queue:s1', onChange));
    broadcast('queue:s1');
    expect(onChange).not.toHaveBeenCalled(); // must not have latched onto the leaving one

    await finishLeaves();
    expect(fake.created).toBe(2);
    broadcast('queue:s1');
    expect(onChange).toHaveBeenCalledTimes(1);
  });

  it('shares one channel between components on a page, and one leaving does not cut off the other', async () => {
    const a = vi.fn();
    const b = vi.fn();
    const hookA = renderHook(() => useRealtimeChannel('mod-status:s1', a));
    renderHook(() => useRealtimeChannel('mod-status:s1', b));
    expect(fake.created).toBe(1);

    hookA.unmount();
    await act(async () => vi.advanceTimersByTime(RELEASE_DELAY_MS * 2));
    await finishLeaves();

    broadcast('mod-status:s1');
    expect(b).toHaveBeenCalledTimes(1);
    expect(a).not.toHaveBeenCalled();
  });

  it('releases the channel once the last listener has been gone for the grace period', async () => {
    const hook = renderHook(() => useRealtimeChannel('raffle:s1', vi.fn()));
    hook.unmount();
    await act(async () => vi.advanceTimersByTime(RELEASE_DELAY_MS - 1));
    expect(fake.leaves).toHaveLength(0);
    await act(async () => vi.advanceTimersByTime(1));
    expect(fake.leaves).toHaveLength(1);
    await finishLeaves();
    expect(fake.channels).toHaveLength(0);
  });

  it('calls the latest onChange, not the one from the first render', () => {
    const first = vi.fn();
    const second = vi.fn();
    const hook = renderHook(({ cb }) => useRealtimeChannel('questions:s1', cb), { initialProps: { cb: first } });
    hook.rerender({ cb: second });
    broadcast('questions:s1');
    expect(second).toHaveBeenCalledTimes(1);
    expect(first).not.toHaveBeenCalled();
  });
});
