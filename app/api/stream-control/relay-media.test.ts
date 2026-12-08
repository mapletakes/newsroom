import { beforeEach, describe, expect, it, vi } from 'vitest';
import { NextRequest } from 'next/server';

type Result = { data?: unknown; error?: { message: string } | null };

const state = vi.hoisted(() => ({
  session: null as Record<string, unknown> | null,
  access: {} as Record<string, unknown>,
  results: {} as Record<string, unknown[]>,
  calls: [] as [string, string, unknown[]][],
  removed: [] as string[][],
  signed: [] as string[],
}));

vi.mock('@/lib/session', () => ({
  getApprovedSession: vi.fn(async () => state.session),
  sessionLogin: (s: { twitchLogin?: string; displayName: string }) => s.twitchLogin || s.displayName,
}));
vi.mock('@/lib/stream-control', async (orig) => ({
  ...(await orig<typeof import('@/lib/stream-control')>()),
  getStreamControlAccess: vi.fn(async () => state.access),
}));
vi.mock('@/lib/realtime', () => ({
  broadcastStreamControlChange: vi.fn(async () => {}),
  broadcastStreamControlCommand: vi.fn(async () => {}),
}));
vi.mock('@/lib/supabase', () => ({
  supabaseAdmin: () => ({
    from: (table: string) => {
      const next = () => ((state.results[table] ?? []).shift() ?? { data: null, error: null }) as Result;
      const chain: Record<string, unknown> = {};
      for (const method of ['select', 'eq', 'update']) {
        chain[method] = (...args: unknown[]) => {
          state.calls.push([table, method, args]);
          return chain;
        };
      }
      chain.then = (resolve: (v: unknown) => void) => resolve(next());
      chain.maybeSingle = async () => next();
      return chain;
    },
    storage: {
      from: () => ({
        createSignedUrl: async (path: string) => {
          state.signed.push(path);
          return { data: { signedUrl: `https://store.test/${path}?token=t` } };
        },
        remove: async (paths: string[]) => {
          state.removed.push(paths);
          return { error: null };
        },
      }),
    },
  }),
}));

import { POST as plan } from './relay/media/route';
import { POST as delivered } from './relay/media/[id]/delivered/route';

const relayAccess = { enabled: true, canSwitchScenes: true, canToggleSources: true, canManageRules: true, canRunRelay: true };
const modAccess = { ...relayAccess, canRunRelay: false };
const a = '11111111-1111-4111-8111-111111111111';
const b = '22222222-2222-4222-8222-222222222222';

const deliver = (id: string, body: unknown) =>
  delivered(new NextRequest(`http://localhost/api/stream-control/relay/media/${id}/delivered`, { method: 'POST', body: JSON.stringify(body) }), {
    params: Promise.resolve({ id }),
  });
const updates = () => state.calls.filter(([, m]) => m === 'update').map(([, , args]) => args[0]);

beforeEach(() => {
  state.session = { streamId: 's1', accountId: '100', role: 'streamer', twitchUserId: '100', twitchLogin: 'me', displayName: 'Me' };
  state.access = relayAccess;
  state.results = {};
  state.calls = [];
  state.removed = [];
  state.signed = [];
});

describe('POST relay/media', () => {
  it('lists every upload by file name, and links only the ones still in storage', async () => {
    state.results.stream_control_media = [
      {
        data: [
          { id: a, name: 'Clip', mime: 'video/quicktime', bytes: 100, storage_path: `s1/${a}.mov`, delivered_at: null },
          { id: b, name: 'Pic', mime: 'image/png', bytes: 50, storage_path: `s1/${b}.png`, delivered_at: '2026-12-07T00:00:00Z' },
        ],
      },
    ];
    const body = await (await plan()).json();
    expect(body).toEqual({
      files: [`${a}.mov`, `${b}.png`],
      downloads: [{ id: a, name: 'Clip', file: `${a}.mov`, bytes: 100, url: `https://store.test/s1/${a}.mov?token=t` }],
    });
    expect(state.signed).toEqual([`s1/${a}.mov`]);
  });

  it('is only for the relay', async () => {
    state.access = modAccess;
    expect((await plan()).status).toBe(403);
  });
});

describe('POST relay/media/<id>/delivered', () => {
  const row = { id: a, bytes: 100, storage_path: `s1/${a}.mov`, status: 'ready', delivered_at: null };

  it('deletes the storage copy once the sizes match, and records it', async () => {
    state.results.stream_control_media = [{ data: row }, { error: null }];
    const res = await deliver(a, { bytes: 100 });
    expect(res.status).toBe(200);
    expect(state.removed).toEqual([[`s1/${a}.mov`]]);
    expect(updates()[0]).toMatchObject({ delivered_at: expect.any(String) });
  });

  it("keeps the only copy when the relay's file is the wrong size", async () => {
    state.results.stream_control_media = [{ data: row }];
    const res = await deliver(a, { bytes: 99 });
    expect(res.status).toBe(409);
    expect(state.removed).toEqual([]);
    expect(updates()).toEqual([]);
  });

  it('is a no-op once delivered, and refuses unknown or unfinished uploads', async () => {
    state.results.stream_control_media = [{ data: { ...row, delivered_at: '2026-12-07T00:00:00Z' } }];
    expect((await deliver(a, { bytes: 1 })).status).toBe(200);
    state.results.stream_control_media = [{ data: { ...row, status: 'pending' } }];
    expect((await deliver(a, { bytes: 100 })).status).toBe(404);
    expect((await deliver('not-a-uuid', { bytes: 100 })).status).toBe(404);
    expect(state.removed).toEqual([]);
  });

  it('is only for the relay', async () => {
    state.access = modAccess;
    expect((await deliver(a, { bytes: 100 })).status).toBe(403);
  });
});
