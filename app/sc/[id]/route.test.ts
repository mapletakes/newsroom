import { beforeEach, describe, expect, it, vi } from 'vitest';
import { NextRequest } from 'next/server';

const state = vi.hoisted(() => ({
  media: null as Record<string, unknown> | null,
  stream: { stream_control_enabled: true } as Record<string, unknown> | null,
}));

vi.mock('@/lib/supabase', () => ({
  supabaseAdmin: () => ({
    from: (table: string) => {
      const chain: Record<string, unknown> = {};
      chain.select = () => chain;
      chain.eq = () => chain;
      chain.maybeSingle = async () => ({ data: table === 'streams' ? state.stream : state.media });
      return chain;
    },
    storage: {
      from: () => ({
        createSignedUrl: async (path: string) => ({ data: { signedUrl: `https://store.test/${path}?token=t&x="<` } }),
      }),
    },
  }),
}));

import { GET } from './route';

const id = '55555555-5555-4555-8555-555555555555';
const KEY = 'K'.repeat(32);
const load = async (query: string) =>
  (await GET(new NextRequest(`http://localhost/sc/${id}?${query}`), { params: Promise.resolve({ id }) })).text();

beforeEach(() => {
  state.media = { stream_id: 's1', kind: 'video', storage_path: 's1/fog.mp4', access_key: KEY, status: 'ready' };
  state.stream = { stream_control_enabled: true };
});

describe('/sc/<id>', () => {
  it('plays a video with sound, clearing itself after one play', async () => {
    const html = await load(`k=${KEY}&p=lower-third`);
    expect(html).toContain('<video src="https://store.test/s1/fog.mp4?token=t&amp;x=&quot;&lt;"');
    expect(html).toContain('autoplay');
    expect(html).not.toContain('muted');
    expect(html).toContain('onended="this.remove()"');
    expect(html).toContain('top:68%;width:70%;height:28%');
  });

  it('loops when asked', async () => {
    const html = await load(`k=${KEY}&loop=1`);
    expect(html).toContain(' loop');
    expect(html).not.toContain('onended');
  });

  it('draws an image', async () => {
    state.media = { ...state.media, kind: 'image', storage_path: 's1/a.png' };
    expect(await load(`k=${KEY}`)).toContain('<img src="https://store.test/s1/a.png');
  });

  it.each([
    ['a wrong key', `k=${'X'.repeat(32)}`],
    ['no key', ''],
  ])('shows nothing for %s', async (_, query) => {
    const html = await load(query);
    expect(html).not.toContain('store.test');
  });

  it('shows nothing once the module is off, or the upload is unfinished', async () => {
    state.stream = { stream_control_enabled: false };
    expect(await load(`k=${KEY}`)).not.toContain('store.test');
    state.stream = { stream_control_enabled: true };
    state.media = { ...state.media, status: 'pending' };
    expect(await load(`k=${KEY}`)).not.toContain('store.test');
  });
});
