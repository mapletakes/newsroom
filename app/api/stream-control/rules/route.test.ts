import { beforeEach, describe, expect, it, vi } from 'vitest';
import { NextRequest } from 'next/server';

const state = vi.hoisted(() => ({
  session: null as Record<string, unknown> | null,
  access: {} as Record<string, unknown>,
  rules: [] as Record<string, unknown>[],
  stream: { stream_control_rules_paused: false, stream_control_hype_status: 'active' } as Record<string, unknown>,
  calls: [] as [string, string, unknown[]][],
}));

vi.mock('@/lib/session', () => ({
  getApprovedSession: vi.fn(async () => state.session),
  sessionLogin: (s: { twitchLogin?: string; displayName: string }) => s.twitchLogin || s.displayName,
}));
vi.mock('@/lib/stream-control', async (orig) => ({
  ...(await orig<typeof import('@/lib/stream-control')>()),
  getStreamControlAccess: vi.fn(async () => state.access),
}));
vi.mock('@/lib/ratelimit', () => ({ checkRateLimit: vi.fn(async () => ({ ok: true })), hashKey: (s: string) => s }));
vi.mock('@/lib/realtime', () => ({
  broadcastStreamControlChange: vi.fn(async () => {}),
  broadcastStreamControlCommand: vi.fn(async () => {}),
}));
vi.mock('@/lib/supabase', () => ({
  supabaseAdmin: () => ({
    from: (table: string) => {
      const filters: Record<string, unknown> = {};
      const chain: Record<string, unknown> = {};
      for (const method of ['select', 'order', 'update', 'delete', 'insert']) {
        chain[method] = (...args: unknown[]) => {
          state.calls.push([table, method, args]);
          return chain;
        };
      }
      chain.eq = (col: string, val: unknown) => {
        state.calls.push([table, 'eq', [col, val]]);
        filters[col] = val;
        return chain;
      };
      const matching = () =>
        state.rules.filter((r) => Object.entries(filters).every(([k, v]) => k === 'stream_id' || r[k] === v));
      chain.maybeSingle = async () =>
        table === 'streams' ? { data: state.stream, error: null } : { data: matching()[0] ?? null, error: null };
      chain.single = async () => ({ data: matching()[0] ?? null, error: null });
      chain.then = (resolve: (v: unknown) => void) => resolve({ data: matching(), error: null, count: matching().length });
      return chain;
    },
  }),
}));

import { DELETE as deleteAll, GET, PATCH as pause } from './route';
import { DELETE as deleteOne, PATCH as patchOne } from './[id]/route';

const row = (id: string, author_role: 'streamer' | 'mod', created_by_login: string) => ({
  id,
  trigger: 'level',
  level: 5,
  kind: 'set_visibility',
  args: { sceneId: 'live', itemId: `item-${id}`, visible: true },
  target_name: `Secret ${id}`,
  note: `note ${id}`,
  enabled: true,
  author_role,
  created_by_login,
  updated_at: '2026-12-07T00:00:00Z',
});

const streamerId = '11111111-1111-4111-8111-111111111111';
const modId = '22222222-2222-4222-8222-222222222222';
const full = { enabled: true, canSwitchScenes: true, canToggleSources: true, canManageRules: true, canRunRelay: true };
const asStreamer = () => {
  state.session = { streamId: 's1', accountId: '100', role: 'streamer', twitchLogin: 'streamer', displayName: 'Streamer' };
  state.access = full;
};
const asMod = (canManageRules = true) => {
  state.session = { streamId: 's1', accountId: '200', role: 'mod', twitchLogin: 'moda', displayName: 'ModA' };
  state.access = { ...full, canManageRules, canRunRelay: false };
};
const ctx = (id: string) => ({ params: Promise.resolve({ id }) });
const patchReq = (body: unknown) =>
  new NextRequest('http://localhost/x', { method: 'PATCH', body: JSON.stringify(body) });

beforeEach(() => {
  vi.clearAllMocks();
  state.rules = [row(streamerId, 'streamer', 'streamer'), row(modId, 'mod', 'moda')];
  state.stream = { stream_control_rules_paused: false, stream_control_hype_status: 'active' };
  state.calls = [];
});

describe('GET rules', () => {
  it('gives the streamer their own rules and only a summary of mod rules', async () => {
    asStreamer();
    const res = await GET();
    const body = await res.json();
    expect(body.rules.map((r: { id: string }) => r.id)).toEqual([streamerId]);
    expect(body.hidden).toEqual({ count: 1, enabledCount: 1, authors: ['moda'] });
    expect(body.role).toBe('streamer');
    // Nothing about the mod rule's content is anywhere in the response.
    const text = JSON.stringify(body);
    expect(text).not.toContain(modId);
    expect(text).not.toContain(`Secret ${modId}`);
    expect(text).not.toContain(`note ${modId}`);
    expect(text).not.toContain(`item-${modId}`);
  });

  it('gives a mod every rule, and no summary', async () => {
    asMod();
    const body = await (await GET()).json();
    expect(body.rules.map((r: { id: string }) => r.id).sort()).toEqual([streamerId, modId].sort());
    expect(body.hidden).toBeNull();
    expect(body.role).toBe('mod');
  });

  it('turns away a mod without the grant', async () => {
    asMod(false);
    expect((await GET()).status).toBe(403);
  });
});

describe('changing one rule', () => {
  it('lets each side change only its own rules, and hides the other side’s from the streamer', async () => {
    asStreamer();
    expect((await patchOne(patchReq({ enabled: false }), ctx(modId))).status).toBe(404);
    expect((await deleteOne(new NextRequest('http://localhost/x'), ctx(modId))).status).toBe(404);
    expect((await patchOne(patchReq({ enabled: false }), ctx(streamerId))).status).toBe(200);

    asMod();
    expect((await patchOne(patchReq({ enabled: false }), ctx(streamerId))).status).toBe(404);
    expect((await patchOne(patchReq({ enabled: false }), ctx(modId))).status).toBe(200);
  });
});

describe('the streamer’s switches for mod rules', () => {
  it('pauses mod rules', async () => {
    asStreamer();
    expect((await pause(patchReq({ paused: true }))).status).toBe(200);
    expect(state.calls).toContainEqual(['streams', 'update', [{ stream_control_rules_paused: true }]]);
  });

  it('deletes only mod rules', async () => {
    asStreamer();
    expect((await deleteAll()).status).toBe(200);
    expect(state.calls).toContainEqual(['stream_control_rules', 'eq', ['author_role', 'mod']]);
  });

  it('is the streamer’s alone', async () => {
    asMod();
    expect((await pause(patchReq({ paused: true }))).status).toBe(403);
    expect((await deleteAll()).status).toBe(403);
  });
});
