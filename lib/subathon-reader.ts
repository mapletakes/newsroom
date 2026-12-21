// Reads subs from public Twitch chat, in the browser, without signing in.
//
// This uses Twitch's anonymous read-only chat login ("justinfan"), which works
// for any channel but isn't in Twitch's docs. The documented routes
// (EventSub, or IRC with a token) need the channel's or a mod's permission,
// which is exactly what a multi-streamer counter can't assume.

import { MAX_REPORT_SUBS, READER_HEARTBEAT_MS, parseChatLine, parseSub, type ReportedSub } from './subathon-shared';

const CHAT_URL = 'wss://irc-ws.chat.twitch.tv:443';
const FIRST_RETRY_MS = 1000;
const MAX_RETRY_MS = 30_000;
/** How often to check the connection is alive and every chat is joined. */
export const CHECK_MS = 30_000;

export type ReaderChannel = { id: string; login: string };

export type ChatReader = {
  start(): void;
  stop(): void;
  setChannels(channels: ReaderChannel[]): void;
};

/**
 * One chat connection covering every channel. Reconnects by itself, with a
 * growing delay. A connection that has died without closing (sleep, wifi
 * change) is caught by pinging Twitch and expecting some traffic back.
 */
export function createChatReader(opts: {
  channels: ReaderChannel[];
  onSub: (sub: ReportedSub) => void;
  /** Channel ids whose chat Twitch has confirmed we're in. */
  onJoined: (ids: string[]) => void;
}): ChatReader {
  let channels = opts.channels;
  let ws: WebSocket | null = null;
  let running = false;
  let ready = false;
  let retryMs = FIRST_RETRY_MS;
  let retryTimer: ReturnType<typeof setTimeout> | null = null;
  let checkTimer: ReturnType<typeof setInterval> | null = null;
  let heardSinceCheck = true;
  const joined = new Set<string>();

  const report = () => opts.onJoined([...joined]);
  const join = (list: ReaderChannel[]) => {
    if (list.length > 0) ws?.send(`JOIN ${list.map((c) => `#${c.login}`).join(',')}`);
  };

  const drop = () => {
    const old = ws;
    ws = null;
    ready = false;
    if (old) {
      old.onopen = old.onmessage = old.onclose = old.onerror = null;
      old.close();
    }
    if (joined.size > 0) {
      joined.clear();
      report();
    }
  };

  const reconnect = () => {
    drop();
    if (!running || retryTimer) return;
    retryTimer = setTimeout(() => {
      retryTimer = null;
      connect();
    }, retryMs);
    retryMs = Math.min(retryMs * 2, MAX_RETRY_MS);
  };

  const handle = (raw: string) => {
    const line = parseChatLine(raw);
    if (!line) return;
    switch (line.command) {
      case 'PING':
        ws?.send(`PONG ${line.params}`);
        break;
      case '001':
        ready = true;
        retryMs = FIRST_RETRY_MS;
        join(channels);
        break;
      case 'ROOMSTATE': {
        // Sent on joining a chat, so this is the proof we're in it.
        const id = line.tags['room-id'];
        if (id && !joined.has(id) && channels.some((c) => c.id === id)) {
          joined.add(id);
          report();
        }
        break;
      }
      case 'RECONNECT':
        reconnect();
        break;
      case 'USERNOTICE': {
        const sub = parseSub(line);
        if (sub && channels.some((c) => c.id === sub.channelId)) opts.onSub(sub);
        break;
      }
    }
  };

  function connect() {
    heardSinceCheck = true;
    const socket = new WebSocket(CHAT_URL);
    ws = socket;
    socket.onopen = () => {
      socket.send('CAP REQ :twitch.tv/tags twitch.tv/commands');
      socket.send(`NICK justinfan${10_000 + Math.floor(Math.random() * 80_000)}`);
    };
    socket.onmessage = (e) => {
      heardSinceCheck = true;
      for (const raw of String(e.data).split('\r\n')) {
        if (ws !== socket) return; // a RECONNECT earlier in this batch
        if (raw) handle(raw);
      }
    };
    socket.onclose = reconnect;
    socket.onerror = reconnect;
  }

  const check = () => {
    if (!ws) return;
    if (!heardSinceCheck) {
      reconnect();
      return;
    }
    heardSinceCheck = false;
    if (!ready) return;
    ws.send('PING :broadside');
    join(channels.filter((c) => !joined.has(c.id)));
  };

  return {
    start() {
      if (running) return;
      running = true;
      connect();
      checkTimer = setInterval(check, CHECK_MS);
    },
    stop() {
      running = false;
      if (retryTimer) clearTimeout(retryTimer);
      if (checkTimer) clearInterval(checkTimer);
      retryTimer = checkTimer = null;
      drop();
    },
    setChannels(next) {
      const added = next.filter((c) => !channels.some((o) => o.id === c.id));
      const removed = channels.filter((c) => !next.some((n) => n.id === c.id));
      channels = next;
      for (const c of removed) joined.delete(c.id);
      if (removed.length > 0) report();
      if (!ready) return;
      if (removed.length > 0) ws?.send(`PART ${removed.map((c) => `#${c.login}`).join(',')}`);
      join(added);
    },
  };
}

// ── Reporting ──────────────────────────────────────────────────

const MIN_FLUSH_GAP_MS = 1000;
/** Bounds what a long outage can pile up in localStorage. */
const MAX_QUEUED = 5000;
const queueKey = (eventId: string) => `broadside:subathon:unsent:${eventId}`;

export type Reporter = {
  start(): void;
  stop(): void;
  add(sub: ReportedSub): void;
  setJoined(ids: string[]): void;
};

/**
 * Sends subs to the server, batched, keeping each until the server has it. The
 * unsent ones also sit in localStorage so refreshing the source mid-outage
 * doesn't lose them. Resending is always safe: the server keeps one per key.
 */
export function createReporter(opts: {
  token: string;
  eventId: string;
  /** Called with false when reports aren't getting through. */
  onHealth: (ok: boolean) => void;
}): Reporter {
  let queue: ReportedSub[] = [];
  let joined: string[] = [];
  let running = false;
  let sending = false;
  let lastSent = 0;
  let timer: ReturnType<typeof setTimeout> | null = null;
  let beat: ReturnType<typeof setInterval> | null = null;

  const save = () => {
    try {
      if (queue.length > 0) localStorage.setItem(queueKey(opts.eventId), JSON.stringify(queue));
      else localStorage.removeItem(queueKey(opts.eventId));
    } catch {
      // Storage off or full: the in-memory queue still works.
    }
  };

  const load = () => {
    try {
      const saved = JSON.parse(localStorage.getItem(queueKey(opts.eventId)) ?? '[]');
      if (Array.isArray(saved)) queue = [...saved, ...queue];
    } catch {
      // Unreadable: start clean.
    }
  };

  const flush = async () => {
    if (!running || sending) return;
    sending = true;
    lastSent = Date.now();
    const batch = queue.slice(0, MAX_REPORT_SUBS);
    let ok = false;
    let refused = false;
    try {
      const r = await fetch('/api/subathon/report', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ token: opts.token, subs: batch, joined }),
      });
      ok = r.ok;
      // The link was revoked or the event deleted: resending can't help.
      refused = r.status === 401;
    } catch {
      // Offline: retried on the next heartbeat or sub.
    }
    sending = false;
    if (ok || refused) {
      queue = queue.slice(batch.length);
      save();
    }
    if (!running) return;
    opts.onHealth(ok);
    if (ok && queue.length > 0) schedule();
  };

  // Straight away when possible, rather than always on a timer: a background
  // tab's timers can lag by a minute, but its incoming chat isn't delayed.
  const schedule = () => {
    if (timer || !running) return;
    const wait = lastSent + MIN_FLUSH_GAP_MS - Date.now();
    if (wait <= 0 && !sending) {
      void flush();
      return;
    }
    timer = setTimeout(() => {
      timer = null;
      void flush();
    }, Math.max(wait, 100));
  };

  return {
    start() {
      if (running) return;
      running = true;
      load();
      if (queue.length > 0) schedule();
      beat = setInterval(() => void flush(), READER_HEARTBEAT_MS);
    },
    stop() {
      running = false;
      if (timer) clearTimeout(timer);
      if (beat) clearInterval(beat);
      timer = beat = null;
    },
    add(sub) {
      queue.push(sub);
      if (queue.length > MAX_QUEUED) queue = queue.slice(-MAX_QUEUED);
      save();
      schedule();
    },
    setJoined(ids) {
      joined = ids;
      schedule();
    },
  };
}
