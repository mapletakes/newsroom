import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { CHECK_MS, createChatReader, createReporter } from './subathon-reader';
import type { ReportedSub } from './subathon-shared';

class FakeSocket {
  static all: FakeSocket[] = [];
  sent: string[] = [];
  closed = false;
  onopen: (() => void) | null = null;
  onmessage: ((e: { data: string }) => void) | null = null;
  onclose: (() => void) | null = null;
  onerror: (() => void) | null = null;
  constructor(public url: string) {
    FakeSocket.all.push(this);
  }
  send(s: string) {
    this.sent.push(s);
  }
  close() {
    this.closed = true;
  }
  say(...lines: string[]) {
    this.onmessage?.({ data: lines.join('\r\n') + '\r\n' });
  }
  welcome() {
    this.onopen?.();
    this.say(':tmi.twitch.tv 001 justinfan1 :Welcome');
  }
}

const sub: ReportedSub = {
  key: 'k1', channelId: '1', kind: 'sub', tier: '1000', amount: 1, giftId: null, userLogin: 'a', userName: 'A', at: 1,
};

beforeEach(() => {
  vi.useFakeTimers();
  FakeSocket.all = [];
  vi.stubGlobal('WebSocket', FakeSocket);
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe('createChatReader', () => {
  const setup = () => {
    const onSub = vi.fn();
    const onJoined = vi.fn();
    const reader = createChatReader({ channels: [{ id: '1', login: 'one' }, { id: '2', login: 'two' }], onSub, onJoined });
    reader.start();
    FakeSocket.all[0].welcome();
    return { reader, onSub, onJoined, socket: FakeSocket.all[0] };
  };
  const last = () => FakeSocket.all[FakeSocket.all.length - 1];

  it('logs in anonymously, joins, and reports only confirmed chats', () => {
    const { socket, onJoined } = setup();
    expect(socket.sent[1]).toMatch(/^NICK justinfan\d+$/);
    expect(socket.sent[2]).toBe('JOIN #one,#two');
    socket.say('@room-id=1 :tmi.twitch.tv ROOMSTATE #one');
    expect(onJoined).toHaveBeenLastCalledWith(['1']);
  });

  it('answers pings and passes on subs from followed channels only', () => {
    const { socket, onSub } = setup();
    socket.say('PING :tmi.twitch.tv', '@id=a;room-id=1;msg-id=sub :t USERNOTICE #one', '@id=b;room-id=9;msg-id=sub :t USERNOTICE #x');
    expect(socket.sent).toContain('PONG :tmi.twitch.tv');
    expect(onSub).toHaveBeenCalledTimes(1);
  });

  it('reconnects and rejoins when told to or when closed', () => {
    const { socket, onJoined } = setup();
    socket.say('@room-id=1 :t ROOMSTATE #one', ':tmi.twitch.tv RECONNECT');
    expect(onJoined).toHaveBeenLastCalledWith([]);
    vi.advanceTimersByTime(1000);
    expect(FakeSocket.all).toHaveLength(2);
    last().welcome();
    expect(last().sent).toContain('JOIN #one,#two');
    last().onclose?.();
    vi.advanceTimersByTime(1000);
    expect(FakeSocket.all).toHaveLength(3);
  });

  it('replaces a connection that has gone silent', () => {
    const { socket } = setup();
    vi.advanceTimersByTime(CHECK_MS);
    expect(socket.sent).toContain('PING :broadside');
    vi.advanceTimersByTime(CHECK_MS + 1000);
    expect(socket.closed).toBe(true);
    expect(FakeSocket.all).toHaveLength(2);
  });

  it('joins and leaves as the channel list changes, and stays stopped', () => {
    const { reader, socket } = setup();
    reader.setChannels([{ id: '2', login: 'two' }, { id: '3', login: 'three' }]);
    expect(socket.sent.slice(-2)).toEqual(['PART #one', 'JOIN #three']);
    reader.stop();
    vi.advanceTimersByTime(120_000);
    expect(FakeSocket.all).toHaveLength(1);
  });
});

describe('createReporter', () => {
  const store = new Map<string, string>();
  beforeEach(() => {
    store.clear();
    vi.stubGlobal('localStorage', {
      getItem: (k: string) => store.get(k) ?? null,
      setItem: (k: string, v: string) => store.set(k, v),
      removeItem: (k: string) => store.delete(k),
    });
  });
  const bodies = (f: ReturnType<typeof vi.fn>) => f.mock.calls.map((c) => JSON.parse(c[1].body));

  it('keeps a sub until the server has it, across a restart', async () => {
    const fetchMock = vi.fn(async () => new Response('{}', { status: 500 }));
    vi.stubGlobal('fetch', fetchMock);
    const onHealth = vi.fn();
    const first = createReporter({ token: 't', eventId: 'e', onHealth });
    first.start();
    first.add(sub);
    await vi.advanceTimersByTimeAsync(0);
    expect(onHealth).toHaveBeenLastCalledWith(false);
    first.stop();

    fetchMock.mockImplementation(async () => new Response('{}', { status: 200 }));
    const second = createReporter({ token: 't', eventId: 'e', onHealth });
    second.start();
    await vi.advanceTimersByTimeAsync(0);
    expect(bodies(fetchMock)[1].subs).toEqual([sub]);
    expect(onHealth).toHaveBeenLastCalledWith(true);
    expect(store.size).toBe(0);
    second.stop();
  });

  it('batches a burst instead of sending one request per sub', async () => {
    const fetchMock = vi.fn(async () => new Response('{}', { status: 200 }));
    vi.stubGlobal('fetch', fetchMock);
    const r = createReporter({ token: 't', eventId: 'e', onHealth: vi.fn() });
    r.start();
    for (let i = 0; i < 50; i++) r.add({ ...sub, key: `k${i}` });
    await vi.advanceTimersByTimeAsync(3000);
    expect(fetchMock.mock.calls.length).toBeLessThanOrEqual(3);
    expect(new Set(bodies(fetchMock).flatMap((b) => b.subs.map((s: ReportedSub) => s.key))).size).toBe(50);
    r.stop();
  });
});
