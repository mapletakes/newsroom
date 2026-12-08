'use client';

import { useEffect, useRef } from 'react';
import { createClient, type RealtimeChannel, type SupabaseClient } from '@supabase/supabase-js';

// Single shared browser client for Realtime. Uses the public anon key.
let browserClient: SupabaseClient | null = null;

function getBrowserClient(): SupabaseClient | null {
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const key = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;
  if (!url || !key) return null;
  if (!browserClient) {
    browserClient = createClient(url, key, {
      auth: { persistSession: false, autoRefreshToken: false },
    });
  }
  return browserClient;
}

// ── One channel per topic, shared by every subscriber ────────────────────────
//
// supabase-js hands back the EXISTING channel when asked for a topic it already
// holds, even one that is mid-way through leaving. Subscribing to that does
// nothing, and once the server acks the leave the channel closes, taking every
// listener with it. So when each hook owned its own channel, a client-side
// navigation (deck → mod view, both on `queue:…`) went: old page's cleanup
// starts leaving, new page grabs that same leaving channel, leave completes,
// and the new page silently had no realtime until its slow poll. Two
// components on one page sharing a topic had the mirror problem: whichever
// unmounted first tore the channel down under the other.
//
// So channels are owned here, not by hooks: one per topic, ref-counted by its
// listeners. The last listener leaving starts a short grace period rather than
// tearing down at once, so the page you navigate to picks up the still-joined
// channel. And a new channel for a topic is only opened once the previous one
// has finished leaving.

type Entry = {
  topic: string;
  listeners: Set<() => void>;
  channel: RealtimeChannel | null;
  releaseTimer: ReturnType<typeof setTimeout> | null;
};

/** Long enough to span a client-side navigation's unmount → mount. */
export const RELEASE_DELAY_MS = 1000;

const entries = new Map<string, Entry>();
/** Topics whose previous channel is still leaving: open the next one after. */
const removals = new Map<string, Promise<unknown>>();

function openChannel(sb: SupabaseClient, entry: Entry) {
  const prior = removals.get(entry.topic);
  if (prior) {
    // Still the live entry with no channel once the old one is gone → open.
    // (If every listener left meanwhile, the entry was dropped and this no-ops.)
    void prior.then(() => {
      if (entries.get(entry.topic) === entry && !entry.channel) openChannel(sb, entry);
    });
    return;
  }

  try {
    entry.channel = sb
      .channel(entry.topic)
      .on('broadcast', { event: 'changed' }, () => {
        // Copy: a listener may unsubscribe (unmount) while we're notifying.
        for (const listener of [...entry.listeners]) listener();
      })
      .subscribe((status) => {
        // Visibility only — no auto-retry (see useRealtimeChannel's doc
        // comment). The caller's own poll is what recovers.
        if (status === 'CHANNEL_ERROR' || status === 'TIMED_OUT' || status === 'CLOSED') {
          console.warn(`Realtime channel ${entry.topic} — ${status}`);
        }
      });
  } catch (err) {
    // Only reachable if a dead channel for this topic was left behind (its
    // leave errored rather than closing). The poll still covers us.
    console.warn(`Realtime channel ${entry.topic} — could not subscribe`, err);
  }
}

function releaseChannel(sb: SupabaseClient, entry: Entry) {
  entries.delete(entry.topic);
  const channel = entry.channel;
  if (!channel) return; // never opened (was waiting on a prior removal)
  entry.channel = null;
  const done: Promise<unknown> = sb
    .removeChannel(channel)
    .catch((err) => console.warn(`Realtime channel ${entry.topic} — remove failed`, err))
    .finally(() => {
      if (removals.get(entry.topic) === done) removals.delete(entry.topic);
    });
  removals.set(entry.topic, done);
}

function addListener(sb: SupabaseClient, topic: string, listener: () => void): () => void {
  let entry = entries.get(topic);
  if (!entry) {
    entry = { topic, listeners: new Set(), channel: null, releaseTimer: null };
    entries.set(topic, entry);
    openChannel(sb, entry);
  } else if (entry.releaseTimer) {
    clearTimeout(entry.releaseTimer);
    entry.releaseTimer = null;
  }
  entry.listeners.add(listener);

  const owned = entry;
  return () => {
    owned.listeners.delete(listener);
    if (owned.listeners.size > 0 || owned.releaseTimer) return;
    owned.releaseTimer = setTimeout(() => {
      owned.releaseTimer = null;
      if (owned.listeners.size === 0 && entries.get(topic) === owned) releaseChannel(sb, owned);
    }, RELEASE_DELAY_MS);
  };
}

/** Test-only: forget every channel and the cached client. */
export function __resetRealtimeChannelsForTests() {
  for (const entry of entries.values()) if (entry.releaseTimer) clearTimeout(entry.releaseTimer);
  entries.clear();
  removals.clear();
  browserClient = null;
}

/**
 * Subscribe to "changed" broadcasts on a Supabase Realtime topic. Calls
 * `onChange` whenever the server pings it. Callers pair this with a slow poll
 * as a backstop.
 *
 * Deliberately does NOT attempt to auto-reconnect on error/timeout/close: an
 * earlier version did, and a single dropped connection could fire more than
 * one error-type status (Phoenix channels commonly emit CHANNEL_ERROR then
 * CLOSED for one failure), each independently scheduling its own retry
 * timer. Since only the most recently scheduled timer was tracked, earlier
 * ones leaked and fired anyway — and every successful reconnect calls
 * onChange, which hits the REST API. That compounded into a runaway flood of
 * requests. Simple logging + relying on the caller's poll to recover is the
 * safe, boring choice here.
 *
 * Pulled out from the queue-specific version so every topic (queue,
 * questions, …) shares this one design rather than re-deriving it — a topic
 * is just a string, and the reconnect trade-off above applies equally to all
 * of them. Channels themselves are shared per topic (see the block above).
 */
export function useRealtimeChannel(topic: string | null, onChange: () => void) {
  const cb = useRef(onChange);
  useEffect(() => {
    cb.current = onChange;
  }, [onChange]);

  useEffect(() => {
    if (!topic) return;
    const sb = getBrowserClient();
    if (!sb) return;
    return addListener(sb, topic, () => cb.current());
  }, [topic]);
}
