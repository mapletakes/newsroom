import { cookies } from 'next/headers';
import crypto from 'crypto';
import { supabaseAdmin } from './supabase';
import { sessionStillAllowed } from './session-guard';

const COOKIE = 'newsroom_session';

function getSecret(): string {
  // In prod, set TWITCH_CLIENT_SECRET (already required). We reuse it as
  // signing key for MVP; rotate by adding NEWSROOM_SESSION_SECRET if needed.
  return process.env.NEWSROOM_SESSION_SECRET || process.env.TWITCH_CLIENT_SECRET || 'dev-secret';
}

function sign(payload: string): string {
  return crypto.createHmac('sha256', getSecret()).update(payload).digest('base64url');
}

export type Session = {
  streamId: string;
  /** Stable id for the signed-in person, whatever they signed in with: the
   *  Twitch user id for Twitch accounts, the auth user id for email ones.
   *  Key per-person data (user_prefs) on this, never on twitchUserId. */
  accountId: string;
  /** Present only when the account has a linked Twitch identity. Anything that
   *  talks to Twitch (chat, EventSub, moderator lookups) must handle its
   *  absence; everything else should use accountId. */
  twitchUserId?: string;
  twitchLogin?: string;
  displayName: string;
  role: 'streamer' | 'mod';
};

/** What to record as "who did this" on rows that predate non-Twitch accounts
 *  (submitter_login, added_by, …): the Twitch login if there is one, else the
 *  display name. */
export function sessionLogin(s: Pick<Session, 'twitchLogin' | 'displayName'>): string {
  return s.twitchLogin || s.displayName;
}

export function buildSessionCookie(s: Session) {
  const payload = Buffer.from(JSON.stringify(s)).toString('base64url');
  const sig = sign(payload);
  return {
    name: COOKIE,
    value: `${payload}.${sig}`,
    options: {
      httpOnly: true,
      secure: process.env.NODE_ENV === 'production',
      sameSite: 'lax' as const,
      path: '/',
      maxAge: 60 * 60 * 24 * 30, // 30 days
    },
  };
}

/** Verify + decode a raw session cookie value. Pulled out of getSession() so the
 *  signing/tamper-detection logic is testable without a request context. */
export function parseSessionCookie(value: string | undefined): Session | null {
  if (!value) return null;
  const [payload, sig] = value.split('.');
  if (!payload || !sig) return null;
  if (sign(payload) !== sig) return null;
  try {
    const s = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8'));
    // Cookies minted before accountId existed are Twitch-only sessions, where
    // the account id IS the Twitch user id — fill it in so nobody is logged out.
    if (!s.accountId && s.twitchUserId) s.accountId = s.twitchUserId;
    if (!s.accountId) return null;
    return s;
  } catch { return null; }
}

/**
 * The signed-in person, or null. A valid signature isn't enough on its own: the
 * cookie lasts 30 days, so it is also checked against the block list, and a mod
 * session against whether they still moderate the channel (lib/session-guard).
 */
export async function getSession(): Promise<Session | null> {
  const cookieStore = await cookies();
  const session = parseSessionCookie(cookieStore.get(COOKIE)?.value);
  if (!session) return null;
  return (await sessionStillAllowed(session)) ? session : null;
}

/**
 * Like getSession(), but also checks the acted-upon stream (session.streamId)
 * hasn't been blocked/unapproved — page routes redirect to /blocked, but that
 * doesn't stop the same session's API calls, so mutating endpoints should use
 * this instead of getSession(). Deliberately not folded into getSession()
 * itself: that would add a DB round-trip to every page render and read-only
 * call in the app for a check that only matters on writes.
 */
export async function getApprovedSession(): Promise<Session | null> {
  const session = await getSession();
  if (!session) return null;
  const sb = supabaseAdmin();
  const { data } = await sb
    .from('streams')
    .select('approved')
    .eq('id', session.streamId)
    .maybeSingle();
  if (data?.approved === false) return null;
  return session;
}

/** Holds the state in the browser that started the sign-in. The callback only
 *  accepts a state that matches it: the signature alone proves we minted the
 *  state, not who for, and an attacker can always get one minted for
 *  themselves and hand the finished callback link to someone else. */
export const OAUTH_STATE_COOKIE = 'newsroom_oauth_state';

const OAUTH_STATE_TTL_MS = 1_800_000; // 30 min

export function buildOAuthStateCookie(state: string) {
  return {
    name: OAUTH_STATE_COOKIE,
    value: state,
    options: {
      httpOnly: true,
      secure: process.env.NODE_ENV === 'production',
      sameSite: 'lax' as const, // must survive the redirect back from Twitch
      path: '/api/twitch',
      maxAge: OAUTH_STATE_TTL_MS / 1000,
    },
  };
}

/** Whether the state Twitch sent back is the one this browser was given. */
export function stateMatchesCookie(state: string, cookie: string | undefined): boolean {
  if (!cookie) return false;
  const a = Buffer.from(state);
  const b = Buffer.from(cookie);
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

const accountTag = (accountId: string) =>
  crypto.createHash('sha256').update(accountId).digest('hex').slice(0, 32);

/** `linkAccountId` marks the state as "attach this Twitch account to THIS
 *  signed-in email account" rather than "sign in with Twitch". The mark rides
 *  in the nonce so the existing signature covers it (it can't be changed in
 *  transit), and the callback only honours it after verifying the state. */
export function signOAuthState(opts: { linkAccountId?: string } = {}): string {
  const ts = Date.now().toString(36);
  const nonce =
    crypto.randomBytes(16).toString('hex') + (opts.linkAccountId ? `L${accountTag(opts.linkAccountId)}` : 'N');
  const payload = `${ts}.${nonce}`;
  const sig = sign(payload);
  return `${payload}.${sig}`;
}

/** Whether a state was minted for linking. Only meaningful AFTER the state has
 *  passed verifyOAuthState — it doesn't check the signature itself. */
export function isLinkState(state: string): boolean {
  return state.split('.')[1]?.includes('L') ?? false;
}

/** Whether a link state was minted for this account. Same caveat as isLinkState. */
export function linkStateIsFor(state: string, accountId: string): boolean {
  return state.split('.')[1]?.endsWith(`L${accountTag(accountId)}`) ?? false;
}

export function verifyOAuthState(state: string): boolean {
  return verifyOAuthStateDetailed(state).valid;
}

/** Same as verifyOAuthState but returns the failure reason for diagnostics. */
export function verifyOAuthStateDetailed(state: string): {
  valid: boolean;
  reason: 'ok' | 'bad-parts' | 'bad-sig' | 'future' | 'expired';
  ageMs?: number;
} {
  const parts = state.split('.');
  if (parts.length !== 3) return { valid: false, reason: 'bad-parts' };
  const [ts, nonce, sig] = parts;
  if (sign(`${ts}.${nonce}`) !== sig) return { valid: false, reason: 'bad-sig' };
  const age = Date.now() - parseInt(ts, 36);
  // Allow small negative skew across regions; reject anything clearly from the future.
  if (age < -30_000) return { valid: false, reason: 'future', ageMs: age };
  if (age >= OAUTH_STATE_TTL_MS) return { valid: false, reason: 'expired', ageMs: age }; // 30 min
  return { valid: true, reason: 'ok', ageMs: age };
}

export async function clearSession() {
  const cookieStore = await cookies();
  cookieStore.delete(COOKIE);
}
