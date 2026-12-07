import { beforeEach, describe, expect, it, vi } from 'vitest';
import { NextRequest } from 'next/server';

const state = vi.hoisted(() => ({ media: null as Record<string, unknown> | null }));

vi.mock('@/lib/supabase', () => ({
  supabaseAdmin: () => ({
    from: (table: string) => {
      const chain: Record<string, unknown> = {};
      chain.select = () => chain;
      chain.eq = () => chain;
      chain.maybeSingle = async () => ({ data: table === 'streams' ? { stream_control_enabled: true } : state.media });
      return chain;
    },
    storage: { from: () => ({ createSignedUrl: async (path: string) => ({ data: { signedUrl: `https://store.test/${path}?token=t` } }) }) },
  }),
}));

import { GET } from './route';

const id = '88888888-8888-4888-8888-888888888888';
const KEY = 'Q'.repeat(32);
const get = (k: string) => GET(new NextRequest(`http://localhost/sc/${id}/file?k=${k}`), { params: Promise.resolve({ id }) });

beforeEach(() => {
  state.media = { stream_id: 's1', kind: 'video', storage_path: 's1/clip.mp4', access_key: KEY, status: 'ready' };
});

describe('/sc/<id>/file', () => {
  it('redirects to a fresh signed URL for the right key', async () => {
    const res = await get(KEY);
    expect(res.status).toBe(302);
    expect(res.headers.get('location')).toBe('https://store.test/s1/clip.mp4?token=t');
    expect(res.headers.get('cache-control')).toBe('no-store');
  });

  it('is a plain 404 for a wrong key', async () => {
    const res = await get('W'.repeat(32));
    expect(res.status).toBe(404);
    expect(res.headers.get('location')).toBeNull();
  });
});
