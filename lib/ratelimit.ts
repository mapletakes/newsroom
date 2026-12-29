import { Ratelimit } from '@upstash/ratelimit';
import { Redis } from '@upstash/redis';
import crypto from 'crypto';

// Protects the token-authed, externally-facing endpoints (extension,
// bookmarklet, OBS overlay) — a leaked or abused token would otherwise be
// able to drive unlimited AI/search spend, or (per a real incident) hammer
// the database if a client ever gets stuck retrying in a loop.
//
// The app must never break because of rate limiting. Without Upstash, or while
// it's refusing requests (a real incident: the monthly request allowance ran
// out and every overlay went down with it), each server instance counts for
// itself instead. That's looser, since instances don't share their counts, but
// still stops a runaway client.
let redis: Redis | null | undefined;
let warned = false;
function getRedis(): Redis | null {
  if (redis !== undefined) return redis;
  const url = process.env.UPSTASH_REDIS_REST_URL;
  const token = process.env.UPSTASH_REDIS_REST_TOKEN;
  if (!url || !token) {
    if (!warned) {
      console.warn('Rate limits are per server instance: UPSTASH_REDIS_REST_URL/UPSTASH_REDIS_REST_TOKEN not set');
      warned = true;
    }
    redis = null;
    return null;
  }
  redis = new Redis({ url, token });
  return redis;
}

// Hash tokens before using them as Redis keys — avoids storing raw secrets
// in a third-party store, even for something as low-stakes as a counter key.
export function hashKey(raw: string): string {
  return crypto.createHash('sha256').update(raw).digest('hex').slice(0, 32);
}

type Limit = {
  max: number;
  seconds: number;
  /** Counted in memory only. For requests that open pages make around the
   *  clock: checking those with Upstash uses up its monthly allowance. */
  local?: true;
};

const LIMITS = {
  // quick-add (extension + bookmarklet): each call can trigger real AI/
  // search cost. Generous enough for a legitimate burst of pasted links.
  write: { max: 20, seconds: 60 },
  // segments list: cheap DB read, used by the extension's menu.
  read: { max: 30, seconds: 60 },
  // overlay: legitimate traffic is ~1 poll/30s plus the occasional
  // realtime-triggered refresh — well under 10/10s even on a fast-paced
  // show. Sized to cut off a runaway client loop within seconds rather
  // than let it run wild (this would have capped the blast radius of the
  // realtime reconnect bug well before it became hundreds of thousands of
  // requests).
  poll: { max: 10, seconds: 10, local: true },
  // Sign-in link requests, per address: each one sends a real email, so this
  // is what stops the form being used to spam someone's inbox (and burns
  // the Supabase/Resend send quota).
  'auth-email': { max: 3, seconds: 600 },
  // Same endpoint, per client IP - catches one source cycling addresses.
  // Looser than per-email because shared networks (a school, a stream
  // house) legitimately put several people behind one IP.
  'auth-ip': { max: 15, seconds: 600 },
  // Network chatter flags, per mod: other channels review every flag, so one
  // person shouldn't be able to bury them. A bad night with a raid still
  // leaves room to flag the handful who earned it.
  flag: { max: 15, seconds: 600 },
  // Stream control, per person: each request changes what's on the
  // streamer's broadcast. A mod working a busy segment toggles a handful of
  // sources a minute; this cuts off a stuck client or someone mashing the
  // panel before the stream turns into a strobe light.
  control: { max: 20, seconds: 60 },
  // Raid directory edits (tags, notes, adding channels), per person. Tagging
  // a backlog of channels is a quick run of clicks; this only stops a stuck
  // client from hammering the database.
  raids: { max: 60, seconds: 60 },
  // Subathon overlay reads and sub reports, per overlay link. One link can be
  // open in several OBS setups at once, each refetching at most every 2s and
  // reporting at most every second while subs pour in. A refused report is
  // kept and resent, so this delays a count rather than losing it.
  subathon: { max: 400, seconds: 60, local: true },
  // Watching a shelf together, per person: a check-in every 10s per open tab,
  // plus one request for every play, pause or seek by anyone in it.
  watch: { max: 180, seconds: 60, local: true },
  // !enter: entries are already deduped by the DB's unique(raffle_id,
  // chatter_login) — a repeat !enter from the same person is a harmless
  // no-op insert, not a queue someone can flood. This is defense-in-depth
  // against a bot hammering the command anyway, keyed per-chatter same as
  // question so it can't blunt a genuine burst of DIFFERENT people
  // entering at once.
  raffle: { max: 3, seconds: 20 },
  // !question command: keyed per-asker (not per-channel, unlike video_command
  // — one person shouldn't be able to flood the mod queue during exactly the
  // moment questions matter most). One every 20s is enough for a real asker
  // rephrasing or adding a follow-up, tight enough to blunt a spam bot.
  question: { max: 1, seconds: 20 },
} satisfies Record<string, Limit>;
type Kind = keyof typeof LIMITS;

type Result = { ok: true } | { ok: false; retryAfterSeconds: number };
const result = (ok: boolean, reset: number): Result =>
  ok ? { ok } : { ok, retryAfterSeconds: Math.max(1, Math.ceil((reset - Date.now()) / 1000)) };

const limiters = new Map<Kind, Ratelimit>();
function limiterFor(kind: Kind, r: Redis): Ratelimit {
  let limiter = limiters.get(kind);
  if (!limiter) {
    const { max, seconds } = LIMITS[kind];
    limiter = new Ratelimit({ redis: r, limiter: Ratelimit.slidingWindow(max, `${seconds} s`), prefix: `rl:${kind}` });
    limiters.set(kind, limiter);
  }
  return limiter;
}

// ── Counting in memory ─────────────────────────────────────────

const windows = new Map<string, { count: number; reset: number }>();
/** Clear out finished windows once there are this many. */
const SWEEP_AT = 5000;

function checkLocally(kind: Kind, key: string): Result {
  const { max, seconds } = LIMITS[kind];
  const now = Date.now();
  if (windows.size >= SWEEP_AT) {
    for (const [k, w] of windows) if (w.reset <= now) windows.delete(k);
  }
  const id = `${kind}:${key}`;
  let w = windows.get(id);
  if (!w || w.reset <= now) {
    w = { count: 0, reset: now + seconds * 1000 };
    windows.set(id, w);
  }
  w.count++;
  return result(w.count <= max, w.reset);
}

/** After Upstash fails, leave it alone this long. */
const UPSTASH_RETRY_MS = 60_000;
let upstashDownUntil = 0;

/**
 * Check a rate limit for `key` under the named bucket. Returns `{ ok: true }`
 * when the request is allowed; returns `{ ok: false, retryAfterSeconds }` when
 * the caller should respond 429. Never throws.
 */
export async function checkRateLimit(kind: Kind, key: string): Promise<Result> {
  const limit: Limit = LIMITS[kind];
  if (limit.local || Date.now() < upstashDownUntil) return checkLocally(kind, key);
  const r = getRedis();
  if (!r) return checkLocally(kind, key);
  try {
    const { success, reset } = await limiterFor(kind, r).limit(key);
    return result(success, reset);
  } catch (err) {
    upstashDownUntil = Date.now() + UPSTASH_RETRY_MS;
    console.error('Rate limiting: Upstash failed, counting per server instance for now:', err);
    return checkLocally(kind, key);
  }
}
