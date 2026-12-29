// Watching a shelf together, server side: reading the shared state.

import type { supabaseAdmin } from './supabase';
import { VIEWER_STALE_S, type WatchSnapshot, type WatchState } from './watch-shared';

type Sb = ReturnType<typeof supabaseAdmin>;

export type WatchStateRow = {
  item_id: string | null;
  playing: boolean;
  position_s: number;
  rate: number;
  at: string;
  version: number;
  updated_by: string | null;
};

export function toWatchState(r: WatchStateRow): WatchState {
  return {
    itemId: r.item_id,
    playing: r.playing,
    position: r.position_s,
    rate: r.rate,
    at: Date.parse(r.at),
    version: Number(r.version),
    by: r.updated_by,
  };
}

export async function watchSnapshot(sb: Sb, listId: string): Promise<WatchSnapshot> {
  const [state, viewers] = await Promise.all([
    sb.from('shelf_watch_states').select('*').eq('list_id', listId).maybeSingle(),
    sb
      .from('shelf_watch_viewers')
      .select('client_id, display_name')
      .eq('list_id', listId)
      .gte('seen_at', new Date(Date.now() - VIEWER_STALE_S * 1000).toISOString())
      .order('client_id'),
  ]);
  if (state.error) throw new Error(state.error.message);
  if (viewers.error) throw new Error(viewers.error.message);
  return {
    state: state.data ? toWatchState(state.data as WatchStateRow) : null,
    viewers: (viewers.data ?? []).map((v) => ({ clientId: v.client_id, name: v.display_name })),
    now: Date.now(),
  };
}
