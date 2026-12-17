import { withSentryConfig } from '@sentry/nextjs';
import { READER_SCRIPT_HASH } from './lib/archive-reader.mjs';

// Surgical security headers. Deliberately NOT a full Content-Security-Policy:
// only `frame-ancestors` (anti-clickjacking) and `img-src` are set, so we don't
// break YouTube embeds, the Supabase realtime socket, or the inline theme
// script. `img-src` is the backstop for lib/thumb.ts: an image from a host a
// chatter chose would hand that host the IP address of whoever is looking.
// Twitch's own image host is allowed for raid partners' profile pictures
// (lib/raids.ts only ever stores URLs on it). Permissions-Policy only locks
// down clearly-unused features so the YouTube embed's autoplay/picture-in-picture
// still work.
const securityHeaders = [
  {
    key: 'Strict-Transport-Security',
    value: 'max-age=63072000; includeSubDomains; preload',
  },
  { key: 'X-Frame-Options', value: 'DENY' },
  { key: 'Content-Security-Policy', value: "frame-ancestors 'none'; img-src 'self' data: blob: https://i.ytimg.com https://img.youtube.com https://static-cdn.jtvnw.net" },
  { key: 'X-Content-Type-Options', value: 'nosniff' },
  { key: 'Referrer-Policy', value: 'strict-origin-when-cross-origin' },
  { key: 'Permissions-Policy', value: 'camera=(), microphone=(), geolocation=()' },
];

// Archived snapshots (/a/<id>, app/a/[id]/route.ts) are someone else's HTML
// served from our domain, so they get a far stricter policy that makes them
// inert even if lib/archive-freeze.ts missed something:
//  - `sandbox` without allow-same-origin: the document gets an opaque origin,
//    so nothing in it can read our cookies, storage or API as the viewer;
//  - scripts run only if they hash to our reading tools (lib/archive-reader.mjs,
//    injected by the route): no 'unsafe-inline', so the page's own scripts,
//    inline handlers and javascript: links stay dead;
//  - `default-src 'none'` with data: only for images, fonts and media: the
//    page can't load anything from the network (no tracking pixels, nothing
//    that leaks the viewer's IP to the original site). Images may also come
//    from 'self': the snapshot's own pictures, stored beside it and served
//    from /a/<id>/i/<n>;
//  - popups may escape the sandbox so target=_blank links still open.
// This has to live here rather than in the route: config headers override a
// route handler's own headers of the same name.
// 'self' in a sandboxed (opaque-origin) document means the URL's origin in
// current browsers; the app's own address is listed too for any that don't.
const appOrigin = (() => {
  try {
    return new URL(process.env.NEXT_PUBLIC_APP_URL || '').origin;
  } catch {
    return '';
  }
})();

const snapshotHeaders = [
  {
    key: 'Content-Security-Policy',
    value: [
      'sandbox allow-scripts allow-popups allow-popups-to-escape-sandbox allow-top-navigation-by-user-activation',
      "default-src 'none'",
      `script-src ${READER_SCRIPT_HASH}`,
      `img-src data: 'self'${appOrigin ? ' ' + appOrigin : ''}`,
      'font-src data:',
      'media-src data:',
      "style-src 'unsafe-inline'",
      "form-action 'none'",
      "base-uri 'none'",
      "frame-ancestors 'none'",
    ].join('; '),
  },
  { key: 'Referrer-Policy', value: 'no-referrer' },
  { key: 'X-Robots-Tag', value: 'noindex, nofollow' },
];

// Pictures stored beside a snapshot (/a/<id>/i/<n>). Only raster images are
// stored, but if one were ever opened as a document it gets the same
// lockdown, with nothing allowed to run or load.
const snapshotAssetHeaders = [
  { key: 'Content-Security-Policy', value: "sandbox; default-src 'none'; img-src 'self' data:; style-src 'unsafe-inline'; frame-ancestors 'none'" },
  { key: 'Referrer-Policy', value: 'no-referrer' },
  { key: 'X-Robots-Tag', value: 'noindex, nofollow' },
];

// Shared suspicious-log pages (/sl/<token>) are reachable by anyone holding the
// link, so the link must go no further than that: no referrer to anything the
// page links to, no search indexing, and no cached copy that could outlive a
// revoked or expired link.
const sharedLogHeaders = [
  { key: 'Referrer-Policy', value: 'no-referrer' },
  { key: 'X-Robots-Tag', value: 'noindex, nofollow' },
  { key: 'Cache-Control', value: 'no-store' },
];

/** @type {import('next').NextConfig} */
const nextConfig = {
  // No remotePatterns: thumbnails come from arbitrary submitted/publisher
  // URLs (OG-scraped), served by /api/thumb to plain <img>s, never through
  // next/image's <Image> component — so there's no legitimate use of the
  // /_next/image optimizer route here, and leaving remotePatterns empty
  // keeps that route from being usable as an open image-fetch proxy.
  async headers() {
    // Order matters: for the same header key, the later matching entry wins.
    return [
      { source: '/:path*', headers: securityHeaders },
      { source: '/a/:id', headers: snapshotHeaders },
      { source: '/a/:id/i/:file', headers: snapshotAssetHeaders },
      { source: '/sl/:token', headers: sharedLogHeaders },
    ];
  },
};

export default withSentryConfig(nextConfig, {
  // Silences the "no auth token, skipping source map upload" notice when
  // SENTRY_AUTH_TOKEN isn't set — errors still report fine without it, you
  // just get minified stack traces instead of the original source.
  silent: true,
  org: process.env.SENTRY_ORG,
  project: process.env.SENTRY_PROJECT,
  authToken: process.env.SENTRY_AUTH_TOKEN,
  disableLogger: true,
  telemetry: false,
});
