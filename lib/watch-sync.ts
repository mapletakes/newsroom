// Watching together: keeps one YouTube player in step with the shared state, and
// notices when the person at this computer uses it.
//
// Everyone keeps YouTube's own controls, so there is no "play" button of ours
// to hook. YouTube only reports that the player changed, not who changed it.
// The rule used here instead of guessing from events: the player is compared
// with where the shared state says it should be, and only a difference that
// can't have come from our own commands or from buffering counts as a person
// acting. A stalled video falls behind but never jumps, so a jump is a seek and
// falling behind is something to quietly correct.

import { expectedPosition, type WatchIntent, type WatchState } from './watch-shared';

/** YT.PlayerState */
export const YT_STATE = { UNSTARTED: -1, ENDED: 0, PLAYING: 1, PAUSED: 2, BUFFERING: 3, CUED: 5 } as const;

export type PlayerPort = {
  getCurrentTime(): number;
  getDuration(): number;
  getPlayerState(): number;
  getPlaybackRate(): number;
  playVideo(): void;
  pauseVideo(): void;
  seekTo(seconds: number): void;
  setPlaybackRate(rate: number): void;
  /** Load at a position without playing. */
  cueAt(seconds: number): void;
};

export const TICK_MS = 250;
/** Close enough to count as having arrived. */
const ARRIVED_S = 0.75;
/** Further apart than this while playing gets corrected. */
const DRIFT_S = 0.35;
/** A paused video moves only when someone moves it. */
const PAUSED_MOVE_S = 0.3;
const JUMP_AHEAD_S = 1.5;
const JUMP_BACK_S = 1;
/** How long our own command may take before we stop waiting for it. */
const SETTLE_MS = 4000;
/** Playing steadily this long after a command means it's been carried out, even
 *  if it landed a little off: stop waiting, and let drift correction finish. */
const STEADY_MS = 1500;
/** Dragging the progress bar pauses for a moment; that isn't a pause. */
const PAUSE_CONFIRM_MS = 300;
const COOLDOWN_MS = 2000;
const COOLDOWN_MAX_MS = 60_000;
const LEAD_MAX_S = 3;
/** After the server turns a change down, wait before offering it again. */
const HOLD_MS = 1500;

type Sample = { t: number; pos: number; st: number };

export class WatchSync {
  private shared: WatchState | null = null;
  /** `shared` holds our own change, which the server hasn't confirmed. */
  private optimistic = false;
  private active = false;
  private prev: Sample | null = null;
  private settleUntil: number | null = null;
  private pausedSince: number | null = null;
  private blocked = false;
  private holdUntil = 0;
  // Drift correction. Each seek costs some buffering, so aim ahead by what the
  // last ones cost, and correct less often if it isn't helping: a video that
  // keeps skipping is worse on stream than one that's a second behind.
  private lead = 0;
  private cooldown = COOLDOWN_MS;
  private lastCorrection = -Infinity;
  /** When to look at where our last seek landed. */
  private measureAt: number | null = null;

  constructor(
    private player: PlayerPort,
    private opts: {
      serverNow: () => number;
      /** Any steady clock, ms. */
      clock: () => number;
      onIntent: (intent: WatchIntent) => void;
      /** The browser wouldn't start the video without a click. */
      onBlocked: (blocked: boolean) => void;
    },
  ) {}

  setActive(active: boolean) {
    this.active = active;
    this.prev = null;
    this.settleUntil = null;
    this.pausedSince = null;
    if (!active) {
      this.shared = null;
      this.optimistic = false;
      this.setBlocked(false);
    }
  }

  /** The server's word on this video. Null: nobody has started it yet. */
  receive(state: WatchState | null) {
    if (!this.active) return;
    const known = this.shared;
    if (state && known && !this.optimistic && state.version === known.version) return;
    if (!state && this.optimistic) this.holdUntil = this.opts.clock() + HOLD_MS;
    this.shared = state;
    this.optimistic = false;
    this.pausedSince = null;
    if (state) this.apply();
  }

  tick() {
    const p = this.player;
    const now: Sample = { t: this.opts.clock(), pos: p.getCurrentTime() || 0, st: p.getPlayerState() };
    const prev = this.prev;
    this.prev = now;
    if (!this.active) return;

    if (this.settleUntil !== null) {
      const steady =
        now.t >= this.settleUntil - SETTLE_MS + STEADY_MS &&
        this.shared?.playing === true &&
        now.st === YT_STATE.PLAYING &&
        prev?.st === YT_STATE.PLAYING &&
        !this.jumped(prev, now);
      if (this.arrived(now) || steady) {
        this.settleUntil = null;
        this.setBlocked(false);
      } else if (now.t >= this.settleUntil) {
        this.settleUntil = null;
        const started = now.st === YT_STATE.PLAYING || now.st === YT_STATE.BUFFERING || now.st === YT_STATE.ENDED;
        if (this.shared?.playing && !started) this.setBlocked(true);
      }
      return;
    }

    const s = this.shared;
    if (!s) {
      // First to touch this video: whatever our player is doing is the start.
      if (now.t < this.holdUntil) return;
      if (now.st === YT_STATE.PLAYING) this.commit(true, now.pos);
      else if (now.st === YT_STATE.PAUSED && now.pos > 1) this.commit(false, now.pos);
      return;
    }

    if (this.blocked) {
      if (!s.playing) this.setBlocked(false);
      else if (now.st === YT_STATE.PLAYING) {
        // They clicked play to catch up. That isn't a change for anyone else.
        this.setBlocked(false);
        this.apply();
      }
      return;
    }

    const expected = this.expected(s);
    const jumped = prev !== null && this.jumped(prev, now);

    if (now.st === YT_STATE.PLAYING && !s.playing) {
      // Straight after loading, the player still reports 0 for a moment.
      const fresh = prev?.st === YT_STATE.CUED || prev?.st === YT_STATE.UNSTARTED;
      this.commit(true, fresh && now.pos < 1 ? Math.max(s.position, now.pos) : now.pos);
      return;
    }
    if (now.st === YT_STATE.PAUSED && s.playing && !this.finished(expected)) {
      this.pausedSince ??= now.t;
      if (now.t - this.pausedSince >= PAUSE_CONFIRM_MS) this.commit(false, now.pos);
      return;
    }
    this.pausedSince = null;

    if (p.getPlaybackRate() !== s.rate || jumped) {
      this.commit(now.st === YT_STATE.PAUSED || now.st === YT_STATE.CUED ? false : s.playing, now.pos);
      return;
    }
    if (now.st === YT_STATE.PAUSED && !s.playing && Math.abs(now.pos - s.position) > PAUSED_MOVE_S) {
      this.commit(false, now.pos);
      return;
    }
    if (now.st === YT_STATE.PLAYING && s.playing) this.correctDrift(now, expected);
  }

  private correctDrift(now: Sample, expected: number) {
    const behind = expected - now.pos;
    if (this.measureAt !== null) {
      if (now.t < this.measureAt) return;
      this.measureAt = null;
      // Only a seek of ours says what a seek costs; other lag would mislead.
      this.lead = Math.min(LEAD_MAX_S, Math.max(0, this.lead + behind / (this.player.getPlaybackRate() || 1)));
    }
    const since = now.t - this.lastCorrection;
    if (Math.abs(behind) <= DRIFT_S) {
      if (since > COOLDOWN_MAX_MS) this.cooldown = COOLDOWN_MS;
      return;
    }
    if (since < this.cooldown || this.finished(expected)) return;
    if (since < this.cooldown * 3) this.cooldown = Math.min(COOLDOWN_MAX_MS, this.cooldown * 2);
    this.lastCorrection = now.t;
    this.apply(true);
  }

  /** Bring the player to the shared state. Does nothing it doesn't need to:
   *  hearing our own change back from the server mustn't make the video skip. */
  private apply(correcting = false) {
    const s = this.shared;
    if (!s) return;
    const p = this.player;
    const st = p.getPlayerState();
    const pos = p.getCurrentTime() || 0;
    const expected = this.expected(s);
    if (p.getPlaybackRate() !== s.rate) p.setPlaybackRate(s.rate);

    if (s.playing) {
      if (this.finished(expected)) return;
      // A correction exists to close a small gap, so it always seeks.
      if (correcting || Math.abs(pos - expected) > ARRIVED_S) {
        p.seekTo(expected + this.lead * s.rate);
        this.measureAt = this.opts.clock() + STEADY_MS;
      }
      if (st !== YT_STATE.PLAYING) p.playVideo();
    } else if (st === YT_STATE.UNSTARTED || st === YT_STATE.CUED) {
      if (expected > ARRIVED_S) p.cueAt(expected);
    } else {
      // Seek first: from any state but paused, seeking starts playback.
      if (Math.abs(pos - expected) > PAUSED_MOVE_S) p.seekTo(expected);
      p.pauseVideo();
    }
    this.settleUntil = this.opts.clock() + SETTLE_MS;
  }

  private commit(playing: boolean, position: number) {
    const intent: WatchIntent = { playing, position: Math.max(0, position), rate: this.player.getPlaybackRate() || 1 };
    this.shared = {
      itemId: this.shared?.itemId ?? null,
      version: this.shared?.version ?? 0,
      by: null,
      at: this.opts.serverNow(),
      ...intent,
    };
    this.optimistic = true;
    this.pausedSince = null;
    this.measureAt = null;
    this.opts.onIntent(intent);
  }

  private expected(s: WatchState) {
    return expectedPosition(s, this.opts.serverNow(), this.player.getDuration() || 0);
  }

  private finished(expected: number) {
    const duration = this.player.getDuration() || 0;
    return duration > 0 && expected >= duration - 1;
  }

  private arrived(now: Sample) {
    const s = this.shared;
    if (!s) return true;
    if (this.player.getPlaybackRate() !== s.rate) return false;
    const expected = this.expected(s);
    const close = Math.abs(now.pos - expected) < ARRIVED_S;
    if (s.playing) return this.finished(expected) || (now.st === YT_STATE.PLAYING && close);
    if (now.st === YT_STATE.UNSTARTED || now.st === YT_STATE.CUED) return true;
    return (now.st === YT_STATE.PAUSED || now.st === YT_STATE.ENDED) && close;
  }

  private jumped(prev: Sample, now: Sample) {
    const played = ((now.t - prev.t) / 1000) * (this.player.getPlaybackRate() || 1);
    return now.pos - prev.pos > played + JUMP_AHEAD_S || prev.pos - now.pos > JUMP_BACK_S;
  }

  private setBlocked(blocked: boolean) {
    if (this.blocked === blocked) return;
    this.blocked = blocked;
    this.opts.onBlocked(blocked);
  }
}
