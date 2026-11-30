// Reddit metadata extraction. Reddit answers a logged-out server with an
// empty script shell (no OG tags) or an outright block, so the generic
// article extractor got nothing and every post landed on the deck titled with
// its bare URL.
//
// Two endpoints Reddit publishes for embedding still answer, and no API key is
// involved in either:
//   - www.reddit.com/oembed      title and author, as JSON
//   - embed.reddit.com/<post>    the embed card itself: title, author, post
//                                text, preview image, date, NSFW flag
// The card wins where both have a value, with oEmbed covering for it if its
// markup changes. If both fail (deleted post,
// rate limit, blocked server) the title falls back to the words in the
// permalink, so a card still reads as something.
import * as cheerio from 'cheerio';
import { stripHtml } from './extract-twitter';
import { safeFetchText } from './safe-fetch';

export type RedditMeta = {
  title: string | null;
  description: string | null;
  thumbnail: string | null;
  publisher: string;
  author: string | null;
  publishedAt: string | null;
};

export type RedditRef = {
  subreddit: string | null; // "canada"; "u_name" for a post on a profile
  postId: string;
  slug: string | null;
  commentId: string | null;
};

const HEADERS = {
  'User-Agent': 'Mozilla/5.0 (compatible; NewsroomLinkPreview/1.0)',
  'Accept-Language': 'en-US,en;q=0.9',
};

const MAX_DESCRIPTION = 5000;

export function parseRedditUrl(url: string): RedditRef | null {
  let u: URL;
  try { u = new URL(url); } catch { return null; }
  const host = u.hostname.toLowerCase().replace(/^www\./, '');
  const none = { subreddit: null, slug: null, commentId: null };

  if (host === 'redd.it') {
    const id = u.pathname.match(/^\/([a-z0-9]+)\/?$/i);
    return id ? { ...none, postId: id[1] } : null;
  }
  if (host !== 'reddit.com' && !host.endsWith('.reddit.com')) return null;

  const gallery = u.pathname.match(/^\/gallery\/([a-z0-9]+)/i);
  if (gallery) return { ...none, postId: gallery[1] };

  // /r/<sub>/comments/<id>/<slug>/<comment>, also under /user/<name> or bare.
  // A shared comment reads /comments/<id>/comment/<comment> instead, with no
  // slug.
  const m = u.pathname.match(
    /^(?:\/r\/(\w+)|\/(?:u|user)\/([\w-]+))?\/comments\/([a-z0-9]+)(?:\/([^/]*))?(?:\/([a-z0-9]+))?\/?$/i,
  );
  if (!m) return null;
  const isCommentLink = m[4] === 'comment' && !!m[5];
  return {
    subreddit: m[1] ?? (m[2] ? `u_${m[2]}` : null),
    postId: m[3],
    slug: isCommentLink ? null : m[4] || null,
    commentId: m[5] ?? null,
  };
}

/** "the_mayors_plan" → "The mayors plan". Reddit lowercases, strips
 *  punctuation from and truncates slugs, so this is only a last resort. */
export function slugTitle(slug: string | null): string | null {
  if (!slug) return null;
  let words = slug;
  try { words = decodeURIComponent(slug); } catch { /* keep it raw */ }
  words = words.replace(/_+/g, ' ').trim();
  return words ? words[0].toUpperCase() + words.slice(1) : null;
}

function communityName(subreddit: string): string {
  return subreddit.startsWith('u_') ? `u/${subreddit.slice(2)}` : `r/${subreddit}`;
}

/** Post text with paragraphs and list items kept on their own lines. */
function bodyText(html: string): string | null {
  const text = stripHtml(
    html
      .replace(/\s+/g, ' ')
      .replace(/<li\b[^>]*>/gi, '- ')
      .replace(/<\/(?:p|li|ul|ol|pre|blockquote|h[1-6]|tr)>/gi, '<br><br>'),
  )
    .replace(/[^\S\n]+/g, ' ')
    .replace(/ ?\n ?/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
  if (!text) return null;
  return text.length > MAX_DESCRIPTION ? `${text.slice(0, MAX_DESCRIPTION).trimEnd()}…` : text;
}

export type RedditCard = {
  title: string | null;
  body: string | null;
  thumbnail: string | null;
  author: string | null;
  subreddit: string | null;
  publishedAt: string | null;
  nsfw: boolean;
  linkUrl: string | null; // where a link post points, off Reddit
};

/** Pure parsing of an embed.reddit.com card, for a post or a comment. */
export function parseRedditEmbed(html: string): RedditCard {
  const $ = cheerio.load(html);

  type Screenview = {
    post?: { url?: string; nsfw?: boolean; created_timestamp?: number; type?: string };
    comment?: { created_timestamp?: number };
    subreddit?: { name?: string };
  };
  let data: Screenview = {};
  try {
    data = JSON.parse($('shreddit-screenview-data').attr('data') ?? '{}') ?? {};
  } catch { /* the visible card below still parses */ }

  const created = data.comment?.created_timestamp ?? data.post?.created_timestamp;
  const authorHref = $('a[data-testid="user-name"], [data-testid="embed-header"] a[href*="/user/"]')
    .first()
    .attr('href');

  // Reddit's own preview of the post, not the subreddit icon (redditmedia.com)
  // or the tracking pixel that share the page.
  const thumbnail =
    $('img[src], faceplate-img[src], [poster]')
      .map((_, el) => $(el).attr('poster') ?? $(el).attr('src') ?? '')
      .get()
      .find((src) => /^https:\/\/(?:(?:external-)?preview|i)\.redd\.it\//.test(src)) ??
    // The card sometimes renders without its image; the post data still names it.
    (data.post?.type === 'image' && data.post.url?.startsWith('https://i.redd.it/') ? data.post.url : null);

  let linkUrl: string | null = null;
  if (data.post?.type === 'link' && data.post.url) {
    try {
      const u = new URL(data.post.url);
      const onReddit = /(^|\.)(reddit\.com|redd\.it)$/i.test(u.hostname);
      if (/^https?:$/.test(u.protocol) && !onReddit) linkUrl = u.toString();
    } catch { /* not a usable link */ }
  }

  return {
    title: $('#embed-title').first().text().replace(/\s+/g, ' ').trim() || null,
    body: bodyText($('[id$="-rtjson-content"]').first().html() ?? ''),
    thumbnail,
    author: authorHref?.match(/\/user\/([\w-]+)/)?.[1] ?? null,
    subreddit: data.subreddit?.name ?? null,
    publishedAt:
      typeof created === 'number' && created > 0 && created < 8.64e15 ? new Date(created).toISOString() : null,
    nsfw: data.post?.nsfw === true,
    linkUrl,
  };
}

type OEmbed = { title?: string; author_name?: string; html?: string };

/** The real subreddit, from the permalink inside oEmbed's blockquote. */
export function oembedSubreddit(html: string | undefined): string | null {
  return html?.match(/reddit\.com\/r\/(\w+)\/comments\//)?.[1] ?? null;
}

async function fetchOEmbed(postUrl: string): Promise<OEmbed | null> {
  try {
    const r = await safeFetchText(`https://www.reddit.com/oembed?url=${encodeURIComponent(postUrl)}`, {
      headers: HEADERS,
      maxBytes: 256 * 1024,
      timeoutMs: 8000,
    });
    return r.status === 200 ? JSON.parse(r.text) : null;
  } catch {
    return null;
  }
}

async function fetchCard(path: string): Promise<RedditCard | null> {
  try {
    const r = await safeFetchText(`https://embed.reddit.com${path}`, {
      headers: HEADERS,
      maxBytes: 2 * 1024 * 1024,
      timeoutMs: 10000,
    });
    return r.status === 200 ? parseRedditEmbed(r.text) : null;
  } catch {
    return null;
  }
}

/** App share links (/r/x/s/code) and v.redd.it links carry no post id; they
 *  redirect to the real permalink. */
async function resolveRef(url: string): Promise<RedditRef | null> {
  const direct = parseRedditUrl(url);
  if (direct) return direct;
  const u = new URL(url);
  if (u.hostname !== 'v.redd.it' && !/\/s\/\w+\/?$/.test(u.pathname)) return null;
  // Only the final URL matters, so the body is dropped.
  const r = await safeFetchText(url, { headers: HEADERS, maxBytes: 1, timeoutMs: 8000 });
  return parseRedditUrl(r.url);
}

/** Best-effort, never throws — same contract as extractInstagram. */
export async function extractReddit(url: string): Promise<RedditMeta> {
  const empty: RedditMeta = {
    title: null, description: null, thumbnail: null, publisher: 'Reddit', author: null, publishedAt: null,
  };
  try {
    const ref = await resolveRef(url);
    if (!ref) {
      // A subreddit or profile page: nothing to fetch, but it has a name.
      const m = new URL(url).pathname.match(/^\/(?:r\/(\w+)|(?:u|user)\/([\w-]+))/i);
      return m ? { ...empty, title: m[1] ? `r/${m[1]}` : `u/${m[2]}` } : empty;
    }

    // oEmbed looks a post up by id and accepts any subreddit in the path. The
    // card doesn't: under the wrong subreddit it names that one and drops the
    // image. So a short link learns its subreddit from oEmbed first.
    const pathIn = (subreddit: string) =>
      `/r/${subreddit}/comments/${ref.postId}/${ref.commentId ? `comment/${ref.commentId}/` : ''}`;
    const oembedPromise = fetchOEmbed(`https://www.reddit.com${pathIn(ref.subreddit ?? 'x')}`);
    const realSubreddit = ref.subreddit ?? oembedSubreddit((await oembedPromise)?.html);
    const [oembed, card] = await Promise.all([
      oembedPromise,
      realSubreddit ? fetchCard(pathIn(realSubreddit)) : null,
    ]);

    const threadTitle = card?.title || oembed?.title?.trim() || slugTitle(ref.slug);
    const author = card?.author || oembed?.author_name || null;
    const subreddit = card?.subreddit || realSubreddit;
    const text = card?.body || (card?.linkUrl ? `Links to ${card.linkUrl}` : null);

    return {
      title: ref.commentId && threadTitle ? `Comment on: ${threadTitle}` : threadTitle,
      // Spelled out so scanContentWarning flags it.
      description: card?.nsfw ? ['Marked NSFW on Reddit.', text].filter(Boolean).join('\n\n') : text,
      thumbnail: card?.thumbnail ?? null,
      publisher: subreddit ? `Reddit · ${communityName(subreddit)}` : 'Reddit',
      author: author ? `u/${author}` : null,
      publishedAt: card?.publishedAt ?? null,
    };
  } catch {
    return empty;
  }
}
