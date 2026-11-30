// @vitest-environment node
// parseRedditEmbed is tested against markup trimmed from real embed cards
// (Nov 2026); the network paths are tested with fetch stubbed.
import { afterEach, describe, expect, it, vi } from 'vitest';
import { extractReddit, oembedSubreddit, parseRedditEmbed, parseRedditUrl, slugTitle } from './extract-reddit';

vi.mock('dns/promises', () => ({
  default: { lookup: () => Promise.resolve([{ address: '151.101.1.140', family: 4 }]) },
}));

afterEach(() => vi.unstubAllGlobals());

function card(data: unknown, inner: string): string {
  const attr = JSON.stringify(data).replace(/"/g, '&quot;');
  return `<body><shreddit-screenview-data data="${attr}"></shreddit-screenview-data>
    <div id="embed-container">
      <img alt="subreddit icon" src="https://styles.redditmedia.com/t5_x/icon.png">
      <div data-testid="embed-header"><a href="https://www.reddit.com/user/some-one/?utm_source=embedv2">some-one</a></div>
      ${inner}
    </div><img src="https://id.rlcdn.com/472486.gif"></body>`;
}

const post = (extra: object) => ({
  post: { id: 't3_abc', nsfw: false, created_timestamp: 1591383887171, type: 'text', ...extra },
  subreddit: { name: 'canada' },
});

const TEXT_CARD = card(
  post({}),
  `<a id="embed-title" href="#"><h1>Q&amp;A with the  mayor</h1></a>
   <div id="t3_abc-post-rtjson-content" dir="auto">
     <p> First <strong>bold</strong> &lt;b&gt; it&#39;s. </p><ul> <li> <p> One </p> </li><li> <p> Two </p> </li></ul>
   </div>`,
);

describe('parseRedditUrl', () => {
  const base = { subreddit: 'canada', postId: 'abc1', slug: null, commentId: null };

  it('reads post, comment, profile, gallery and short links', () => {
    expect(parseRedditUrl('https://www.reddit.com/r/canada/comments/abc1/a_title/')).toEqual({ ...base, slug: 'a_title' });
    expect(parseRedditUrl('https://old.reddit.com/r/canada/comments/abc1')).toEqual(base);
    expect(parseRedditUrl('https://www.reddit.com/r/canada/comments/abc1/comment/xyz9/?context=3'))
      .toEqual({ ...base, commentId: 'xyz9' });
    expect(parseRedditUrl('https://www.reddit.com/r/canada/comments/abc1/a_title/xyz9'))
      .toEqual({ ...base, slug: 'a_title', commentId: 'xyz9' });
    expect(parseRedditUrl('https://www.reddit.com/user/some-one/comments/abc1/t/')?.subreddit).toBe('u_some-one');
    expect(parseRedditUrl('https://www.reddit.com/gallery/abc1')?.postId).toBe('abc1');
    expect(parseRedditUrl('https://redd.it/abc1')?.postId).toBe('abc1');
  });

  it('returns null for anything without a post id', () => {
    expect(parseRedditUrl('https://www.reddit.com/r/canada')).toBeNull();
    expect(parseRedditUrl('https://www.reddit.com/r/canada/s/Ab12Cd34')).toBeNull();
    expect(parseRedditUrl('https://notreddit.com/r/canada/comments/abc1/')).toBeNull();
    expect(parseRedditUrl('nope')).toBeNull();
  });
});

describe('parseRedditEmbed', () => {
  it('reads a text post', () => {
    expect(parseRedditEmbed(TEXT_CARD)).toEqual({
      title: 'Q&A with the mayor',
      body: "First bold <b> it's.\n\n- One\n\n- Two",
      thumbnail: null,
      author: 'some-one',
      subreddit: 'canada',
      publishedAt: '2020-06-05T19:04:47.171Z',
      nsfw: false,
      linkUrl: null,
    });
  });

  it('takes the post image, not the subreddit icon or tracking pixel', () => {
    const html = card(post({ type: 'image' }), '<img src="https://preview.redd.it/x.jpg?width=640&amp;s=1">');
    expect(parseRedditEmbed(html).thumbnail).toBe('https://preview.redd.it/x.jpg?width=640&s=1');
  });

  it('falls back to the image named in the post data', () => {
    expect(parseRedditEmbed(card(post({ type: 'image', url: 'https://i.redd.it/x.jpg' }), '')).thumbnail)
      .toBe('https://i.redd.it/x.jpg');
  });

  it('keeps an off-Reddit link and ignores a self link', () => {
    expect(parseRedditEmbed(card(post({ type: 'link', url: 'https://www.cbc.ca/news/1' }), '')).linkUrl)
      .toBe('https://www.cbc.ca/news/1');
    expect(parseRedditEmbed(card(post({ type: 'link', url: 'https://www.reddit.com/r/x/' }), '')).linkUrl).toBeNull();
  });

  it('survives a page with none of the expected markup', () => {
    expect(parseRedditEmbed('<h1>Page not found</h1>').title).toBeNull();
  });
});

it('reads a title from a slug and a subreddit from oEmbed', () => {
  expect(slugTitle('the_mayors_plan')).toBe('The mayors plan');
  expect(slugTitle(null)).toBeNull();
  expect(oembedSubreddit('<a href="https://www.reddit.com/r/pics/comments/a/b/">')).toBe('pics');
});

describe('extractReddit', () => {
  function stub(routes: (url: string) => Response) {
    const calls: string[] = [];
    vi.stubGlobal('fetch', vi.fn((url: string) => { calls.push(url); return Promise.resolve(routes(url)); }));
    return calls;
  }

  it('learns the subreddit of a short link from oEmbed before fetching the card', async () => {
    const calls = stub((url) =>
      url.includes('/oembed')
        ? Response.json({ title: 'T', html: '<a href="https://www.reddit.com/r/canada/comments/abc1/t/">' })
        : new Response(TEXT_CARD),
    );
    const meta = await extractReddit('https://redd.it/abc1');
    expect(calls[1]).toBe('https://embed.reddit.com/r/canada/comments/abc1/');
    expect(meta).toMatchObject({ title: 'Q&A with the mayor', publisher: 'Reddit · r/canada', author: 'u/some-one' });
  });

  it('follows a share link to its post', async () => {
    stub((url) => {
      if (url.includes('/s/')) {
        return new Response(null, { status: 307, headers: { location: 'https://www.reddit.com/r/canada/comments/abc1/t/' } });
      }
      return url.includes('embed.reddit.com') ? new Response(TEXT_CARD) : new Response('{}');
    });
    expect((await extractReddit('https://www.reddit.com/r/canada/s/Ab12Cd34')).title).toBe('Q&A with the mayor');
  });

  it('flags NSFW in the description and labels comments', async () => {
    stub((url) =>
      url.includes('/oembed')
        ? Response.json({ title: 'Thread' })
        : new Response(card(post({ nsfw: true }), '<div id="t1_x-post-rtjson-content"><p>Reply</p></div>')),
    );
    expect(await extractReddit('https://www.reddit.com/r/canada/comments/abc1/comment/xyz9/')).toMatchObject({
      title: 'Comment on: Thread',
      description: 'Marked NSFW on Reddit.\n\nReply',
    });
  });

  it('falls back to the permalink words when Reddit blocks both requests', async () => {
    stub(() => new Response('blocked', { status: 403 }));
    expect(await extractReddit('https://www.reddit.com/r/canada/comments/abc1/the_mayors_plan/')).toEqual({
      title: 'The mayors plan', description: null, thumbnail: null,
      publisher: 'Reddit · r/canada', author: null, publishedAt: null,
    });
  });

  it('never throws', async () => {
    vi.stubGlobal('fetch', vi.fn(() => Promise.reject(new Error('down'))));
    expect((await extractReddit('https://v.redd.it/abc')).title).toBeNull();
  });
});
