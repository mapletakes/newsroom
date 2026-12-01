// @vitest-environment node
// The takeover this guards against: someone starts linking their own Twitch
// account, stops before the callback, and gets a signed-in email user to open
// the finished callback link instead.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { NextRequest } from 'next/server';

const mocks = vi.hoisted(() => ({
  exchangeCode: vi.fn(),
  linkTwitchToStream: vi.fn(),
  getSession: vi.fn(),
}));

vi.mock('@/lib/twitch-oauth', () => ({
  exchangeCode: mocks.exchangeCode,
  fetchTwitchUser: vi.fn(async () => ({ id: '42', login: 'x', display_name: 'X' })),
}));
vi.mock('@/lib/twitch-link', () => ({ linkTwitchToStream: mocks.linkTwitchToStream, syncModeratorRows: vi.fn() }));
vi.mock('@/lib/twitch-eventsub', () => ({ createChatSubscription: vi.fn(async () => {}) }));
vi.mock('@/lib/supabase', () => ({ supabaseAdmin: () => ({}) }));
vi.mock('@/lib/blocked-users', () => ({ isBlocked: vi.fn(async () => false) }));
vi.mock('@/lib/suspicious-log', () => ({ connectSuspiciousLog: vi.fn() }));
vi.mock('@/lib/session', async (orig) => ({
  ...(await orig<typeof import('@/lib/session')>()),
  getSession: mocks.getSession,
}));

import { GET } from './route';
import { OAUTH_STATE_COOKIE, signOAuthState } from '@/lib/session';

const callback = (state: string, cookie?: string) =>
  GET(
    new NextRequest(`https://app.test/api/twitch/callback?code=c&state=${encodeURIComponent(state)}`, {
      headers: cookie ? { cookie: `${OAUTH_STATE_COOKIE}=${cookie}` } : {},
    }),
  );

beforeEach(() => {
  vi.spyOn(console, 'error').mockImplementation(() => {});
  mocks.exchangeCode.mockReset().mockResolvedValue({ access_token: 'a', refresh_token: 'r', expires_in: 1, scope: [] });
  mocks.linkTwitchToStream.mockReset().mockResolvedValue({ ok: true });
  mocks.getSession.mockReset().mockResolvedValue({
    streamId: 's1', accountId: 'victim', displayName: 'V', role: 'streamer',
  });
});
afterEach(() => vi.restoreAllMocks());

describe('GET /api/twitch/callback', () => {
  it('refuses a state this browser was never given', async () => {
    const r = await callback(signOAuthState({ linkAccountId: 'attacker' }));
    expect(r.headers.get('location')).toContain('/login?error=state');
    expect(mocks.exchangeCode).not.toHaveBeenCalled();
  });

  it('refuses a state belonging to a different sign-in', async () => {
    const r = await callback(signOAuthState(), signOAuthState());
    expect(r.headers.get('location')).toContain('/login?error=state');
    expect(mocks.exchangeCode).not.toHaveBeenCalled();
  });

  it('refuses to link onto an account other than the one that asked', async () => {
    const state = signOAuthState({ linkAccountId: 'attacker' });
    const r = await callback(state, state);
    expect(r.headers.get('location')).toContain('/login?error=state');
    expect(mocks.linkTwitchToStream).not.toHaveBeenCalled();
  });

  it('links when the same account in the same browser finishes, and uses up the state', async () => {
    const state = signOAuthState({ linkAccountId: 'victim' });
    const r = await callback(state, state);
    expect(r.headers.get('location')).toContain('/setup?twitch=linked');
    expect(mocks.linkTwitchToStream).toHaveBeenCalledOnce();
    expect(r.cookies.get(OAUTH_STATE_COOKIE)?.value).toBe('');
  });
});
