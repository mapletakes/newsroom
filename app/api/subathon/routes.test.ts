import { beforeEach, describe, expect, it, vi } from 'vitest';
import { NextRequest } from 'next/server';

type Call = { table: string; method: string; args: unknown[] };
const state = vi.hoisted(() => ({
  session: null as null | Record<string, unknown>,
  enabled: true,
  event: {} as Record<string, unknown>,
  calls: [] as unknown[],
}));

vi.mock('@/lib/session', () => ({ getApprovedSession: vi.fn(async () => state.session) }));
vi.mock('@/lib/ratelimit', () => ({ checkRateLimit: vi.fn(async () => ({ ok: true })), hashKey: (s: string) => s }));
vi.mock('@/lib/realtime', () => ({ broadcastSubathonChange: vi.fn(async () => {}) }));
vi.mock('@/lib/raids', () => ({ helixGet: vi.fn(async () => null) }));
vi.mock('@/lib/supabase', () => ({
  supabaseAdmin: () => ({
    rpc: async () => ({ data: [{ twitch_user_id: '1', total: 7 }, { twitch_user_id: null, total: 3 }], error: null }),
    from: (table: string) => {
      const eqs: Record<string, unknown> = {};
      let inserted: unknown[] | null = null;
      const answer = (one: boolean) => {
        if (table === 'streams') return { data: { subathon_enabled: state.enabled }, error: null };
        if (table === 'subathon_channels') return { data: [{ twitch_user_id: '1', login: 'one', display_name: 'One', last_seen_at: null }], error: null };
        if (table === 'subathon_subs') return { data: (inserted ?? []).map((_, i) => ({ id: i })), error: null };
        const hit = Object.entries(eqs).every(([k, v]) => state.event[k] === undefined || state.event[k] === v);
        return { data: one ? (hit ? { ...state.event, streams: { approved: true, subathon_enabled: state.enabled, overlay_theme: null } } : null) : [], error: null };
      };
      const chain: Record<string, unknown> = {};
      for (const m of ['select', 'eq', 'in', 'order', 'limit', 'insert', 'update', 'upsert', 'delete']) {
        chain[m] = (...args: unknown[]) => {
          state.calls.push({ table, method: m, args });
          if (m === 'eq') eqs[args[0] as string] = args[1];
          if (m === 'upsert') inserted = args[0] as unknown[];
          return chain;
        };
      }
      chain.maybeSingle = chain.single = async () => answer(true);
      chain.then = (resolve: (v: unknown) => void) => resolve(answer(false));
      return chain;
    },
  }),
}));

import { broadcastSubathonChange } from '@/lib/realtime';
import { GET, PATCH, POST } from './route';
import { POST as adjust } from './adjust/route';
import { GET as overlay } from './overlay/route';
import { POST as report } from './report/route';

const START = Date.parse('2026-12-21T12:00:00Z');
const req = (method: string, body?: unknown, query = '') =>
  new NextRequest(`http://localhost/api/subathon${query}`, { method, body: body === undefined ? undefined : JSON.stringify(body) });
const sub = (over: Record<string, unknown> = {}) => ({
  key: 'k', channelId: '1', kind: 'sub', tier: '1000', amount: 1, giftId: null, userLogin: 'a', userName: 'A', at: START + 1000, ...over,
});
const saved = () =>
  (state.calls as Call[]).filter((c) => c.method === 'upsert').flatMap((c) => c.args[0] as { event_key: string }[]).map((r) => r.event_key);

beforeEach(() => {
  vi.clearAllMocks();
  state.calls = [];
  state.enabled = true;
  state.session = { streamId: 's1', role: 'streamer', displayName: 'Me' };
  state.event = {
    id: 'e1', stream_id: 's1', title: 'T', goals: [], started_at: new Date(START).toISOString(), ended_at: null,
    count_key: 'COUNT', view_key: 'VIEW', created_at: new Date(START).toISOString(),
  };
});

describe('who can do what', () => {
  it('keeps mods, signed-out visitors and disabled channels out of the controls', async () => {
    state.session = null;
    expect((await GET()).status).toBe(401);
    state.session = { streamId: 's1', role: 'mod', displayName: 'Mod' };
    expect((await PATCH(req('PATCH', { action: 'start' }))).status).toBe(403);
    expect((await adjust(req('POST', { amount: 5 }))).status).toBe(403);
    state.session = { streamId: 's1', role: 'streamer', displayName: 'Me' };
    state.enabled = false;
    expect((await GET()).status).toBe(403);
    expect((await overlay(req('GET', undefined, '?token=VIEW'))).status).toBe(401);
  });

  it('lets the shared link read totals but not report, and leaks neither key', async () => {
    const r = await overlay(req('GET', undefined, '?token=VIEW'));
    const text = await r.text();
    expect(JSON.parse(text)).toMatchObject({ total: 10, canCount: false, channels: [{ id: '1', total: 7 }] });
    expect(text).not.toContain('COUNT');
    expect((await report(req('POST', { token: 'VIEW', subs: [sub()], joined: ['1'] }))).status).toBe(401);
    expect((await report(req('POST', { token: 'nope', subs: [sub()] }))).status).toBe(401);
    expect(state.calls.some((c) => (c as Call).method === 'upsert' || (c as Call).method === 'update')).toBe(false);
  });
});

describe('report', () => {
  it('saves subs from the event and skips the rest', async () => {
    const r = await report(
      req('POST', {
        token: 'COUNT',
        joined: ['1'],
        subs: [sub(), sub(), sub({ key: 'early', at: START - 1 }), sub({ key: 'other', channelId: '9' }), sub({ key: 'big', amount: 99 }), null],
      }),
    );
    expect(await r.json()).toEqual({ ok: true, recorded: 1 });
    expect(saved()).toEqual(['k']);
    expect(broadcastSubathonChange).toHaveBeenCalledWith('e1');
  });

  it('counts nothing before the start, or after the end', async () => {
    state.event.started_at = null;
    await report(req('POST', { token: 'COUNT', subs: [sub()], joined: [] }));
    state.event.started_at = new Date(START).toISOString();
    state.event.ended_at = new Date(START + 5000).toISOString();
    await report(req('POST', { token: 'COUNT', subs: [sub({ key: 'late', at: START + 6000 }), sub({ key: 'in' })], joined: [] }));
    expect(saved()).toEqual(['in']);
  });
});

describe('controls', () => {
  it('saves goals in order, and refuses broken ones', async () => {
    const goals = [{ label: ' Late ', total: 200 }, { label: 'Early', total: '50' }];
    expect((await PATCH(req('PATCH', { goals }))).status).toBe(200);
    const update = (state.calls as Call[]).find((c) => c.method === 'update');
    expect(update?.args[0]).toEqual({ goals: [{ label: 'Early', total: 50 }, { label: 'Late', total: 200 }] });
    const bad = await PATCH(req('PATCH', { goals: [{ label: '', total: 5 }] }));
    expect(bad.status).toBe(400);
    expect(await bad.json()).toMatchObject({ error: 'bad-goals' });
  });

  it('refuses bad input and names an unknown channel', async () => {
    expect((await POST(req('POST', { title: '', channels: ['a'] }))).status).toBe(400);
    expect((await POST(req('POST', { title: 'T', goals: [{ label: 'A', total: -1 }], channels: ['a'] }))).status).toBe(400);
    const r = await POST(req('POST', { title: 'T', channels: ['ghost'] }));
    expect(r.status).toBe(404);
    expect(await r.json()).toMatchObject({ error: 'no-such-user', detail: 'ghost' });
    expect((await adjust(req('POST', { amount: 0 }))).status).toBe(400);
    expect((await adjust(req('POST', { amount: 1.5 }))).status).toBe(400);
    expect((await PATCH(req('PATCH', { action: 'start' }))).status).toBe(409);
  });
});
