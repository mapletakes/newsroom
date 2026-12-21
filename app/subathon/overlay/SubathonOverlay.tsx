'use client';

import { useCallback, useEffect, useState } from 'react';
import type { SubathonOverlayState } from '@/lib/subathon-shared';
import { useRealtimeChannel } from '@/lib/use-realtime-channel';
import { useSubathonReader } from '@/lib/use-subathon-reader';
import { useThrottled } from '@/lib/use-throttled';
import { SubathonCard } from './SubathonCard';

/** Backstop for a dropped realtime subscription. */
const POLL_MS = 15_000;
/** Pings come once a second or faster during a gift bomb. */
const REFRESH_GAP_MS = 2000;

export function SubathonOverlay({ token, showSplit }: { token: string; showSplit: boolean }) {
  const [state, setState] = useState<SubathonOverlayState | null>(null);
  const [invalid, setInvalid] = useState(!token);

  const refresh = useCallback(async () => {
    if (!token) return;
    try {
      const r = await fetch(`/api/subathon/overlay?token=${encodeURIComponent(token)}`, { cache: 'no-store' });
      if (r.status === 401) {
        setInvalid(true);
        setState(null);
        return;
      }
      if (!r.ok) return; // transient: keep showing the last count
      setState(await r.json());
      setInvalid(false);
    } catch {
      // Network blip: keep the last count, and keep reading chat.
    }
  }, [token]);

  const onPing = useThrottled(refresh, REFRESH_GAP_MS);
  useRealtimeChannel(state ? `subathon:${state.eventId}` : null, onPing);
  useEffect(() => {
    void refresh();
    const id = setInterval(() => void refresh(), POLL_MS);
    return () => clearInterval(id);
  }, [refresh]);

  useSubathonReader(
    state && state.canCount && state.status !== 'ended'
      ? { token, eventId: state.eventId, channels: state.channels }
      : null,
  );

  // Setup aid only, like the main overlay's: a wrong link says so.
  if (invalid) {
    return (
      <div className="font-mono inline-block m-2 bg-white text-black border border-black px-3 py-1.5 text-xs">
        Subathon overlay: this link doesn’t work anymore. Copy a new one from the Subathon page.
      </div>
    );
  }
  if (!state) return null;
  return <SubathonCard {...state} channels={showSplit ? state.channels : []} />;
}
