import { NextRequest, NextResponse } from 'next/server';
import { checkRateLimit, hashKey } from '@/lib/ratelimit';
import { broadcastWatchChange } from '@/lib/realtime';
import { getApprovedSession } from '@/lib/session';
import { requireShelf } from '@/lib/shelf-access';
import { toWatchState, watchSnapshot, type WatchStateRow } from '@/lib/shelf-watch';
import { supabaseAdmin } from '@/lib/supabase';
import { VIEWER_STALE_S, watchableVideoId } from '@/lib/watch-shared';

export const dynamic = 'force-dynamic';

// The shared video on a shelf's Watch page (see lib/watch-shared.ts).
//
// Browsers never tell each other what to do directly. The realtime topics can
// be used by anyone holding the public key, so a command sent over one could
// come from a stranger. Every change goes through here, where access to the
// shelf is checked, and the ping only says "ask the server again".

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
/** How far back a change may be dated, to allow for its trip here. */
const MAX_BACKDATE_MS = 3000;

const reply = (body: unknown, status = 200) =>
  NextResponse.json(body, { status, headers: { 'Cache-Control': 'no-store' } });

const failed = (what: string, err: unknown) => {
  console.error(`shelf watch: ${what} failed:`, err);
  return reply({ error: 'failed' }, 500);
};

export async function POST(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const body = await req.json().catch(() => ({}));
  const clientId = String(body?.clientId || '');
  if (!UUID.test(clientId) || !UUID.test(id)) return reply({ error: 'bad-request' }, 400);

  // Leaving only removes your own row, and has to work for someone who has
  // just lost access: otherwise they'd still be listed as watching.
  if (body.action === 'leave') {
    const session = await getApprovedSession();
    if (!session) return reply({ error: 'unauthenticated' }, 401);
    const { error } = await supabaseAdmin().rpc('shelf_watch_leave', {
      p_list_id: id,
      p_client_id: clientId,
      p_account_id: session.accountId,
    });
    if (error) return failed('leave', error.message);
    await broadcastWatchChange(id);
    return reply({ ok: true });
  }

  const shelf = await requireShelf(id);
  if (!shelf.ok) return shelf.response;
  const { sb, session, list } = shelf;
  if (!shelf.access.sharing) return reply({ error: 'forbidden' }, 403);
  const limit = await checkRateLimit('watch', hashKey(session.accountId));
  if (!limit.ok) return reply({ error: 'rate-limited' }, 429);
  const name = session.displayName.slice(0, 100);

  try {
    switch (body.action) {
      case 'join': {
        const { error } = await sb.rpc('shelf_watch_join', {
          p_list_id: list.id,
          p_client_id: clientId,
          p_account_id: session.accountId,
          p_display_name: name,
          p_stale_s: VIEWER_STALE_S,
        });
        if (error) return failed('join', error.message);
        const snapshot = await watchSnapshot(sb, list.id);
        await broadcastWatchChange(list.id);
        return reply(snapshot);
      }

      // The check-in, and the answer to a ping. An upsert rather than an
      // update: a laptop that slept past the cutoff may have been cleared out.
      case 'sync': {
        const { error } = await sb.from('shelf_watch_viewers').upsert(
          {
            list_id: list.id,
            client_id: clientId,
            account_id: session.accountId,
            display_name: name,
            seen_at: new Date().toISOString(),
          },
          { onConflict: 'list_id,client_id' },
        );
        if (error) return failed('check-in', error.message);
        return reply(await watchSnapshot(sb, list.id));
      }

      case 'pick': {
        const itemId = String(body.itemId || '');
        if (!UUID.test(itemId)) return reply({ error: 'bad-request' }, 400);
        const { data: item, error: itemError } = await sb
          .from('list_items')
          .select('url, kind')
          .eq('id', itemId)
          .eq('list_id', list.id)
          .maybeSingle();
        if (itemError) return failed('item lookup', itemError.message);
        if (!item) return reply({ error: 'not found' }, 404);
        if (!watchableVideoId(item)) return reply({ error: 'not-playable' }, 422);
        const { data, error } = await sb
          .rpc('shelf_watch_pick', { p_list_id: list.id, p_item_id: itemId, p_by: name })
          .single();
        if (error) return failed('pick', error.message);
        await broadcastWatchChange(list.id);
        return reply({ state: toWatchState(data as WatchStateRow), now: Date.now() });
      }

      case 'set': {
        const { itemId, playing, position, rate, at } = body;
        if (
          typeof itemId !== 'string' || !UUID.test(itemId) ||
          typeof playing !== 'boolean' ||
          !Number.isFinite(position) || position < 0 || position > 1_000_000 ||
          !Number.isFinite(rate) || rate < 0.25 || rate > 2
        ) {
          return reply({ error: 'bad-request' }, 400);
        }
        const now = Date.now();
        const when = Number.isFinite(at) ? Math.min(now, Math.max(now - MAX_BACKDATE_MS, at)) : now;
        const { data, error } = await sb
          .rpc('shelf_watch_set', {
            p_list_id: list.id,
            p_item_id: itemId,
            p_playing: playing,
            p_position_s: position,
            p_rate: rate,
            p_at: new Date(when).toISOString(),
            p_by: name,
          })
          .maybeSingle();
        if (error) return failed('change', error.message);
        // Someone switched the video while this was on its way.
        if (!data) return reply({ error: 'not-current' }, 409);
        await broadcastWatchChange(list.id);
        return reply({ state: toWatchState(data as WatchStateRow), now: Date.now() });
      }

      default:
        return reply({ error: 'bad-request' }, 400);
    }
  } catch (err) {
    return failed(String(body.action), err);
  }
}
