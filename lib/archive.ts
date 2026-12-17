// Page archiving. Snapshots are made in-house (createArchive below, using
// lib/archive-freeze.ts) and served publicly from /a/<id>. archive.today is
// kept only as the fallback when our own capture fails — a bot-blocked site,
// a timeout, a non-HTML link.
//
// archive.today caveat: it is behind Cloudflare and often blocks datacenter IPs
// (e.g. Vercel), so a server-side capture isn't guaranteed. We therefore store
// the deterministic "newest" link — https://archive.today/newest/<url> — which
// redirects to the latest snapshot, or offers to create one when first opened
// in a real browser. We also attempt a best-effort capture so a snapshot often
// exists already by the time anyone clicks.

import crypto from 'crypto';
import type { SupabaseClient } from '@supabase/supabase-js';
import { ASSET_SRC_RE, freezePage, isEmptyCapture, SiteRefusedError, type FreezeResult } from './archive-freeze';

const BASE = 'https://archive.today';
const UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/125.0.0.0 Safari/537.36';

const SNAPSHOT_RE = /archive\.(?:today|ph|is|li|md|fo|vn)\/[A-Za-z0-9]+/;

// A link that always resolves: to the latest snapshot if one exists, otherwise
// to archive.today's save prompt for this URL.
export function newestLink(url: string): string {
  return `${BASE}/newest/${url}`;
}

export async function requestArchive(url: string): Promise<string | null> {
  // Best-effort server-side capture (may be Cloudflare-blocked).
  try {
    const res = await fetch(`${BASE}/submit/`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/x-www-form-urlencoded',
        'User-Agent': UA,
      },
      body: new URLSearchParams({ url, anyway: '1' }).toString(),
      redirect: 'manual',
      signal: AbortSignal.timeout(12000),
    });

    // A fresh/existing snapshot comes back via the Refresh or Location header.
    const refresh = res.headers.get('refresh');
    const fromRefresh = refresh && /url=(\S+)/i.exec(refresh)?.[1];
    const candidate = fromRefresh || res.headers.get('location') || '';
    if (SNAPSHOT_RE.test(candidate)) {
      return candidate.replace(/^http:/, 'https:');
    }
  } catch {
    /* Cloudflare / timeout — fall back to the deterministic link */
  }

  return newestLink(url);
}

// --- In-house snapshots -----------------------------------------------------

export const ARCHIVE_BUCKET = 'archives';

const SLUG_ALPHABET = 'abcdefghijkmnpqrstuvwxyzABCDEFGHJKLMNPQRSTUVWXYZ23456789';

// Short, unguessable-enough public id. Not a secret — snapshots are public —
// just short enough to paste into chat, and random so ids can't be walked.
export function archiveSlug(length = 10): string {
  const bytes = crypto.randomBytes(length);
  return Array.from(bytes, (b) => SLUG_ALPHABET[b % SLUG_ALPHABET.length]).join('');
}

export const ARCHIVE_SLUG_RE = /^[A-Za-z0-9]{6,20}$/;

// A snapshot's pictures that don't fit inside its page are stored under
// <id>/i/<n>.<ext> and served by app/a/[id]/i/[file]/route.ts.
export const ARCHIVE_ASSET_RE = /^\d{1,4}\.(jpg|png|gif|webp|avif)$/;
const assetPath = (id: string, file: string) => `${id}/i/${file}`;

/** Every Storage object belonging to a snapshot: its page and its stored
 *  pictures. */
export async function snapshotPaths(sb: SupabaseClient, row: { id: string; storage_path: string }): Promise<string[]> {
  const { data } = await sb.storage.from(ARCHIVE_BUCKET).list(`${row.id}/i`, { limit: 1000 });
  return [row.storage_path, ...(data ?? []).map((f) => assetPath(row.id, f.name))];
}

/** Stores a frozen page, and the pictures kept outside it, and returns its
 *  public /a/<id> link. Throws if storage fails, leaving nothing
 *  half-written behind. */
export async function storeSnapshot(
  sb: SupabaseClient,
  frozen: FreezeResult,
  input: { url: string; submissionId: string | null; streamId: string | null; appUrl: string; method: 'server' | 'extension' },
): Promise<string> {
  const id = archiveSlug();
  const path = `${id}.html`;
  const bucket = sb.storage.from(ARCHIVE_BUCKET);
  const assets = frozen.assets ?? [];
  const files = assets.map((a, i) => `${i}.${a.ext}`);
  const uploaded: string[] = [];
  const undo = () => (uploaded.length ? bucket.remove(uploaded) : Promise.resolve());

  // Pictures first, a few at a time, so the page never points at one that
  // isn't there.
  let next = 0;
  let failure: string | null = null;
  const worker = async () => {
    while (next < assets.length && !failure) {
      const i = next++;
      const p = assetPath(id, files[i]);
      const { error } = await bucket.upload(p, assets[i].bytes, {
        contentType: assets[i].mime,
        cacheControl: '31536000',
        upsert: false,
      });
      if (error) failure = error.message;
      else uploaded.push(p);
    }
  };
  await Promise.all(Array.from({ length: Math.min(6, assets.length) }, worker));
  if (failure) {
    await undo();
    throw new Error(`storage upload failed: ${failure}`);
  }

  const html = frozen.html.replace(ASSET_SRC_RE, (whole, n: string) =>
    files[Number(n)] ? `src="/a/${id}/i/${files[Number(n)]}"` : 'src=""',
  );
  const { error: upErr } = await bucket.upload(path, Buffer.from(html, 'utf8'), {
    contentType: 'text/html; charset=utf-8',
    upsert: false,
  });
  if (upErr) {
    await undo();
    throw new Error(`storage upload failed: ${upErr.message}`);
  }
  uploaded.push(path);
  const { error: rowErr } = await sb.from('archives').insert({
    id,
    submission_id: input.submissionId,
    stream_id: input.streamId,
    url: input.url,
    final_url: frozen.finalUrl,
    title: frozen.title,
    method: input.method,
    storage_path: path,
    bytes: Buffer.byteLength(html, 'utf8') + (frozen.assetBytes ?? 0),
  });
  if (rowErr) {
    await undo();
    throw new Error(`archives insert failed: ${rowErr.message}`);
  }
  return `${input.appUrl.replace(/\/+$/, '')}/a/${id}`;
}

/** Asks the Wayback Machine to capture `url` (its public Save Page Now), so
 *  a free article a site refuses to serve us has a copy to fall back on next
 *  time. Takes up to a minute, so callers run it in the background.
 *
 *  Off unless ARCHIVE_WAYBACK_SAVE=1: it publishes the URL to a public
 *  archive on the channel's behalf, which is the operator's call to make. */
export const waybackSaveEnabled = () => process.env.ARCHIVE_WAYBACK_SAVE === '1';

export async function requestWaybackSave(url: string): Promise<void> {
  try {
    await fetch(`https://web.archive.org/save/${url}`, {
      headers: { 'User-Agent': 'BroadsideArchiver/1.0 (+https://thebroadside.net)' },
      signal: AbortSignal.timeout(55000),
    });
  } catch {
    /* best effort */
  }
}

export type ArchiveOutcome = {
  url: string | null;
  // The site refuses server requests; only a capture from the reader's own
  // browser (the extension) will get it.
  refused: boolean;
  // A Wayback Machine save was requested, so a re-capture shortly may work.
  waybackRequested: boolean;
};

/** Freezes `url`, stores it, and returns the public /a/<id> link — or, if
 *  our own capture fails, the archive.today link as before. Never throws.
 *  `background` runs work that may outlive the response (Vercel's
 *  waitUntil). */
export async function createArchive(input: {
  sb: SupabaseClient;
  url: string;
  submissionId: string | null;
  streamId: string | null;
  appUrl: string;
  background?: (p: Promise<unknown>) => void;
}): Promise<ArchiveOutcome> {
  const { sb, url } = input;
  try {
    const frozen = await freezePage(url);
    // A page that only draws itself with scripts freezes to an empty shell;
    // archive.today runs scripts, so it gets the fallback instead of us
    // publishing a blank snapshot.
    if (isEmptyCapture(frozen)) throw new Error(`nothing readable in the page (${frozen.textChars} characters, no images)`);
    return { url: await storeSnapshot(sb, frozen, { ...input, method: 'server' }), refused: false, waybackRequested: false };
  } catch (err) {
    const refused = err instanceof SiteRefusedError;
    const waybackRequested =
      refused && (err as SiteRefusedError).freeCopyPossible && !!input.background && waybackSaveEnabled();
    if (waybackRequested) input.background!(requestWaybackSave(url));
    console.warn(`createArchive: in-house capture of ${url} failed, falling back to archive.today:`, (err as Error).message);
    return { url: await requestArchive(url), refused, waybackRequested };
  }
}

/** The snapshot slug in one of our own /a/<id> links, or null for anything
 *  else (an archive.today link, say). Ignores the origin, so links minted
 *  under an old domain or a preview deploy still resolve. */
export function archiveSlugFromUrl(link: string): string | null {
  try {
    const m = /^\/a\/([^/]+)\/?$/.exec(new URL(link).pathname);
    return m && ARCHIVE_SLUG_RE.test(m[1]) ? m[1] : null;
  } catch {
    return null;
  }
}

/** Deletes one of our snapshots — Storage object first, then its row — if
 *  `link` is ours and belongs to `streamId`. archive.today links have nothing
 *  of ours to delete, so they're a no-op. */
export async function deleteArchive(sb: SupabaseClient, link: string, streamId: string): Promise<void> {
  const slug = archiveSlugFromUrl(link);
  if (!slug) return;
  const { data: row } = await sb
    .from('archives')
    .select('id, storage_path')
    .eq('id', slug)
    .eq('stream_id', streamId)
    .maybeSingle();
  if (!row) return;
  const { error: rmErr } = await sb.storage.from(ARCHIVE_BUCKET).remove(await snapshotPaths(sb, row));
  if (rmErr) throw new Error(`storage remove failed: ${rmErr.message}`);
  const { error: delErr } = await sb.from('archives').delete().eq('id', row.id);
  if (delErr) throw new Error(`archives delete failed: ${delErr.message}`);
}
