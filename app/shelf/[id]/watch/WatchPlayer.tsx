'use client';

// The shared YouTube player. YouTube's own controls, but it can also be read
// and driven, so play, pause, seek and speed are the same for everyone.

import { useEffect, useRef, useState } from 'react';
import { loadYouTubeApi, type YTPlayer } from '@/lib/youtube-player';
import { TICK_MS, WatchSync, YT_STATE } from '@/lib/watch-sync';
import type { ShelfWatch } from '@/lib/use-shelf-watch';

/** Counts as watched from here. Few people sit through the end cards. */
const WATCHED_AT = 0.9;

/** Mount with a key per item: one player, one video, for its whole life. */
export function WatchPlayer({
  videoId,
  itemId,
  watch,
  onBlocked,
  onWatched,
}: {
  videoId: string;
  itemId: string;
  watch: ShelfWatch;
  /** The browser wouldn't start the video without a click. */
  onBlocked: (blocked: boolean) => void;
  /** Called once, near the end. */
  onWatched: () => void;
}) {
  const host = useRef<HTMLDivElement>(null);
  const [player, setPlayer] = useState<YTPlayer | null>(null);
  const [problem, setProblem] = useState<string | null>(null);

  useEffect(() => {
    let gone = false;
    let created: YTPlayer | null = null;
    // YouTube replaces the element it's given, so give it one React doesn't own.
    const mount = document.createElement('div');
    const el = host.current;
    el?.appendChild(mount);
    loadYouTubeApi().then(
      (YT) => {
        if (gone) return;
        const p = new YT.Player(mount, {
          videoId,
          width: '100%',
          height: '100%',
          playerVars: { origin: window.location.origin, rel: 0 },
          events: {
            onReady: () => !gone && setPlayer(p),
            onError: ({ data }) => {
              if (gone) return;
              setProblem(
                data === 101 || data === 150
                  ? 'Its owner only allows this video on YouTube itself, so it can’t be shared here.'
                  : 'YouTube can’t play this video. It may be private or deleted.',
              );
            },
          },
        });
        created = p;
      },
      () => !gone && setProblem('YouTube’s player didn’t load. Check your connection or ad blocker, then reload.'),
    );
    return () => {
      gone = true;
      setPlayer(null);
      created?.destroy();
      el?.replaceChildren();
    };
  }, [videoId]);

  const watchedRef = useRef(onWatched);
  useEffect(() => {
    watchedRef.current = onWatched;
  }, [onWatched]);

  const { send, subscribe, serverNow } = watch;
  useEffect(() => {
    if (!player) return;
    const sync = new WatchSync(
      {
        getCurrentTime: () => player.getCurrentTime(),
        getDuration: () => player.getDuration(),
        getPlayerState: () => player.getPlayerState(),
        getPlaybackRate: () => player.getPlaybackRate(),
        playVideo: () => player.playVideo(),
        pauseVideo: () => player.pauseVideo(),
        seekTo: (s) => player.seekTo(s, true),
        setPlaybackRate: (r) => player.setPlaybackRate(r),
        cueAt: (s) => player.cueVideoById(videoId, s),
      },
      {
        serverNow,
        clock: () => performance.now(),
        onIntent: (intent) => send(itemId, intent),
        onBlocked,
      },
    );
    sync.setActive(true);
    const unsubscribe = subscribe((state) => {
      // Another video: this player is about to be replaced.
      if (state?.itemId === itemId) sync.receive(state);
    });
    let reported = false;
    const timer = setInterval(() => {
      sync.tick();
      const duration = player.getDuration();
      if (
        !reported &&
        duration > 0 &&
        player.getPlayerState() === YT_STATE.PLAYING &&
        player.getCurrentTime() >= duration * WATCHED_AT
      ) {
        reported = true;
        watchedRef.current();
      }
    }, TICK_MS);
    return () => {
      clearInterval(timer);
      unsubscribe();
      sync.setActive(false);
    };
  }, [player, videoId, itemId, send, subscribe, serverNow, onBlocked]);

  return (
    <div className="relative w-full h-full">
      <div ref={host} className="w-full h-full" />
      {problem && (
        <div role="alert" className="absolute inset-0 bg-black text-white flex items-center justify-center p-8 text-center">
          <p>
            {problem}{' '}
            <a href={`https://www.youtube.com/watch?v=${videoId}`} target="_blank" rel="noreferrer" className="underline">
              Open on YouTube ↗
            </a>
          </p>
        </div>
      )}
    </div>
  );
}
