// Who may see and change a shelf. Every shelf page and API route asks here.
//
// Two ways in:
//  - the shelf belongs to the channel you're signed in to. The streamer and
//    their curate mods can edit; other mods can look.
//  - the owner invited your channel (the shared shelves module). That's for
//    the streamer themselves, not their mods.

import { NextResponse } from 'next/server';
import { sessionCanCurate } from './curate';
import { broadcastShelfChange } from './realtime';
import { getApprovedSession, type Session } from './session';
import { supabaseAdmin } from './supabase';

type Sb = ReturnType<typeof supabaseAdmin>;

export type ShelfRow = {
  id: string;
  stream_id: string;
  name: string;
  position: number | null;
  share_token: string | null;
  invite_token?: string | null;
  ungrouped_position: number | null;
  created_at: string;
  updated_at: string;
};

export type ShelfAccess = {
  list: ShelfRow;
  role: 'owner' | 'member';
  canEdit: boolean;
  /** Invite people, remove them, reset the link: the owning streamer only. */
  canInvite: boolean;
  /** The owner has the shared shelves module, so changes are announced. */
  sharing: boolean;
};

/** Whether this channel can share its shelves for editing right now. */
export async function canShareShelves(sb: Sb, streamId: string): Promise<boolean> {
  const { data } = await sb
    .from('streams')
    .select('shared_shelves_enabled, approved')
    .eq('id', streamId)
    .maybeSingle();
  return data?.shared_shelves_enabled === true && data.approved !== false;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export async function getShelfAccess(sb: Sb, session: Session, listId: string): Promise<ShelfAccess | null> {
  if (!UUID.test(listId)) return null;
  const { data, error } = await sb.from('lists').select('*').eq('id', listId).maybeSingle();
  // Thrown, not "no": a page that hears no tells people they've lost access.
  if (error) throw new Error(`shelf lookup failed: ${error.message}`);
  const list = data as ShelfRow | null;
  if (!list) return null;

  if (list.stream_id === session.streamId) {
    const [canEdit, sharing] = await Promise.all([sessionCanCurate(session), canShareShelves(sb, list.stream_id)]);
    return { list, role: 'owner', canEdit, canInvite: sharing && session.role === 'streamer', sharing };
  }

  if (session.role !== 'streamer') return null;
  const [{ data: member, error: memberError }, sharing] = await Promise.all([
    sb.from('list_members').select('id').eq('list_id', list.id).eq('stream_id', session.streamId).maybeSingle(),
    canShareShelves(sb, list.stream_id),
  ]);
  if (memberError) throw new Error(`shelf member lookup failed: ${memberError.message}`);
  if (!member || !sharing) return null;
  return { list, role: 'member', canEdit: true, canInvite: false, sharing };
}

type Guarded =
  | {
      ok: true;
      sb: Sb;
      session: Session;
      list: ShelfRow;
      access: ShelfAccess;
      /** Tell other open copies of this shelf to refetch. */
      changed: () => Promise<void>;
    }
  | { ok: false; response: NextResponse };

const refuse = (error: string, status: number): Guarded => ({
  ok: false,
  response: NextResponse.json({ error }, { status }),
});

/** For routes that change a shelf. 'edit' is anyone who can work on it,
 *  'curate' the owning channel only, 'invite' the owning streamer only. */
export async function requireShelf(listId: string, need: 'edit' | 'curate' | 'invite' = 'edit'): Promise<Guarded> {
  const session = await getApprovedSession();
  if (!session) return refuse('unauthenticated', 401);
  const sb = supabaseAdmin();
  const access = await getShelfAccess(sb, session, listId);
  if (!access) return refuse('not found', 404);
  const allowed =
    need === 'invite' ? access.canInvite : need === 'curate' ? access.canEdit && access.role === 'owner' : access.canEdit;
  if (!allowed) return refuse('forbidden', 403);
  return {
    ok: true,
    sb,
    session,
    list: access.list,
    access,
    changed: async () => {
      if (access.sharing) await broadcastShelfChange(access.list.id);
    },
  };
}

export type ShelfMember = { id: string; name: string };

const nameOf = (s: { display_name?: string | null; twitch_login?: string | null } | null | undefined) =>
  s?.display_name || s?.twitch_login || 'A streamer';

/** Everyone invited in, and whose shelf it is. */
export async function shelfPeople(sb: Sb, list: ShelfRow): Promise<{ owner: string; members: ShelfMember[] }> {
  const { data: rows } = await sb
    .from('list_members')
    .select('id, stream_id')
    .eq('list_id', list.id)
    .order('joined_at', { ascending: true });
  const { data: streams } = await sb
    .from('streams')
    .select('id, display_name, twitch_login')
    .in('id', [list.stream_id, ...(rows ?? []).map((r) => r.stream_id)]);
  const byId = new Map((streams ?? []).map((s) => [s.id, s]));
  return {
    owner: nameOf(byId.get(list.stream_id)),
    members: (rows ?? []).map((r) => ({ id: r.id, name: nameOf(byId.get(r.stream_id)) })),
  };
}

export type SharedShelf = { id: string; name: string; owner: string; updated_at: string };

/** Shelves other streamers have invited this one to. */
export async function shelvesSharedWith(sb: Sb, session: Session): Promise<SharedShelf[]> {
  if (session.role !== 'streamer') return [];
  const { data: rows } = await sb.from('list_members').select('list_id').eq('stream_id', session.streamId);
  if (!rows?.length) return [];
  const { data: lists } = await sb
    .from('lists')
    .select('id, name, stream_id, updated_at')
    .in('id', rows.map((r) => r.list_id))
    .order('updated_at', { ascending: false });
  if (!lists?.length) return [];
  const { data: owners } = await sb
    .from('streams')
    .select('id, display_name, twitch_login, shared_shelves_enabled, approved')
    .in('id', [...new Set(lists.map((l) => l.stream_id))]);
  const byId = new Map((owners ?? []).map((o) => [o.id, o]));
  return lists.flatMap((l) => {
    const o = byId.get(l.stream_id);
    if (o?.shared_shelves_enabled !== true || o.approved === false) return [];
    return [{ id: l.id, name: l.name, owner: nameOf(o), updated_at: l.updated_at }];
  });
}

export type ShelfInvite = { listId: string; ownerStreamId: string; name: string; owner: string };

/** What an invite link opens, or null if it was reset or sharing is off. */
export async function findInvite(sb: Sb, token: string): Promise<ShelfInvite | null> {
  if (!token) return null;
  const { data: list } = await sb.from('lists').select('id, name, stream_id').eq('invite_token', token).maybeSingle();
  if (!list || !(await canShareShelves(sb, list.stream_id))) return null;
  const { data: owner } = await sb
    .from('streams')
    .select('display_name, twitch_login')
    .eq('id', list.stream_id)
    .maybeSingle();
  return { listId: list.id, ownerStreamId: list.stream_id, name: list.name, owner: nameOf(owner) };
}
