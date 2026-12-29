// Who can do what on a shared shelf, through the real routes and the real
// access check, over a small in-memory stand-in for the database.

import { beforeEach, describe, expect, it, vi } from 'vitest';

type Row = Record<string, unknown>;
const state = vi.hoisted(() => ({
  session: null as null | Record<string, unknown>,
  db: {} as Record<string, Record<string, unknown>[]>,
}));

vi.mock('@/lib/session', () => ({
  getSession: async () => state.session,
  getApprovedSession: async () => state.session,
  sessionLogin: (s: { displayName: string }) => s.displayName,
}));
vi.mock('@/lib/realtime', () => ({ broadcastShelfChange: vi.fn(async () => {}), broadcastWatchChange: vi.fn(async () => {}), broadcastQueueChange: vi.fn() }));
vi.mock('@/lib/list-add', () => ({ addUrlToList: vi.fn(async () => ({ ok: true, added: 1, skipped: 0 })) }));
vi.mock('@/lib/supabase', () => ({
  supabaseAdmin: () => ({
    from: (table: string) => {
      const rows = () => (state.db[table] ??= []);
      const tests: ((r: Row) => boolean)[] = [];
      let act = () => rows().filter((r) => tests.every((t) => t(r)));
      const chain: Record<string, unknown> = {};
      for (const m of ['select', 'order', 'limit']) chain[m] = () => chain;
      chain.eq = (k: string, v: unknown) => (tests.push((r) => r[k] === v), chain);
      chain.in = (k: string, v: unknown[]) => (tests.push((r) => v.includes(r[k])), chain);
      chain.update = (patch: Row) => {
        const find = act;
        act = () => find().map((r) => Object.assign(r, patch));
        return chain;
      };
      chain.delete = () => {
        const find = act;
        act = () => {
          const gone = find();
          state.db[table] = rows().filter((r) => !gone.includes(r));
          return gone;
        };
        return chain;
      };
      const add = (row: Row) => {
        act = () => {
          const made = { id: `${table}-${rows().length + 1}`, ...row };
          rows().push(made);
          return [made];
        };
        return chain;
      };
      chain.insert = add;
      chain.upsert = (row: Row) =>
        rows().some((r) => Object.keys(row).every((k) => r[k] === row[k])) ? ((act = () => []), chain) : add(row);
      chain.maybeSingle = chain.single = async () => ({ data: act()[0] ?? null, error: null });
      chain.then = (done: (v: unknown) => void) => {
        const data = act();
        done({ data, count: data.length, error: null });
      };
      return chain;
    },
  }),
}));

import { broadcastShelfChange } from '@/lib/realtime';
import { GET as listAll } from './route';
import { POST as join } from './join/route';
import { DELETE as removeShelf, GET as read, PATCH as rename } from './[id]/route';
import { DELETE as removeMember } from './[id]/members/route';
import { POST as invite } from './[id]/invite/route';
import { POST as share } from './[id]/share/route';
import { POST as addItem } from './[id]/items/route';
import { DELETE as removeItem } from './[id]/items/[itemId]/route';
import { POST as reorder } from './[id]/items/reorder/route';
import { POST as addSegment } from './[id]/segments/route';

const SHELF = '0b5e54a4-0000-4000-8000-000000000001';
const as = {
  kat: { streamId: 'kat', role: 'streamer', displayName: 'Kat', twitchUserId: '1' },
  sam: { streamId: 'sam', role: 'streamer', displayName: 'Sam', twitchUserId: '2' },
  samsMod: { streamId: 'sam', role: 'mod', displayName: 'Mo', twitchUserId: '3' },
  katsCurator: { streamId: 'kat', role: 'mod', displayName: 'Cy', twitchUserId: '4' },
  stranger: { streamId: 'zed', role: 'streamer', displayName: 'Zed', twitchUserId: '5' },
};
const ctx = { params: Promise.resolve({ id: SHELF, itemId: 'i1' }) };
// The routes only read the body, so a plain Request stands in for NextRequest.
const req = (body: unknown = {}) => new Request('http://x', { method: 'POST', body: JSON.stringify(body) }) as never;
const joinAs = async (who: Record<string, unknown>, token = 'TOKEN') => {
  state.session = who;
  return join(req({ token }));
};

const editing = {
  add: () => addItem(req({ url: 'https://example.com' }), ctx),
  remove: () => removeItem(req(), ctx),
  reorder: () => reorder(req({ ids: ['i1'] }), ctx),
  rename: () => rename(req({ name: 'New' }), ctx),
  segment: () => addSegment(req({ name: 'S' }), ctx),
};
const ownerOnly = {
  delete: () => removeShelf(req(), ctx),
  invite: () => invite(req(), ctx),
  removeSomeone: () => removeMember(req({ memberId: 'list_members-1' }), ctx),
  readOnlyLink: () => share(req(), ctx),
};
const statuses = async (calls: Record<string, () => Promise<Response>>) =>
  Object.fromEntries(await Promise.all(Object.entries(calls).map(async ([k, f]) => [k, (await f()).status])));
const every = (calls: object, status: number) => Object.fromEntries(Object.keys(calls).map((k) => [k, status]));

beforeEach(() => {
  vi.clearAllMocks();
  state.db = {
    streams: [
      { id: 'kat', display_name: 'Kat', shared_shelves_enabled: true, approved: true },
      { id: 'sam', display_name: 'Sam', shared_shelves_enabled: false, approved: true },
      { id: 'zed', display_name: 'Zed', shared_shelves_enabled: true, approved: true },
    ],
    moderators: [
      { stream_id: 'kat', twitch_user_id: '4', can_curate: true },
      { stream_id: 'sam', twitch_user_id: '3', can_curate: true },
    ],
    lists: [{ id: SHELF, stream_id: 'kat', name: 'Movie night', invite_token: 'TOKEN', share_token: 'READONLY' }],
    list_items: [{ id: 'i1', list_id: SHELF, normalized_url: 'a', position: 1 }],
    list_members: [],
    submissions: [{ id: 'sub1', stream_id: 'sam', normalized_url: 'b', mod_notes: 'private aside' }],
  };
});

describe('before being invited', () => {
  it('nobody outside the channel can read or change it', async () => {
    for (const who of [as.sam, as.stranger, as.samsMod]) {
      state.session = who;
      expect((await read(req(), ctx)).status).toBe(404);
      expect(await statuses({ ...editing, ...ownerOnly })).toEqual(every({ ...editing, ...ownerOnly }, 404));
    }
    expect(state.db.list_items).toHaveLength(1);
  });
});

describe('an invited streamer', () => {
  beforeEach(async () => {
    expect((await joinAs(as.sam)).status).toBe(200);
  });

  it('can do all the editing, and each change is announced', async () => {
    vi.mocked(broadcastShelfChange).mockClear();
    expect(await statuses(editing)).toEqual(every(editing, 200));
    expect(broadcastShelfChange).toHaveBeenCalledTimes(Object.keys(editing).length);
  });

  it("cannot delete it, invite others, remove people or touch the read-only link", async () => {
    expect(await statuses(ownerOnly)).toEqual(every(ownerOnly, 403));
    expect(state.db.lists).toHaveLength(1);
    expect(state.db.list_members).toHaveLength(1);
  });

  it('is never shown the links', async () => {
    const text = await (await read(req(), ctx)).text();
    expect(text).not.toContain('TOKEN');
    expect(text).not.toContain('READONLY');
    expect(JSON.parse(text)).toMatchObject({ owner: 'Kat', members: [{ name: 'Sam' }], access: { role: 'member' } });
  });

  it('finds it under shelves shared with them', async () => {
    expect((await (await listAll()).json()).shared).toMatchObject([{ id: SHELF, name: 'Movie night', owner: 'Kat' }]);
  });

  it('does not bring their mods along', async () => {
    state.session = as.samsMod;
    expect((await read(req(), ctx)).status).toBe(404);
    expect((await editing.add()).status).toBe(404);
    expect((await (await listAll()).json()).shared).toEqual([]);
  });

  it("does not carry their own mods' notes onto it", async () => {
    expect((await addItem(req({ submissionIds: ['sub1'] }), ctx)).status).toBe(200);
    expect(state.db.list_items.at(-1)).toMatchObject({ normalized_url: 'b', note: null });
  });

  it('can leave', async () => {
    expect((await removeMember(req(), ctx)).status).toBe(200);
    expect((await read(req(), ctx)).status).toBe(404);
  });

  it('loses access when removed, and the old link will not let them back', async () => {
    state.session = as.kat;
    const { members } = await (await read(req(), ctx)).json();
    expect((await removeMember(req({ memberId: members[0].id }), ctx)).status).toBe(200);
    state.session = as.sam;
    expect((await editing.add()).status).toBe(404);
    expect((await joinAs(as.sam)).status).toBe(404);
  });

  it('is suspended while the owner has the module off, and back when it is on', async () => {
    state.db.streams[0].shared_shelves_enabled = false;
    expect((await read(req(), ctx)).status).toBe(404);
    expect((await (await listAll()).json()).shared).toEqual([]);
    state.db.streams[0].shared_shelves_enabled = true;
    expect((await read(req(), ctx)).status).toBe(200);
  });
});

describe('invite links', () => {
  it('cannot be used while acting as a mod, or with the read-only link', async () => {
    expect((await joinAs(as.samsMod)).status).toBe(409);
    expect((await joinAs(as.sam, 'READONLY')).status).toBe(404);
    expect((await joinAs(as.sam, '')).status).toBe(404);
    expect(state.db.list_members).toHaveLength(0);
  });

  it('joining twice, or on your own shelf, adds nobody', async () => {
    await joinAs(as.sam);
    await joinAs(as.sam);
    await joinAs(as.kat);
    expect(state.db.list_members).toHaveLength(1);
  });

  it('stop working once replaced', async () => {
    state.session = as.kat;
    const { token } = await (await invite(req({ regenerate: true }), ctx)).json();
    expect((await joinAs(as.sam)).status).toBe(404);
    expect((await joinAs(as.sam, token)).status).toBe(200);
  });
});

describe('the owning channel', () => {
  it('keeps its curate mods editing, but only the streamer invites', async () => {
    state.session = as.katsCurator;
    expect(await statuses(editing)).toEqual(every(editing, 200));
    expect((await invite(req(), ctx)).status).toBe(403);
    expect((await (await read(req(), ctx)).json()).inviteToken).toBeNull();
  });

  it('works as before without the module, and announces nothing', async () => {
    state.db.streams[0].shared_shelves_enabled = false;
    state.session = as.kat;
    expect(await statuses(editing)).toEqual(every(editing, 200));
    expect((await invite(req(), ctx)).status).toBe(403);
    expect(broadcastShelfChange).not.toHaveBeenCalled();
  });
});
