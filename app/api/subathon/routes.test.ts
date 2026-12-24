import { beforeEach, describe, expect, it, vi } from 'vitest';
import { NextRequest } from 'next/server';

type Call = { table: string; method: string; args: unknown[] };
const state = vi.hoisted(() => ({
  session: null as null | Record<string, unknown>,
  enabled: true,
  event: {} as Record<string, unknown>,
  events: [] as Record<string, unknown>[],
  twitchUser: null as null | Record<string, unknown>,
  calls: [] as unknown[],
  images: [] as { id: string; png_base64: string }[],
}));

vi.mock('@/lib/session', () => ({ getApprovedSession: vi.fn(async () => state.session) }));
vi.mock('@/lib/ratelimit', () => ({ checkRateLimit: vi.fn(async () => ({ ok: true })), hashKey: (s: string) => s }));
vi.mock('@/lib/realtime', () => ({ broadcastSubathonChange: vi.fn(async () => {}) }));
vi.mock('@/lib/raids', () => ({ helixGet: vi.fn(async () => state.twitchUser) }));
vi.mock('@/lib/supabase', () => ({
  supabaseAdmin: () => ({
    rpc: async (fn: string) => fn === 'subathon_stream_totals'
      ? { data: [{ event_id: 'a', total: 42 }], error: null }
      : fn === 'subathon_recent' ? { data: [], error: null }
      : ({ data: [{ twitch_user_id: '1', total: 7 }, { twitch_user_id: null, total: 3 }], error: null }),
    from: (table: string) => {
      const eqs: Record<string, unknown> = {};
      let inserted: unknown[] | null = null;
      const answer = (one: boolean) => {
        if (table === 'streams') return { data: { subathon_enabled: state.enabled }, error: null };
        if (table === 'subathon_channels') return { data: [{ twitch_user_id: '1', login: 'one', display_name: 'One', last_seen_at: null }], error: null };
        if (table === 'subathon_subs') return { data: (inserted ?? []).map((_, i) => ({ id: i })), error: null };
        if (table === 'subathon_images') return { data: one ? (state.images.find((i) => i.id === eqs.id) ?? null) : state.images, error: null };
        const hit = Object.entries(eqs).every(([k, v]) => state.event[k] === undefined || state.event[k] === v);
        return { data: one ? (hit ? { ...state.event, streams: { approved: true, subathon_enabled: state.enabled, overlay_theme: null } } : null) : state.events, error: null };
      };
      const chain: Record<string, unknown> = {};
      for (const m of ['select', 'eq', 'in', 'order', 'limit', 'insert', 'update', 'upsert', 'delete']) {
        chain[m] = (...args: unknown[]) => {
          state.calls.push({ table, method: m, args });
          if (m === 'insert' && table === 'subathon_events') state.event = { ...(args[0] as object), id: state.event.id };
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
import { DELETE, GET, PATCH, POST } from './route';
import { GET as list } from './list/route';
import { DELETE as removeChannel, POST as addChannel } from './channels/route';
import { POST as adjust } from './adjust/route';
import { GET as overlay } from './overlay/route';
import { POST as report } from './report/route';
import { PUT as putDesign } from './design/route';
import { GET as image } from './image/[id]/route';

const E1 = '0b5e54a4-0000-4000-8000-0000000000e1';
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
  state.images = [];
  state.enabled = true;
  state.events = [];
  state.twitchUser = null;
  state.session = { streamId: 's1', role: 'streamer', displayName: 'Me' };
  state.event = {
    id: E1, stream_id: 's1', title: 'T', goals: [], design: null, started_at: new Date(START).toISOString(), ended_at: null,
    count_key: 'COUNT', view_key: 'VIEW', created_at: new Date(START).toISOString(),
  };
});

describe('who can do what', () => {
  it('keeps mods, signed-out visitors and disabled channels out of the controls', async () => {
    state.session = null;
    expect((await GET(req('GET', undefined, `?id=${E1}`))).status).toBe(401);
    state.session = { streamId: 's1', role: 'mod', displayName: 'Mod' };
    expect((await PATCH(req('PATCH', { eventId: E1, action: 'start' }))).status).toBe(403);
    expect((await adjust(req('POST', { eventId: E1, amount: 5 }))).status).toBe(403);
    state.session = { streamId: 's1', role: 'streamer', displayName: 'Me' };
    state.enabled = false;
    expect((await GET(req('GET', undefined, `?id=${E1}`))).status).toBe(403);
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
    expect(broadcastSubathonChange).toHaveBeenCalledWith(E1);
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
    expect((await PATCH(req('PATCH', { eventId: E1, goals }))).status).toBe(200);
    const update = (state.calls as Call[]).find((c) => c.method === 'update');
    expect(update?.args[0]).toEqual({ goals: [{ label: 'Early', total: 50 }, { label: 'Late', total: 200 }] });
    const bad = await PATCH(req('PATCH', { eventId: E1, goals: [{ label: '', total: 5 }] }));
    expect(bad.status).toBe(400);
    expect(await bad.json()).toMatchObject({ error: 'bad-goals' });
  });

  const png = (side: number) => {
    const b = Buffer.alloc(33);
    b.write('\x89PNG\r\n\x1a\n', 'latin1');
    b.writeUInt32BE(side, 16);
    b.writeUInt32BE(side, 20);
    return `data:image/png;base64,${b.toString('base64')}`;
  };
  const KEPT = '0b5e54a4-0000-4000-8000-000000000001';
  const OLD = '0b5e54a4-0000-4000-8000-000000000002';
  const LOGO = '0b5e54a4-0000-4000-8000-000000000003';
  const did = (table: string, method: string) =>
    (state.calls as Call[]).filter((c) => c.table === table && c.method === method).map((c) => c.args);

  it('stores new goal pictures, keeps used ones and deletes the rest', async () => {
    state.event.goals = [{ label: 'A', total: 1, image: KEPT }, { label: 'Z', total: 9, image: OLD }];
    state.event.design = { logo: LOGO };
    const goals = [
      { label: 'A', total: 1, image: KEPT },
      { label: 'B', total: 2, image: png(128) },
      { label: 'C', total: 3, image: '0b5e54a4-0000-4000-8000-00000000dead' },
    ];
    expect((await PATCH(req('PATCH', { eventId: E1, goals }))).status).toBe(200);
    const [[rows]] = did('subathon_images', 'insert') as [[{ id: string; event_id: string }[]]];
    expect(rows).toHaveLength(1);
    expect(rows[0].event_id).toBe(E1);
    expect(did('subathon_events', 'update')[0][0]).toEqual({
      goals: [
        { label: 'A', total: 1, image: KEPT },
        { label: 'B', total: 2, image: rows[0].id },
        { label: 'C', total: 3 },
      ],
    });
    expect(did('subathon_images', 'delete')).toHaveLength(1);
    expect(did('subathon_images', 'in')).toEqual([['id', [OLD]]]);
  });

  it('refuses pictures that are not small PNGs', async () => {
    const send = async (img: unknown) => (await PATCH(req('PATCH', { eventId: E1, goals: [{ label: 'A', total: 1, image: img }] }))).json();
    expect(await send(png(4000))).toMatchObject({ error: 'bad-image' });
    expect(await send('data:image/png;base64,PHN2Zz4=')).toMatchObject({ error: 'bad-image' });
    expect(await send('data:image/svg+xml;base64,PHN2Zz4=')).toMatchObject({ error: 'bad-goals' });
    expect(await send('https://example.com/x.png')).toMatchObject({ error: 'bad-goals' });
    expect(did('subathon_events', 'update')).toEqual([]);
  });

  it('serves a picture as a PNG and nothing else', async () => {
    state.images = [{ id: KEPT, png_base64: 'AAEC' }];
    const get = (id: string) => image(req('GET'), { params: Promise.resolve({ id }) });
    const r = await get(KEPT);
    expect(r.headers.get('content-type')).toBe('image/png');
    expect([...new Uint8Array(await r.arrayBuffer())]).toEqual([0, 1, 2]);
    expect((await get(OLD)).status).toBe(404);
    expect((await get('nope')).status).toBe(404);
  });

  it('cleans a saved design, clears it, and keeps mods out', async () => {
    const put = (design: unknown) => putDesign(req('PUT', { eventId: E1, design }));
    expect((await put({ opacity: 900, corners: 8, colors: { text: 'red;}', title: '#ABC' } })).status).toBe(200);
    const saved = (did('subathon_events', 'update')[0][0] as { design: Record<string, unknown> }).design;
    expect(saved).toMatchObject({ opacity: 100, corners: 8, colors: { text: '#0d0d0e', title: '#aabbcc' } });
    expect((await put(null)).status).toBe(200);
    expect(did('subathon_events', 'update')[1][0]).toEqual({ design: null });
    expect(did('streams', 'update')).toEqual([]);
    expect((await put('x')).status).toBe(400);
    state.session = { streamId: 's1', role: 'mod', displayName: 'Mod' };
    expect((await put(null)).status).toBe(403);
  });

  it('stores a logo, replaces it, and keeps it when the design is reset', async () => {
    const put = async (design: unknown) => {
      state.calls = [];
      const r = await putDesign(req('PUT', { eventId: E1, design }));
      return { status: r.status, design: (did('subathon_events', 'update')[0]?.[0] as { design: unknown } | undefined)?.design };
    };
    const first = await put({ corners: 8, logo: png(256), logoSide: 'right' });
    const [[[row]]] = did('subathon_images', 'insert') as [[{ id: string; event_id: string }[]]];
    expect(row.event_id).toBe(E1);
    expect(first.design).toMatchObject({ corners: 8, logo: row.id, logoSide: 'right' });
    expect(did('subathon_images', 'delete')).toEqual([]);

    state.event.design = { corners: 8, logo: LOGO, logoSide: 'right' };
    expect((await put({ corners: 9, logo: LOGO })).design).toMatchObject({ corners: 9, logo: LOGO });
    expect((await put(null)).design).toEqual({ logo: LOGO, logoSide: 'right' });
    expect(did('subathon_images', 'delete')).toEqual([]);
    // Someone else's picture isn't taken on, and the old logo goes.
    expect((await put({ logo: KEPT })).design).not.toHaveProperty('logo');
    expect(did('subathon_images', 'in')).toEqual([['id', [LOGO]]]);
    expect(await put({ logo: png(257) })).toEqual({ status: 400, design: undefined });
  });

  it('gives a new event its own copy of the logo', async () => {
    state.twitchUser = { id: '1', login: 'one', display_name: 'One' };
    state.images = [{ id: LOGO, png_base64: 'AAEC' }];
    state.events = [{ design: { corners: 9, logo: LOGO } }];
    expect((await POST(req('POST', { title: 'Next', channels: ['one'] }))).status).toBe(200);
    const [[[row]]] = did('subathon_images', 'insert') as [[{ id: string }[]]];
    expect(row).toEqual({ id: expect.any(String), png_base64: 'AAEC', event_id: E1 });
    expect(row.id).not.toBe(LOGO);
    expect(did('subathon_events', 'insert')[0][0]).toMatchObject({ design: { corners: 9, logo: row.id } });
  });

  it('refuses bad input and names an unknown channel', async () => {
    expect((await POST(req('POST', { title: '', channels: ['a'] }))).status).toBe(400);
    expect((await POST(req('POST', { title: 'T', goals: [{ label: 'A', total: -1 }], channels: ['a'] }))).status).toBe(400);
    const r = await POST(req('POST', { title: 'T', channels: ['ghost'] }));
    expect(r.status).toBe(404);
    expect(await r.json()).toMatchObject({ error: 'no-such-user', detail: 'ghost' });
    expect((await adjust(req('POST', { eventId: E1, amount: 0 }))).status).toBe(400);
    expect((await adjust(req('POST', { eventId: E1, amount: 1.5 }))).status).toBe(400);
    expect((await PATCH(req('PATCH', { eventId: E1, action: 'start' }))).status).toBe(409);
  });
});

describe('several events', () => {
  const did = (method: string) => (state.calls as Call[]).filter((c) => c.table === 'subathon_events' && c.method === method).map((c) => c.args);

  it('lists every event with its own total', async () => {
    const at = new Date(START).toISOString();
    const row = (id: string, over: object) => ({ id, title: id, started_at: null, ended_at: null, created_at: at, subathon_channels: [], ...over });
    state.events = [
      row('a', { started_at: at, subathon_channels: [{ last_seen_at: new Date().toISOString() }, { last_seen_at: null }] }),
      row('b', {}),
      row('c', { started_at: at, ended_at: at }),
    ];
    expect(await (await list()).json()).toMatchObject([
      { id: 'a', status: 'live', total: 42, channelCount: 2, beingRead: false },
      { id: 'b', status: 'ready', total: 0 },
      { id: 'c', status: 'ended', total: 0 },
    ]);
  });

  it('creates one while another is open, starting from the newest design', async () => {
    state.twitchUser = { id: '1', login: 'one', display_name: 'One' };
    state.events = [{ design: { corners: 9 } }, { design: { corners: 1 } }];
    const r = await POST(req('POST', { title: 'Next', channels: ['one'] }));
    expect(await r.json()).toEqual({ ok: true, id: E1 });
    expect(did('insert')[0][0]).toMatchObject({ title: 'Next', design: { corners: 9 } });
    state.events = Array.from({ length: 100 }, () => ({ design: null }));
    expect(await (await POST(req('POST', { title: 'One more', channels: ['one'] }))).json()).toMatchObject({ error: 'too-many-events' });
  });

  it('touches only events of the signed-in stream, and only the one named', async () => {
    const every = (eventId: unknown) => [
      GET(req('GET', undefined, `?id=${eventId}`)),
      PATCH(req('PATCH', { eventId, title: 'X' })),
      addChannel(req('POST', { eventId, login: 'one' })),
      removeChannel(req('DELETE', undefined, `?eventId=${eventId}&id=1`)),
      adjust(req('POST', { eventId, amount: 1 })),
      putDesign(req('PUT', { eventId, design: null })),
    ];
    const statuses = async (id: unknown) => (await Promise.all(every(id))).map((r) => r.status);
    expect(await statuses('nope')).toEqual(Array(6).fill(400));
    expect(await statuses('0b5e54a4-0000-4000-8000-0000000000ff')).toEqual(Array(6).fill(404));
    state.event.stream_id = 'someone-else';
    expect(await statuses(E1)).toEqual(Array(6).fill(404));
    expect((await DELETE(req('DELETE', undefined, `?id=${E1}`))).status).toBe(404);
    expect(did('delete')).toHaveLength(1);
    expect((state.calls as Call[]).filter((c) => c.method === 'eq' && c.args[0] === 'stream_id').every((c) => c.args[1] === 's1')).toBe(true);
    expect(did('update')).toEqual([]);
  });
});
