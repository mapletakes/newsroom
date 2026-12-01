import { describe, it, expect, vi, afterEach } from 'vitest';
import {
  buildSessionCookie,
  parseSessionCookie,
  sessionLogin,
  signOAuthState,
  isLinkState,
  linkStateIsFor,
  stateMatchesCookie,
  verifyOAuthState,
  verifyOAuthStateDetailed,
  type Session,
} from './session';

const SESSION: Session = {
  streamId: 'stream-1',
  accountId: '12345',
  twitchUserId: '12345',
  twitchLogin: 'someuser',
  displayName: 'SomeUser',
  role: 'streamer',
};

describe('session identity', () => {
  const mint = (obj: object) => {
    // Sign an arbitrary payload the way buildSessionCookie does.
    const { value } = buildSessionCookie(obj as Session);
    return value;
  };

  it('upgrades a pre-accountId cookie by using the Twitch user id', () => {
    const legacy = { streamId: 's', twitchUserId: '99', twitchLogin: 'old', displayName: 'Old', role: 'streamer' };
    expect(parseSessionCookie(mint(legacy))?.accountId).toBe('99');
  });

  it('round-trips a session with no Twitch identity', () => {
    const s: Session = { streamId: 's', accountId: 'auth-1', displayName: 'Em', role: 'streamer' };
    expect(parseSessionCookie(mint(s))).toEqual(s);
  });

  it('rejects a payload with no identity at all', () => {
    expect(parseSessionCookie(mint({ streamId: 's', displayName: 'x', role: 'streamer' }))).toBeNull();
  });

  it('sessionLogin prefers the Twitch login, falls back to display name', () => {
    expect(sessionLogin({ twitchLogin: 'abc', displayName: 'Abc' })).toBe('abc');
    expect(sessionLogin({ displayName: 'Em' })).toBe('Em');
  });
});

describe('session cookie sign/verify', () => {
  it('round-trips a valid session', () => {
    const { value } = buildSessionCookie(SESSION);
    expect(parseSessionCookie(value)).toEqual(SESSION);
  });

  it('sets the expected cookie attributes', () => {
    const cookie = buildSessionCookie(SESSION);
    expect(cookie.name).toBe('newsroom_session');
    expect(cookie.options.httpOnly).toBe(true);
    expect(cookie.options.sameSite).toBe('lax');
    expect(cookie.options.path).toBe('/');
    expect(cookie.options.maxAge).toBe(60 * 60 * 24 * 30);
  });

  it('rejects a tampered payload', () => {
    const { value } = buildSessionCookie(SESSION);
    const [payload, sig] = value.split('.');
    // Flip the role to escalate privilege — must not verify.
    const tampered = Buffer.from(payload, 'base64url').toString('utf8').replace('streamer', 'mod');
    const tamperedPayload = Buffer.from(tampered).toString('base64url');
    expect(parseSessionCookie(`${tamperedPayload}.${sig}`)).toBeNull();
  });

  it('rejects a tampered signature', () => {
    const { value } = buildSessionCookie(SESSION);
    const [payload, sig] = value.split('.');
    const flipped = sig.slice(0, -1) + (sig.at(-1) === 'a' ? 'b' : 'a');
    expect(parseSessionCookie(`${payload}.${flipped}`)).toBeNull();
  });

  it('rejects malformed or missing values', () => {
    expect(parseSessionCookie(undefined)).toBeNull();
    expect(parseSessionCookie('')).toBeNull();
    expect(parseSessionCookie('no-dot-here')).toBeNull();
    expect(parseSessionCookie('payload.')).toBeNull();
    expect(parseSessionCookie('.sig')).toBeNull();
  });
});

describe('OAuth state sign/verify', () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it('accepts a freshly signed state', () => {
    const state = signOAuthState();
    expect(verifyOAuthState(state)).toBe(true);
    expect(verifyOAuthStateDetailed(state)).toMatchObject({ valid: true, reason: 'ok' });
  });

  it('rejects a state with the wrong number of parts', () => {
    expect(verifyOAuthStateDetailed('a.b')).toMatchObject({ valid: false, reason: 'bad-parts' });
    expect(verifyOAuthStateDetailed('a.b.c.d')).toMatchObject({ valid: false, reason: 'bad-parts' });
  });

  it('rejects a tampered signature', () => {
    const state = signOAuthState();
    const parts = state.split('.');
    parts[2] = parts[2].slice(0, -1) + (parts[2].at(-1) === 'a' ? 'b' : 'a');
    expect(verifyOAuthStateDetailed(parts.join('.'))).toMatchObject({
      valid: false,
      reason: 'bad-sig',
    });
  });

  it('rejects a state older than 30 minutes', () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-01-01T00:00:00Z'));
    const state = signOAuthState();

    vi.setSystemTime(new Date('2026-01-01T00:31:00Z')); // 31 min later
    expect(verifyOAuthStateDetailed(state)).toMatchObject({ valid: false, reason: 'expired' });
  });

  it('accepts a state right up to the 30 minute boundary', () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-01-01T00:00:00Z'));
    const state = signOAuthState();

    vi.setSystemTime(new Date('2026-01-01T00:29:59Z')); // just under 30 min
    expect(verifyOAuthStateDetailed(state)).toMatchObject({ valid: true, reason: 'ok' });
  });

  it('rejects a state that claims to be from more than 30s in the future', () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-01-01T00:01:00Z'));
    const state = signOAuthState();

    // Verifying "earlier" than the state's own timestamp simulates clock skew.
    vi.setSystemTime(new Date('2026-01-01T00:00:00Z'));
    expect(verifyOAuthStateDetailed(state)).toMatchObject({ valid: false, reason: 'future' });
  });

  it('tolerates small negative clock skew (under 30s)', () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-01-01T00:00:20Z'));
    const state = signOAuthState();

    vi.setSystemTime(new Date('2026-01-01T00:00:00Z')); // 20s of skew
    expect(verifyOAuthStateDetailed(state)).toMatchObject({ valid: true, reason: 'ok' });
  });
});

describe('OAuth state browser binding', () => {
  it('only accepts the state this browser was given', () => {
    const mine = signOAuthState();
    expect(stateMatchesCookie(mine, mine)).toBe(true);
    expect(stateMatchesCookie(mine, signOAuthState())).toBe(false);
    expect(stateMatchesCookie(mine, 'short')).toBe(false);
    expect(stateMatchesCookie(mine, undefined)).toBe(false);
    expect(stateMatchesCookie(mine, '')).toBe(false);
  });
});

describe('link-flavoured OAuth state', () => {
  it('belongs to the account that started the link', () => {
    const link = signOAuthState({ linkAccountId: 'acct-1' });
    expect(linkStateIsFor(link, 'acct-1')).toBe(true);
    expect(linkStateIsFor(link, 'acct-2')).toBe(false);
    expect(linkStateIsFor(signOAuthState(), 'acct-1')).toBe(false);
  });

  it('a plain state is not a link state, a link state is, and both still verify', () => {
    const plain = signOAuthState();
    const link = signOAuthState({ linkAccountId: 'acct-1' });
    expect(verifyOAuthState(plain)).toBe(true);
    expect(verifyOAuthState(link)).toBe(true);
    expect(isLinkState(plain)).toBe(false);
    expect(isLinkState(link)).toBe(true);
  });

  it('flipping a plain state into a link state invalidates the signature', () => {
    const [ts, nonce, sig] = signOAuthState().split('.');
    const forged = [ts, nonce.slice(0, -1) + 'L', sig].join('.');
    expect(isLinkState(forged)).toBe(true); // isLinkState alone doesn't check the signature...
    expect(verifyOAuthState(forged)).toBe(false); // ...which is why the callback verifies first
  });
});
