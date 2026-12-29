import { beforeEach, describe, expect, it, vi } from 'vitest';
import { NextRequest } from 'next/server';

const state = vi.hoisted(() => ({
  session: null as Record<string, unknown> | null,
  /** null: no access. */
  access: null as Record<string, unknown> | null,
  item: null as Record<string, unknown> | null,
  switched: false,
  rpcs: [] as { fn: string; args: Record<string, unknown> }[],
}));

const sb = vi.hoisted(() => ({
  rpc: (fn: string, args: Record<string, unknown>) => {
    state.rpcs.push({ fn, args });
    const row = {
      item_id: args.p_item_id, playing: args.p_playing ?? false, position_s: args.p_position_s ?? 0,
      rate: args.p_rate ?? 1, at: args.p_at ?? new Date().toISOString(), version: 5, updated_by: args.p_by,
    };
    const one = async () => ({ data: state.switched ? null : row, error: null });
    return { single: one, maybeSingle: one, then: (r: (v: unknown) => void) => r({ error: null }) };
  },
  from: (table: string) => {
    const chain: Record<string, unknown> = {};
    for (const m of ['select', 'eq', 'gte', 'order', 'upsert']) chain[m] = () => chain;
    chain.maybeSingle = async () => ({ data: table === 'list_items' ? state.item : null, error: null });
    chain.then = (r: (v: unknown) => void) => r({ data: [], error: null });
    return chain;
  },
}));

vi.mock('@/lib/session', () => ({ getApprovedSession: vi.fn(async () => state.session) }));
vi.mock('@/lib/ratelimit', () => ({ checkRateLimit: vi.fn(async () => ({ ok: true })), hashKey: (s: string) => s }));
vi.mock('@/lib/realtime', () => ({ broadcastWatchChange: vi.fn(async () => {}) }));
vi.mock('@/lib/supabase', () => ({ supabaseAdmin: () => sb }));
vi.mock('@/lib/shelf-access', () => ({
  requireShelf: vi.fn(async (id: string) =>
    state.session && state.access
      ? { ok: true, sb, session: state.session, list: { id }, access: state.access }
      : { ok: false, response: new Response('{}', { status: 404 }) }),
}));

import { broadcastWatchChange } from '@/lib/realtime';
import { POST } from './route';

const SHELF = '0b5e54a4-0000-4000-8000-000000000001';
const CLIENT = '0b5e54a4-0000-4000-8000-0000000000c1';
const VIDEO = '0b5e54a4-0000-4000-8000-0000000000a1';
const post = (body: Record<string, unknown>) =>
  POST(new NextRequest('http://localhost/x', { method: 'POST', body: JSON.stringify({ clientId: CLIENT, ...body }) }), {
    params: Promise.resolve({ id: SHELF }),
  });
const set = (over: Record<string, unknown> = {}) =>
  post({ action: 'set', itemId: VIDEO, playing: true, position: 12.5, rate: 1, at: Date.now(), ...over });
const pick = () => post({ action: 'pick', itemId: VIDEO });

beforeEach(() => {
  vi.clearAllMocks();
  state.session = { streamId: 's1', accountId: 'acc', role: 'streamer', displayName: 'Kat' };
  state.access = { sharing: true };
  state.item = { url: 'https://www.youtube.com/watch?v=abc', kind: 'youtube' };
  state.switched = false;
  state.rpcs = [];
});

describe('who can use it', () => {
  it('refuses anyone who cannot edit the shelf, or once sharing is off', async () => {
    const all = () => Promise.all([post({ action: 'join' }), post({ action: 'sync' }), pick(), set()]);
    state.access = null;
    expect((await all()).map((r) => r.status)).toEqual([404, 404, 404, 404]);
    state.access = { sharing: false };
    expect((await all()).map((r) => r.status)).toEqual([403, 403, 403, 403]);
    expect(state.rpcs).toEqual([]);
  });

  it('lets someone who just lost access stop being listed, but only themselves', async () => {
    state.access = null;
    expect((await post({ action: 'leave' })).status).toBe(200);
    expect(state.rpcs).toEqual([
      { fn: 'shelf_watch_leave', args: { p_list_id: SHELF, p_client_id: CLIENT, p_account_id: 'acc' } },
    ]);
    state.session = null;
    expect((await post({ action: 'leave' })).status).toBe(401);
  });
});

describe('picking a video', () => {
  it('puts it on paused at the start, and tells everyone', async () => {
    const r = await pick();
    expect((await r.json()).state).toMatchObject({ itemId: VIDEO, playing: false, position: 0, by: 'Kat' });
    expect(broadcastWatchChange).toHaveBeenCalledWith(SHELF);
  });

  it('refuses items from elsewhere and ones that cannot be shared', async () => {
    state.item = null;
    expect((await pick()).status).toBe(404);
    state.item = { url: 'https://example.com/watch?v=abc', kind: 'article' };
    expect((await pick()).status).toBe(422);
    expect(state.rpcs).toEqual([]);
  });
});

describe('controlling it', () => {
  it('records who did it and tells everyone', async () => {
    const r = await set();
    expect((await r.json()).state).toMatchObject({ itemId: VIDEO, playing: true, position: 12.5, by: 'Kat', version: 5 });
    expect(broadcastWatchChange).toHaveBeenCalledWith(SHELF);
  });

  it('drops a change to a video that is no longer on', async () => {
    state.switched = true;
    expect((await set()).status).toBe(409);
    expect(broadcastWatchChange).not.toHaveBeenCalled();
  });

  it('will not take a change dated in the future or long ago', async () => {
    for (const at of [Date.now() + 60_000, Date.now() - 60_000]) {
      await set({ at });
      const used = Date.parse(state.rpcs.at(-1)!.args.p_at as string);
      expect(used).toBeLessThanOrEqual(Date.now());
      expect(used).toBeGreaterThan(Date.now() - 4000);
    }
  });

  it('refuses nonsense', async () => {
    for (const bad of [{ position: -1 }, { position: 'x' }, { rate: 16 }, { playing: 'yes' }, { itemId: 'nope' }]) {
      expect((await set(bad)).status).toBe(400);
    }
    expect((await post({ action: 'join', clientId: 'nope' })).status).toBe(400);
    expect((await post({ action: 'dance' })).status).toBe(400);
  });
});
