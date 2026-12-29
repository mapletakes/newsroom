'use client';

// Watching a shelf together: joining, leaving, and keeping the shared playback
// state current. The player side is lib/watch-sync.ts; the server is
// app/api/lists/[id]/watch.

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { toast } from 'sonner';
import { useRealtimeChannel } from './use-realtime-channel';
import { HEARTBEAT_MS, type WatchIntent, type WatchSnapshot, type WatchState } from './watch-shared';

type Listener = (state: WatchState | null) => void;

export type ShelfWatch = {
  joined: boolean;
  joining: boolean;
  /** Names of everyone else with the page open. */
  others: string[];
  state: WatchState | null;
  join: () => void;
  /** Put a video on for everyone. */
  pick: (itemId: string) => void;
  /** Tell everyone what this person just did to the video. */
  send: (itemId: string, intent: WatchIntent) => void;
  /** Hear every state the server confirms, starting with the current one. */
  subscribe: (listener: Listener) => () => void;
  serverNow: () => number;
};

/** `onLost`: the shelf can't be opened any more. */
export function useShelfWatch(shelfId: string, onLost: () => void): ShelfWatch {
  const endpoint = `/api/lists/${shelfId}/watch`;
  const lost = useRef(onLost);
  useEffect(() => {
    lost.current = onLost;
  }, [onLost]);
  const [clientId] = useState(() => crypto.randomUUID());
  const [joined, setJoined] = useState(false);
  const [joining, setJoining] = useState(false);
  const [snapshot, setSnapshot] = useState<Pick<WatchSnapshot, 'state' | 'viewers'>>({ state: null, viewers: [] });

  const joinedRef = useRef(false);
  const stateRef = useRef<WatchState | null>(null);
  const listeners = useRef(new Set<Listener>());

  // ── Server clock ──
  // Each answer gives a reading, off by at most half its round trip, so the
  // quickest answer so far wins. The bar loosens slowly to follow real change.
  const clock = useRef({ offset: 0, rtt: Infinity });
  const serverNow = useCallback(() => Date.now() + clock.current.offset, []);

  const request = useCallback(
    async (body: Record<string, unknown>) => {
      const sent = Date.now();
      const r = await fetch(endpoint, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ clientId, ...body }),
      });
      const data = await r.json().catch(() => ({}));
      const got = Date.now();
      if (r.ok && typeof data.now === 'number') {
        const rtt = got - sent;
        const c = clock.current;
        clock.current = rtt <= c.rtt ? { offset: data.now - (sent + got) / 2, rtt } : { ...c, rtt: c.rtt + 5 };
      }
      return { status: r.status, ok: r.ok, data };
    },
    [clientId, endpoint],
  );

  // A beacon, because it also has to work while the tab is closing.
  const sayGoodbye = useCallback(() => {
    navigator.sendBeacon?.(endpoint, new Blob([JSON.stringify({ action: 'leave', clientId })], { type: 'application/json' }));
  }, [clientId, endpoint]);

  const accept = useCallback((state: WatchState | null) => {
    // Answers can arrive out of order.
    if (state && stateRef.current && state.version < stateRef.current.version) return;
    stateRef.current = state;
    setSnapshot((s) => ({ ...s, state }));
    for (const l of [...listeners.current]) l(state);
  }, []);

  // ── Reading ──
  // While a change of ours is on its way, what the server says is already out
  // of date. Skip it, and ask again once the change has landed.
  const sending = useRef(false);
  const queued = useRef<Record<string, unknown> | null>(null);
  const syncing = useRef(false);
  const again = useRef(false);

  const refresh = useCallback(async () => {
    if (!joinedRef.current) return;
    if (syncing.current || sending.current) {
      again.current = true;
      return;
    }
    syncing.current = true;
    try {
      do {
        again.current = false;
        const r = await request({ action: 'sync' });
        if (!joinedRef.current) break;
        if (r.status === 401 || r.status === 403 || r.status === 404) {
          joinedRef.current = false;
          setJoined(false);
          sayGoodbye(); // or the others would still see us here
          lost.current();
        }
        if (!r.ok) break;
        setSnapshot((s) => ({ ...s, viewers: r.data.viewers }));
        if (sending.current) again.current = true;
        else accept(r.data.state);
      } while (again.current && !sending.current);
    } catch {
      // Offline or a dropped request: the next check-in covers it.
    } finally {
      syncing.current = false;
    }
  }, [accept, request, sayGoodbye]);

  useRealtimeChannel(`watch:${shelfId}`, () => void refresh());

  useEffect(() => {
    if (!joined) return;
    const id = setInterval(() => void refresh(), HEARTBEAT_MS);
    return () => clearInterval(id);
  }, [joined, refresh]);

  // ── Changing ──
  // One at a time, newest wins: dragging the bar around shouldn't queue up
  // every stop along the way.
  const change = useCallback(
    (body: Record<string, unknown>) => {
      queued.current = body;
      if (sending.current) return;
      sending.current = true;
      void (async () => {
        let result: { ok: boolean; status: number; data: { state?: WatchState } } | null = null;
        while (queued.current) {
          const body = queued.current;
          queued.current = null;
          result = await request(body).catch(() => null);
        }
        sending.current = false;
        if (!joinedRef.current) return;
        if (result?.ok && result.data.state) {
          accept(result.data.state);
          if (again.current) void refresh();
          return;
        }
        // 409: someone switched the video meanwhile, nothing to report.
        if (result?.status !== 409) toast.error("That didn't reach the others");
        void refresh();
      })();
    },
    [accept, refresh, request],
  );
  const send = useCallback(
    (itemId: string, intent: WatchIntent) => {
      // Our player hasn't caught up with a switch that's still on its way.
      if (queued.current?.action === 'pick') return;
      change({ action: 'set', itemId, ...intent, at: serverNow() });
    },
    [change, serverNow],
  );
  const pick = useCallback((itemId: string) => change({ action: 'pick', itemId }), [change]);

  // ── Joining and leaving ──
  const mounted = useRef(false);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  const join = useCallback(async () => {
    if (joinedRef.current) return;
    setJoining(true);
    try {
      const r = await request({ action: 'join' });
      if (!r.ok) throw new Error(String(r.status));
      if (!mounted.current) return sayGoodbye(); // left while joining
      joinedRef.current = true;
      setSnapshot((s) => ({ ...s, viewers: r.data.viewers }));
      accept(r.data.state);
      setJoined(true);
    } catch {
      toast.error("Couldn't start watching together");
    } finally {
      setJoining(false);
    }
  }, [accept, request, sayGoodbye]);

  useEffect(() => {
    if (!joined) return;
    window.addEventListener('pagehide', sayGoodbye);
    return () => {
      window.removeEventListener('pagehide', sayGoodbye);
      if (joinedRef.current) {
        joinedRef.current = false;
        sayGoodbye();
      }
    };
  }, [joined, sayGoodbye]);

  const subscribe = useCallback((listener: Listener) => {
    listeners.current.add(listener);
    listener(stateRef.current);
    return () => {
      listeners.current.delete(listener);
    };
  }, []);

  const { state, viewers } = snapshot;
  return useMemo(
    () => ({
      joined,
      joining,
      others: viewers.filter((v) => v.clientId !== clientId).map((v) => v.name),
      state,
      join: () => void join(),
      pick,
      send,
      subscribe,
      serverNow,
    }),
    [clientId, join, joined, joining, pick, send, serverNow, state, subscribe, viewers],
  );
}
