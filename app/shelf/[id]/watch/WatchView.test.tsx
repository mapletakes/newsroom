// The Watch page around the player: what can be picked, and what it says. The
// player itself needs a real YouTube, so lib/watch-sync.test.ts covers staying
// in step with simulated ones.

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { ShelfWatch } from '@/lib/use-shelf-watch';

const watch = vi.hoisted(() => ({ current: {} as ShelfWatch }));
vi.mock('@/lib/use-shelf-watch', () => ({ useShelfWatch: () => watch.current }));
vi.mock('@/lib/use-realtime-channel', () => ({ useRealtimeChannel: () => {} }));
vi.mock('./WatchPlayer', () => ({
  WatchPlayer: ({ videoId, onWatched }: { videoId: string; onWatched: () => void }) => (
    <button onClick={onWatched}>player {videoId}</button>
  ),
}));

import { WatchView } from './WatchView';

const item = (id: string, position: number, over = {}) => ({
  id, position, url: `https://www.youtube.com/watch?v=${id}`, kind: 'youtube', title: `Video ${id}`,
  segment_id: null, note: null, watched_at: null, created_at: '2026-01-01T00:00:00Z', ...over,
});
const items = [
  item('a', 1),
  item('b', 2, { watched_at: '2026-01-02T00:00:00Z' }),
  item('c', 3, { url: 'https://example.com/watch?v=c', kind: 'article' }),
  item('d', 4),
];
const state = { itemId: 'a', playing: false, position: 0, rate: 1, at: 0, version: 1, by: 'Kat' };

let patches: { url: string; body: unknown }[];
const show = (over: Partial<ShelfWatch> = {}) => {
  watch.current = {
    joined: true, joining: false, others: ['Sam'], state, join: vi.fn(), pick: vi.fn(), send: vi.fn(),
    subscribe: () => () => {}, serverNow: () => 0, ...over,
  };
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <WatchView shelfId="s" displayName="Kat" />
    </QueryClientProvider>,
  );
  return watch.current;
};

beforeEach(() => {
  patches = [];
  vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
    if (init?.method === 'PATCH') patches.push({ url, body: JSON.parse(init.body as string) });
    return new Response(JSON.stringify({ list: { id: 's', name: 'Night', ungrouped_position: 0 }, items, segments: [] }));
  }));
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe('WatchView', () => {
  it('asks for a click to join, and picks nothing until then', async () => {
    const w = show({ joined: false, others: [], state: null });
    expect((await screen.findByText('Video d')).closest('button')).toBeDisabled();
    await userEvent.click(screen.getByRole('button', { name: 'Join' }));
    expect(w.join).toHaveBeenCalled();
  });

  it('plays the shared video and lets anyone switch it', async () => {
    const w = show();
    expect(await screen.findByText('player a')).toBeInTheDocument();
    expect(screen.getByText(/Watching with Sam/)).toBeInTheDocument();
    await userEvent.click(screen.getByText('Video d'));
    expect(w.pick).toHaveBeenCalledWith('d');
  });

  it('opens what cannot be shared in a new tab instead', async () => {
    show();
    expect((await screen.findByText('Video c')).closest('a')).toHaveAttribute('target', '_blank');
  });

  it('skips watched and unshareable items for the next video', async () => {
    const w = show();
    await userEvent.click(await screen.findByRole('button', { name: /next video/i }));
    expect(w.pick).toHaveBeenCalledWith('d');
  });

  it('marks a video watched when it gets near the end', async () => {
    show();
    await userEvent.click(await screen.findByText('player a'));
    await waitFor(() => expect(patches).toEqual([{ url: '/api/lists/s/items/a', body: { watched: true } }]));
  });
});
