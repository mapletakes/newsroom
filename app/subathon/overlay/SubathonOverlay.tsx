'use client';

import { useCallback, useEffect, useState } from 'react';
import type { SubathonOverlayState } from '@/lib/subathon-shared';
import { DEFAULT_OVERLAY_THEME, overlayCssVars, overlayFontFamilies } from '@/lib/theme';
import { useGoogleFonts } from '@/lib/use-google-fonts';
import { useRealtimeChannel } from '@/lib/use-realtime-channel';
import { useSubathonReader } from '@/lib/use-subathon-reader';
import { useThrottled } from '@/lib/use-throttled';

/** Backstop for a dropped realtime subscription. */
const POLL_MS = 15_000;
/** Pings come once a second or faster during a gift bomb. */
const REFRESH_GAP_MS = 2000;

const count = (n: number) => n.toLocaleString('en-US');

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

  const theme = state?.theme ?? DEFAULT_OVERLAY_THEME;
  useGoogleFonts(overlayFontFamilies(theme));
  const vars = overlayCssVars(theme) as React.CSSProperties;

  // Setup aid only, like the main overlay's: a wrong link says so.
  if (invalid) {
    return (
      <div style={vars} className="ov-mono inline-block m-2 border px-3 py-1.5 text-xs">
        <span style={{ color: 'var(--ov-warnBg)' }}>
          Subathon overlay: this link doesn’t work anymore. Copy a new one from the Subathon page.
        </span>
      </div>
    );
  }
  if (!state) return null;

  const progress = state.goal ? Math.min(100, Math.max(0, (state.total / state.goal) * 100)) : null;

  return (
    <div
      style={{
        ...vars,
        background: 'var(--ov-cardBg)',
        color: 'var(--ov-cardText)',
        borderColor: 'var(--ov-border)',
        boxShadow: theme.flat ? undefined : '4px 4px 0 var(--ov-border)',
      }}
      className="m-2 border-2 px-5 py-3 max-w-[480px]"
    >
      <div className="ov-mono text-[14px] uppercase tracking-widest font-bold truncate" style={{ color: 'var(--ov-accent)' }}>
        {state.title}
      </div>
      <div className="flex items-baseline gap-3">
        <span className="ov-display text-[64px] font-black leading-none tabular-nums">{count(state.total)}</span>
        <span className="ov-mono text-[18px] uppercase tracking-widest opacity-70">
          {state.goal ? `/ ${count(state.goal)} subs` : state.total === 1 ? 'sub' : 'subs'}
        </span>
      </div>
      {progress !== null && (
        <div
          role="progressbar"
          aria-valuenow={Math.round(progress)}
          aria-valuemin={0}
          aria-valuemax={100}
          aria-label="Progress to goal"
          className="h-3 mt-2 border"
          style={{ borderColor: 'var(--ov-border)' }}
        >
          <div
            className="h-full transition-[width] duration-700"
            style={{ width: `${progress}%`, background: 'var(--ov-accent)' }}
          />
        </div>
      )}
      {showSplit && state.channels.length > 1 && (
        <ul className="mt-3 space-y-0.5">
          {state.channels.map((c) => (
            <li key={c.id} className="ov-mono flex justify-between gap-4 text-[16px]">
              <span className="truncate opacity-80">{c.displayName}</span>
              <span className="font-bold tabular-nums">{count(c.total)}</span>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
