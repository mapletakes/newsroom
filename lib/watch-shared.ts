// Watching a shelf together: the shape of the shared playback state and the
// arithmetic on it. Used by the server and the browser, so nothing here may touch either.

import { extractYouTubeId } from './url';

export type WatchState = {
  /** The shelf item that's on. Null once it has been taken off the shelf. */
  itemId: string | null;
  playing: boolean;
  /** Seconds into the video at the moment `at`. */
  position: number;
  rate: number;
  /** Server clock, ms. */
  at: number;
  version: number;
  by: string | null;
};

/** The YouTube id of a shelf item that can be watched together, or null. Only
 *  YouTube's player can be driven from the page. */
export function watchableVideoId(item: { url: string; kind: string }): string | null {
  return item.kind === 'youtube' || item.kind === 'youtube_short' ? extractYouTubeId(item.url) : null;
}

export type WatchViewer = { clientId: string; name: string };

export type WatchSnapshot = {
  state: WatchState | null;
  viewers: WatchViewer[];
  /** Server clock when it answered, ms: how browsers learn the offset. */
  now: number;
};

/** What a person just did to their own player. */
export type WatchIntent = Pick<WatchState, 'playing' | 'position' | 'rate'>;

/** How often an open session checks in. Also the backstop for a lost ping. */
export const HEARTBEAT_MS = 10_000;
/** No check-in for this long and a viewer is treated as gone. Browsers slow
 *  timers in background tabs to one a minute, so it has to outlast that. */
export const VIEWER_STALE_S = 75;

/** Where the video should be at `serverNow`. */
export function expectedPosition(
  s: Pick<WatchState, 'playing' | 'position' | 'rate' | 'at'>,
  serverNow: number,
  duration = 0,
): number {
  const p = s.playing ? s.position + (Math.max(0, serverNow - s.at) / 1000) * s.rate : s.position;
  return duration > 0 ? Math.min(p, duration) : p;
}
