import { NextResponse } from 'next/server';
import { buildAuthUrl } from '@/lib/twitch-oauth';
import { NextRequest } from 'next/server';
import { buildOAuthStateCookie, getSession, signOAuthState } from '@/lib/session';

// Never cache: every request must mint a fresh, unexpired OAuth state.
// Without this the CDN caches the 302 (and the state baked into it), so
// after the state's expiry window everyone gets a stale, rejected state.
export const dynamic = 'force-dynamic';

export async function GET(req: NextRequest) {
  // Twitch always returns to NEXT_PUBLIC_APP_URL, and the state cookie set below
  // only exists on the host that set it. Someone who arrived on another of our
  // hostnames is moved over first; `h` stops that ever looping.
  const canonical = canonicalHostUrl(req);
  if (canonical) {
    return new NextResponse(null, {
      status: 302,
      headers: { Location: canonical, 'Cache-Control': 'no-store, max-age=0' },
    });
  }

  // ?link=1 only means something for a signed-in account that has no Twitch
  // identity yet (email sign-in); anyone else just gets the normal login.
  let linkAccountId: string | undefined;
  if (req.nextUrl.searchParams.get('link') === '1') {
    const session = await getSession();
    if (session && session.role === 'streamer' && !session.twitchUserId) linkAccountId = session.accountId;
  }
  const state = signOAuthState({ linkAccountId });
  const response = new NextResponse(null, {
    status: 302,
    headers: {
      Location: buildAuthUrl(state),
      'Cache-Control': 'no-store, max-age=0',
    },
  });
  const cookie = buildOAuthStateCookie(state);
  response.cookies.set(cookie.name, cookie.value, cookie.options);
  return response;
}

function canonicalHostUrl(req: NextRequest): string | null {
  if (req.nextUrl.searchParams.has('h') || !process.env.NEXT_PUBLIC_APP_URL) return null;
  try {
    const app = new URL(process.env.NEXT_PUBLIC_APP_URL);
    const host = req.headers.get('x-forwarded-host') || req.headers.get('host');
    if (!host || host === app.host) return null;
    const url = new URL('/api/twitch/oauth', app.origin);
    if (req.nextUrl.searchParams.get('link') === '1') url.searchParams.set('link', '1');
    url.searchParams.set('h', '1');
    return url.toString();
  } catch {
    return null;
  }
}
