import { beforeEach, describe, expect, it } from 'vitest';
import { WatchSync, YT_STATE, TICK_MS, type PlayerPort } from './watch-sync';
import { expectedPosition, type WatchIntent, type WatchState } from './watch-shared';

// Two simulated YouTube players sharing one state through a simulated server
// with a delay each way. Time is a counter, so this runs instantly.

const DELAY = 200;
let now = 0;
let timers: { at: number; run: () => void }[] = [];
const later = (ms: number, run: () => void) => timers.push({ at: now + ms, run });

class FakePlayer implements PlayerPort {
  state: number = YT_STATE.UNSTARTED;
  pos = 0;
  rate = 1;
  duration = 600;
  /** What a play or seek costs in buffering, ms. */
  bufferMs = 300;
  autoplayBlocked = false;
  seeks = 0;
  private bufferUntil = 0;
  getCurrentTime = () => this.pos;
  getDuration = () => this.duration;
  getPlayerState = () => this.state;
  getPlaybackRate = () => this.rate;
  setPlaybackRate = (r: number) => { this.rate = r; };
  cueAt = (s: number) => { this.state = YT_STATE.CUED; this.pos = s; };
  playVideo = () => {
    if (this.autoplayBlocked) return;
    if (this.state !== YT_STATE.PLAYING) this.buffer();
  };
  pauseVideo = () => { this.state = YT_STATE.PAUSED; };
  seekTo = (s: number) => { this.seeks++; this.userSeek(s); };
  userSeek(s: number) {
    this.pos = s;
    if (this.state !== YT_STATE.PAUSED) this.playVideo2();
  }
  userPlay() { this.autoplayBlocked = false; this.buffer(); }
  stall(ms: number) { this.state = YT_STATE.BUFFERING; this.bufferUntil = now + ms; }
  private playVideo2() { if (!this.autoplayBlocked) this.buffer(); }
  private buffer() { this.stall(this.bufferMs); }
  advance(ms: number) {
    if (this.state === YT_STATE.BUFFERING && now >= this.bufferUntil) this.state = YT_STATE.PLAYING;
    else if (this.state === YT_STATE.PLAYING) {
      this.pos = Math.min(this.duration, this.pos + (ms / 1000) * this.rate);
      if (this.pos >= this.duration) this.state = YT_STATE.ENDED;
    }
  }
}

let server: WatchState | null;
let clients: Client[];
class Client {
  player = new FakePlayer();
  intents: WatchIntent[] = [];
  blocked = false;
  sync: WatchSync;
  constructor(readonly name: string) {
    this.sync = new WatchSync(this.player, {
      serverNow: () => now,
      clock: () => now,
      onBlocked: (b) => { this.blocked = b; },
      onIntent: (i) => {
        this.intents.push(i);
        const at = now;
        later(DELAY, () => {
          server = { itemId: 'v', ...i, at, by: name, version: (server?.version ?? 0) + 1 };
          const sent = server;
          for (const c of clients) later(DELAY, () => c.sync.receive(sent));
        });
      },
    });
  }
  join() { this.sync.setActive(true); this.sync.receive(server); }
}

function run(ms: number) {
  for (let t = 0; t < ms; t += 50) {
    now += 50;
    const due = timers.filter((x) => x.at <= now);
    timers = timers.filter((x) => x.at > now);
    due.forEach((x) => x.run());
    for (const c of clients) c.player.advance(50);
    if (now % TICK_MS === 0) for (const c of clients) c.sync.tick();
  }
}

let a: Client;
let b: Client;
const gap = () => Math.abs(a.player.pos - b.player.pos);
const intents = () => a.intents.length + b.intents.length;

beforeEach(() => {
  now = 0;
  timers = [];
  server = null;
  a = new Client('A');
  b = new Client('B');
  clients = [a, b];
  a.join();
  b.join();
});

function playing() {
  a.player.userPlay();
  run(5000);
  expect(b.player.state).toBe(YT_STATE.PLAYING);
}

describe('two players sharing one video', () => {
  it('starts both when either presses play, and nobody echoes it back', () => {
    playing();
    expect(gap()).toBeLessThan(1);
    expect(a.intents).toHaveLength(1);
    expect(b.intents).toHaveLength(0);
  });

  it('lets the other person pause, landing both on the same spot', () => {
    playing();
    b.player.pauseVideo();
    run(3000);
    expect(a.player.state).toBe(YT_STATE.PAUSED);
    expect(gap()).toBeLessThan(0.3);
    expect(intents()).toBe(2);
    a.player.userPlay();
    run(12_000);
    expect(b.player.state).toBe(YT_STATE.PLAYING);
    expect(gap()).toBeLessThan(0.5);
    expect(intents()).toBe(3);
  });

  it('shares a seek forwards and back while playing', () => {
    playing();
    a.player.userSeek(200);
    run(5000);
    expect(b.player.pos).toBeGreaterThan(200);
    expect(gap()).toBeLessThan(1);
    b.player.userSeek(30);
    run(5000);
    expect(a.player.pos).toBeLessThan(40);
    expect(gap()).toBeLessThan(1);
    expect(intents()).toBe(3);
  });

  it('shares a seek while paused without starting playback', () => {
    playing();
    a.player.pauseVideo();
    run(2000);
    b.player.pos = 100;
    run(2000);
    expect(a.player.pos).toBeCloseTo(100, 0);
    expect(a.player.state).toBe(YT_STATE.PAUSED);
  });

  it('shares the speed', () => {
    playing();
    a.player.rate = 1.5;
    run(5000);
    expect(b.player.rate).toBe(1.5);
    expect(gap()).toBeLessThan(1);
    expect(intents()).toBe(2);
  });

  it('does not take dragging the progress bar for a pause', () => {
    playing();
    a.player.state = YT_STATE.PAUSED;
    run(200);
    a.player.stall(200);
    a.player.pos = 90;
    run(3000);
    expect(a.intents.every((i) => i.playing)).toBe(true);
    expect(b.player.pos).toBeGreaterThan(89);
  });

  it('listens again soon after a change that landed a little off', () => {
    playing();
    b.player.bufferMs = 1000;
    a.player.userSeek(200);
    run(4000);
    b.player.pauseVideo();
    run(2000);
    expect(a.player.state).toBe(YT_STATE.PAUSED);
    expect(b.intents).toHaveLength(1);
  });

  it('settles on one state when both act at once', () => {
    playing();
    a.player.userSeek(300);
    b.player.pauseVideo();
    run(6000);
    expect(a.player.state).toBe(b.player.state);
    expect(gap()).toBeLessThan(1);
    const settled = intents();
    run(20000);
    expect(intents()).toBe(settled);
  });
});

describe('a slow connection', () => {
  it('catches the stalled player up without disturbing the other', () => {
    playing();
    b.player.stall(5000);
    run(15000);
    expect(gap()).toBeLessThan(1);
    expect(a.player.seeks).toBe(0);
    expect(intents()).toBe(1);
  });

  it('does not keep skipping when every seek is slow', () => {
    playing();
    b.player.bufferMs = 2500;
    b.player.stall(4000);
    b.player.seeks = 0;
    run(120_000);
    expect(b.player.seeks).toBeLessThanOrEqual(4);
    expect(gap()).toBeLessThan(0.5);
    expect(intents()).toBe(1);
  });
});

describe('joining', () => {
  it('drops a latecomer in at the current moment', () => {
    b.sync.setActive(false);
    a.player.userPlay();
    run(60_000);
    b.join();
    run(3000);
    expect(b.player.state).toBe(YT_STATE.PLAYING);
    expect(gap()).toBeLessThan(1);
    expect(b.intents).toHaveLength(0);
  });

  it('shares a video that was already going before anyone joined', () => {
    a.sync.setActive(false);
    b.sync.setActive(false);
    a.player.userPlay();
    run(20_000);
    a.join();
    run(1000);
    b.join();
    run(3000);
    expect(b.player.pos).toBeGreaterThan(19);
    expect(gap()).toBeLessThan(1);
  });

  it('says so when the browser blocks playback, then catches up on a click without rewinding the other', () => {
    b.player.autoplayBlocked = true;
    a.player.userPlay();
    run(8000);
    expect(b.blocked).toBe(true);
    b.player.userPlay();
    run(4000);
    expect(b.blocked).toBe(false);
    expect(gap()).toBeLessThan(1);
    expect(b.intents).toHaveLength(0);
    expect(a.player.pos).toBeGreaterThan(10);
  });

  it('stays quiet once the video has finished', () => {
    a.player.duration = b.player.duration = 20;
    playing();
    run(40_000);
    expect(a.player.state).toBe(YT_STATE.ENDED);
    expect(b.player.state).toBe(YT_STATE.ENDED);
    expect(intents()).toBe(1);
  });
});

it('works out the position from the server clock', () => {
  const s = { playing: true, position: 10, rate: 2, at: 1000 };
  expect(expectedPosition(s, 4000)).toBe(16);
  expect(expectedPosition({ ...s, playing: false }, 4000)).toBe(10);
  expect(expectedPosition(s, 500)).toBe(10);
  expect(expectedPosition(s, 100_000, 60)).toBe(60);
});
