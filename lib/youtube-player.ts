// Loads YouTube's IFrame Player API, the only way to read or drive an
// embedded YouTube player from the page.

export type YTPlayer = {
  getCurrentTime(): number;
  getDuration(): number;
  getPlayerState(): number;
  getPlaybackRate(): number;
  playVideo(): void;
  pauseVideo(): void;
  seekTo(seconds: number, allowSeekAhead: boolean): void;
  setPlaybackRate(rate: number): void;
  cueVideoById(videoId: string, startSeconds?: number): void;
  destroy(): void;
};

type YTApi = {
  Player: new (
    el: HTMLElement,
    opts: {
      videoId: string;
      width: string;
      height: string;
      playerVars?: Record<string, string | number>;
      events?: { onReady?: () => void; onError?: (e: { data: number }) => void };
    },
  ) => YTPlayer;
};

type YTWindow = Window & { YT?: YTApi; onYouTubeIframeAPIReady?: () => void };

let loading: Promise<YTApi> | null = null;

export function loadYouTubeApi(): Promise<YTApi> {
  const w = window as YTWindow;
  if (w.YT?.Player) return Promise.resolve(w.YT);
  loading ??= new Promise<YTApi>((resolve, reject) => {
    const previous = w.onYouTubeIframeAPIReady;
    w.onYouTubeIframeAPIReady = () => {
      previous?.();
      resolve(w.YT!);
    };
    const script = document.createElement('script');
    script.src = 'https://www.youtube.com/iframe_api';
    script.async = true;
    script.onerror = () => {
      loading = null; // let the next video try again
      script.remove();
      reject(new Error('YouTube player API failed to load'));
    };
    document.head.appendChild(script);
  });
  return loading;
}
