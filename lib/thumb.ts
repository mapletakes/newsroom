// Where the browser loads a thumbnail from.
//
// A thumbnail URL is whatever the submitted page said it was, so loading it
// directly would let anyone who can post a link in chat collect the IP address
// of every mod and streamer with the queue open. Thumbnails go through
// /api/thumb instead, which fetches them server-side. YouTube's own image hosts
// are the exception: nobody submitting a link can read their logs, and they are
// most of the traffic.
//
// Shared by client components and the route, so nothing server-only in here.

const DIRECT_HOSTS = new Set(['i.ytimg.com', 'img.youtube.com']);

/** 's' = submissions, 'l' = list_items. */
export type ThumbTable = 's' | 'l';

/** Short fingerprint of the URL, so a changed thumbnail gets a new address and
 *  the cached copy of the old one is left behind. Not a security measure. */
export function thumbVersion(url: string): string {
  let h = 0x811c9dc5;
  for (let i = 0; i < url.length; i++) h = Math.imul(h ^ url.charCodeAt(i), 0x01000193);
  return (h >>> 0).toString(16);
}

export function thumbSrc(table: ThumbTable, id: string, url: string): string {
  try {
    const u = new URL(url);
    if (u.protocol === 'https:' && DIRECT_HOSTS.has(u.hostname)) return url;
  } catch { /* the route answers 404 for anything it can't fetch */ }
  return `/api/thumb/${table}/${encodeURIComponent(id)}?v=${thumbVersion(url)}`;
}
