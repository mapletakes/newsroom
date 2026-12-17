import { describe, expect, it } from 'vitest';
import { bestFromSrcset, freezeHtml, freezePage, isEmptyCapture, SiteRefusedError, type FetchBytes } from './archive-freeze';

const PNG = Buffer.from('89504e470d0a1a0a', 'hex');

// A fake network: url → [content-type, body]. Anything else 404s, so a test
// fails loudly if the freezer fetches something it shouldn't.
function fakeFetch(routes: Record<string, [string, string | Buffer, number?]>): FetchBytes & { calls: string[] } {
  const calls: string[] = [];
  const fn = (async (url: string) => {
    calls.push(url);
    const hit = routes[url];
    if (!hit) return { url, status: 404, contentType: 'text/plain', bytes: Buffer.alloc(0), truncated: false };
    const [contentType, body, status = 200] = hit;
    return { url, status, contentType, bytes: Buffer.isBuffer(body) ? body : Buffer.from(body), truncated: false };
  }) as FetchBytes & { calls: string[] };
  fn.calls = calls;
  return fn;
}

const PAGE = 'https://news.example.com/2026/story';
const at = new Date('2026-10-29T12:00:00Z');

describe('freezeHtml — stripping', () => {
  it('removes scripts, frames, forms controls and event handlers', async () => {
    const html = `<html><head><script>alert(1)</script></head><body>
      <p onclick="steal()">Hello</p>
      <iframe src="https://evil.example/"></iframe>
      <form action="https://evil.example/login"><input name="pw"><button>Go</button><span>kept</span></form>
      <a href="javascript:alert(1)">bad link</a>
      <svg><script>alert(2)</script><a xlink:href="javascript:alert(3)">x</a></svg>
      <object data="x.swf"></object><embed src="y">
    </body></html>`;
    const { html: out } = await freezeHtml(html, PAGE, { fetchBytes: fakeFetch({}), capturedAt: at });
    expect(out).not.toMatch(/<script/i);
    expect(out).not.toMatch(/onclick/i);
    expect(out).not.toMatch(/<iframe|<object|<embed|<form|<input|<button/i);
    expect(out).not.toMatch(/javascript:/i);
    expect(out).toContain('Hello');
    expect(out).toContain('kept');
    expect(out).toContain('bad link');
  });

  it('removes meta refresh and replaces the charset with utf-8, adding noindex', async () => {
    const html = `<html><head><meta charset="iso-8859-1"><meta http-equiv="refresh" content="0;url=https://evil.example/"></head><body>x</body></html>`;
    const { html: out } = await freezeHtml(html, PAGE, { fetchBytes: fakeFetch({}), capturedAt: at });
    expect(out).not.toMatch(/http-equiv/i);
    expect(out).toContain('<meta charset="utf-8">');
    expect(out).toContain('noindex');
  });

  it('unwraps <noscript> and drops the lazy duplicate before it', async () => {
    const html = `<body><img class="lazy" data-src="/a.png" src="data:image/gif;base64,R0lGOD"><noscript><img src="/a.png" alt="real"></noscript></body>`;
    const fetchBytes = fakeFetch({ 'https://news.example.com/a.png': ['image/png', PNG] });
    const { html: out } = await freezeHtml(html, PAGE, { fetchBytes, capturedAt: at });
    expect(out.match(/<img/g)).toHaveLength(1);
    expect(out).toContain('alt="real"');
    expect(out).toContain('data:image/png;base64,');
  });

  it('makes links absolute and adds a banner naming the source', async () => {
    const { html: out } = await freezeHtml('<body><a href="/other">o</a></body>', PAGE, {
      fetchBytes: fakeFetch({}),
      capturedAt: at,
    });
    expect(out).toContain('href="https://news.example.com/other"');
    expect(out).toContain('data-broadside-archive');
    expect(out).toContain('news.example.com');
    expect(out).toContain('2026-10-29 12:00 UTC');
  });
});

describe('freezeHtml — inlining', () => {
  it('inlines stylesheets, @imports and their url() assets relative to each sheet', async () => {
    const fetchBytes = fakeFetch({
      'https://cdn.example.com/css/main.css': ['text/css', '@import "parts/a.css"; body { background: url(../img/bg.png) }'],
      'https://cdn.example.com/css/parts/a.css': ['text/css', '.a { background-image: url("icon.png") }'],
      'https://cdn.example.com/img/bg.png': ['image/png', PNG],
      'https://cdn.example.com/css/parts/icon.png': ['image/png', PNG],
    });
    const html = `<head><link rel="stylesheet" href="https://cdn.example.com/css/main.css"></head><body><div class="a"></div></body>`;
    const { html: out, assetsInlined } = await freezeHtml(html, PAGE, { fetchBytes, capturedAt: at });
    expect(out).not.toMatch(/<link/i);
    expect(out).toContain('.a {');
    expect(out).not.toContain('cdn.example.com/img');
    expect(assetsInlined).toBe(2);
  });

  it('applies async-loaded stylesheets (media="print" flipped by onload) as media="all"', async () => {
    const fetchBytes = fakeFetch({ 'https://news.example.com/fonts.css': ['text/css', '.a{color:red}'] });
    const html =
      '<head><link rel="stylesheet" href="/fonts.css" media="print" onload="this.media=\'all\'"></head>' +
      '<body><div class="a"></div></body>';
    const { html: out } = await freezeHtml(html, PAGE, { fetchBytes, capturedAt: at });
    expect(out).toContain('.a{color:red}');
    expect(out).not.toContain('media="print"');
  });

  it('takes the default <picture> source over a mobile one', async () => {
    const fetchBytes = fakeFetch({ 'https://news.example.com/desktop.jpg': ['image/jpeg', PNG] });
    const html =
      '<body><picture><source media="(max-width: 600px)" srcset="/mobile.jpg"><source srcset="/desktop.jpg"><img alt=""></picture></body>';
    await freezeHtml(html, PAGE, { fetchBytes, capturedAt: at });
    expect(fetchBytes.calls).toEqual(['https://news.example.com/desktop.jpg']);
  });

  it('replaces embedded videos and posts with a link, and drops other iframes', async () => {
    const html =
      '<body><iframe src="https://www.youtube.com/embed/abc" title="Clip"></iframe>' +
      '<iframe src="https://ads.example.net/x"></iframe></body>';
    const { html: out } = await freezeHtml(html, PAGE, { fetchBytes: fakeFetch({}), capturedAt: at });
    expect(out).toContain('Embedded content from youtube.com (Clip)');
    expect(out).toContain('href="https://www.youtube.com/embed/abc"');
    expect(out).not.toContain('ads.example.net');
    expect(out).not.toMatch(/<iframe/i);
  });

  it('restores article text a page ships as data but only renders with scripts', async () => {
    const body = Array.from({ length: 8 }, (_, i) => ({
      type: 'paragraph',
      content: [{ type: 'text', value: `Recovered paragraph ${i}, long enough to count as real article prose here.` }],
    }));
    const data = JSON.stringify({ props: { pageProps: { story: { body: { content: body } } } } }).padEnd(2500);
    const html =
      '<head><meta property="og:type" content="article">' +
      `<script id="__NEXT_DATA__" type="application/json">${data}</script></head>` +
      '<body><article><p>Recovered paragraph 0, long enough to count as real article prose here.</p></article></body>';
    const { html: out, recoveredParagraphs } = await freezeHtml(html, PAGE, { fetchBytes: fakeFetch({}), capturedAt: at });
    expect(recoveredParagraphs).toBe(7);
    expect(out).toContain('Recovered paragraph 7');
    expect(out).not.toMatch(/<script/i);
  });

  it('picks a lazy src or the best srcset candidate', async () => {
    const fetchBytes = fakeFetch({ 'https://news.example.com/m.jpg': ['image/jpeg', PNG] });
    const html = `<body><img srcset="/s.jpg 300w, /m.jpg 1000w, /l.jpg 2400w" src="/s.jpg"></body>`;
    const { html: out } = await freezeHtml(html, PAGE, { fetchBytes, capturedAt: at });
    expect(fetchBytes.calls).toEqual(['https://news.example.com/m.jpg']);
    expect(out).toContain('data:image/jpeg;base64,');
    expect(out).not.toContain('srcset');
  });

  it('inlines a font its server mislabels, recognised by its signature', async () => {
    const woff2 = Buffer.concat([Buffer.from('wOF2'), Buffer.alloc(40, 1)]);
    const fetchBytes = fakeFetch({
      'https://news.example.com/site.css': ['text/css', '@font-face{font-family:F;src:url(/f.woff2)}.a{font-family:F}'],
      'https://news.example.com/f.woff2': ['application/x-www-form-urlencoded', woff2],
    });
    const html = '<head><link rel="stylesheet" href="/site.css"></head><body><p class="a">Hi</p></body>';
    const { html: out } = await freezeHtml(html, PAGE, { fetchBytes, capturedAt: at });
    expect(out).toContain('data:font/woff2;base64,');
  });

  it('refuses to inline a non-image response behind an image URL', async () => {
    const fetchBytes = fakeFetch({ 'https://news.example.com/x.png': ['text/html', '<script>alert(1)</script>'] });
    const { html: out } = await freezeHtml('<body><img src="/x.png"></body>', PAGE, { fetchBytes, capturedAt: at });
    expect(out).not.toContain('data:text/html');
    expect(out).not.toContain('src=');
  });

  it('drops images that would push the page past its byte budget when none may be stored outside it', async () => {
    const img = Buffer.alloc(100 * 1024, 1);
    const fetchBytes = fakeFetch({
      'https://news.example.com/1.png': ['image/png', img],
      'https://news.example.com/2.png': ['image/png', img],
    });
    const { assetsInlined, assetsDropped, bytes, assets } = await freezeHtml(
      '<body><img src="/1.png"><img src="/2.png"></body>',
      PAGE,
      { fetchBytes, capturedAt: at, maxBytes: 200 * 1024, externalImages: false },
    );
    expect(assetsInlined).toBe(1);
    expect(assetsDropped).toBe(1);
    expect(assets).toEqual([]);
    expect(bytes).toBeLessThan(200 * 1024);
  });

  it('stores large pictures, and ones over the budget, beside the page instead of dropping them', async () => {
    // Real PNG/JPEG signatures: stored files must be what their bytes say.
    const png = (kb: number) => Buffer.concat([Buffer.from('89504e470d0a1a0a0000000d49484452', 'hex'), Buffer.alloc(kb * 1024, 1)]);
    const jpeg = Buffer.concat([Buffer.from('ffd8ffe000104a464946', 'hex'), Buffer.alloc(100 * 1024, 2)]);
    const fetchBytes = fakeFetch({
      'https://news.example.com/small.png': ['image/png', png(20)],
      'https://news.example.com/big.png': ['image/png', png(400)],
      'https://news.example.com/later.jpg': ['application/octet-stream', jpeg],
      'https://news.example.com/fake.png': ['image/png', Buffer.from('<html>not an image</html>')],
    });
    const r = await freezeHtml(
      '<body><img src="/small.png"><img src="/big.png"><img src="/later.jpg"><img src="/big.png"><img src="/fake.png"></body>',
      PAGE,
      { fetchBytes, capturedAt: at, maxBytes: 100 * 1024 },
    );
    expect(r.assets.map((a) => [a.mime, a.ext])).toEqual([
      ['image/png', 'png'],
      ['image/jpeg', 'jpg'],
    ]);
    expect(r.assetBytes).toBe(r.assets[0].bytes.length + r.assets[1].bytes.length);
    const srcs = [...r.html.matchAll(/<img[^>]*>/g)].map((m) => /src="([^"]*)"/.exec(m[0])?.[1] ?? null);
    expect(srcs[0]).toMatch(/^data:image\/png;base64,/); // small: inline
    expect(srcs.slice(1, 4)).toEqual(['broadside-asset:0', 'broadside-asset:1', 'broadside-asset:0']); // big (once), over budget
    // Bytes that aren't really an image are never stored as a file (the
    // assets list above has only the two real pictures).
    expect(srcs[4]).not.toMatch(/^broadside-asset:/);
    expect(r.html).toContain('loading="lazy"');
  });
});

describe('freezePage', () => {
  it('decodes the page using the declared charset', async () => {
    const latin1 = Buffer.from('<html><head><title>Caf\xe9</title></head><body>na\xefve</body></html>', 'latin1');
    const fetchBytes = fakeFetch({ [PAGE]: ['text/html; charset=iso-8859-1', latin1] });
    const { html, title } = await freezePage(PAGE, { fetchBytes, capturedAt: at });
    expect(title).toBe('Café');
    expect(html).toContain('naïve');
  });

  it('throws on an error status or non-HTML response', async () => {
    await expect(freezePage(PAGE, { fetchBytes: fakeFetch({}) })).rejects.toThrow(/404/);
    const pdf = fakeFetch({ [PAGE]: ['application/pdf', '%PDF'] });
    await expect(freezePage(PAGE, { fetchBytes: pdf })).rejects.toThrow(/not an HTML/);
  });
});

describe('freezePage — script-drawn apps', () => {
  const DOC = 'https://docs.google.com/document/d/1kQ0ICqrD8ZbyAEnavB4F2iUDZ8XOBAskhVJGlqDT1ao/preview?tab=t.0#';
  const PLAIN = 'https://docs.google.com/document/d/1kQ0ICqrD8ZbyAEnavB4F2iUDZ8XOBAskhVJGlqDT1ao/mobilebasic';

  it('freezes a Google Doc from its plain view, naming the link that was shared', async () => {
    const fetchBytes = fakeFetch({
      [DOC]: ['text/html', "<html><body>JavaScript isn't enabled in your browser</body></html>"],
      [PLAIN]: ['text/html', '<html><head><title>My doc</title></head><body><div class="doc-content"><p>The whole text.</p></div></body></html>'],
    });
    const r = await freezePage(DOC, { fetchBytes, capturedAt: at });
    expect(fetchBytes.calls[0]).toBe(PLAIN);
    expect(fetchBytes.calls).not.toContain(DOC);
    expect(r.html).toContain('The whole text.');
    expect(r.finalUrl).toBe(DOC);
    expect(r.html).toContain(`href="${DOC.replace(/&/g, '&amp;')}"`);
  });

  it('reports a doc behind Google sign-in as refused, with no free copy to look for', async () => {
    const fetchBytes = (async (url: string) => ({
      url: url === PLAIN ? 'https://accounts.google.com/v3/signin/identifier?continue=x' : url,
      status: 200,
      contentType: 'text/html',
      bytes: Buffer.from('<html><body>Sign in</body></html>'),
      truncated: false,
    })) as FetchBytes;
    const err = await freezePage(DOC, { fetchBytes }).catch((e) => e);
    expect(err).toBeInstanceOf(SiteRefusedError);
    expect(err.freeCopyPossible).toBe(false);
  });
});

describe('isEmptyCapture', () => {
  it('flags a page with no text or pictures, ignoring the banner and styles', async () => {
    const shell = await freezeHtml('<html><head><style>.x{color:red}</style></head><body><div class="app"><canvas></canvas></div></body></html>', PAGE, {
      fetchBytes: fakeFetch({}),
    });
    expect(shell.textChars).toBe(0);
    expect(isEmptyCapture(shell)).toBe(true);
    const page = await freezeHtml(`<html><body><p>${'word '.repeat(40)}</p></body></html>`, PAGE, { fetchBytes: fakeFetch({}) });
    expect(isEmptyCapture(page)).toBe(false);
  });
});

describe('bestFromSrcset', () => {
  it('prefers the widest candidate under the cap, else the smallest', () => {
    expect(bestFromSrcset('a.jpg 400w, b.jpg 1100w, c.jpg 2000w')).toBe('b.jpg');
    expect(bestFromSrcset('c.jpg 2000w, d.jpg 3000w')).toBe('c.jpg');
    expect(bestFromSrcset('a.jpg 1x, b.jpg 2x')).toBe('b.jpg');
  });
});

describe('freezePage — sites that refuse us', () => {
  const AP = 'https://apnews.com/article/some-story';
  const cdx = (u: string) =>
    `https://web.archive.org/cdx/search/cdx?url=${encodeURIComponent(u)}&output=json&limit=-1&filter=statuscode:200&fl=timestamp,original`;
  const TS = '20261028120000';
  const copyUrl = `https://web.archive.org/web/${TS}id_/${AP}`;
  const freeCopy =
    '<html><head><title>Free story</title><link rel="stylesheet" href="/site.css"></head>' +
    '<body><p class="a">Body text</p></body></html>';

  it('freezes a free article from the Wayback Machine, assets included', async () => {
    const fetchBytes = fakeFetch({
      [AP]: ['text/html', 'Forbidden', 403],
      [cdx(AP)]: ['application/json', JSON.stringify([['timestamp', 'original'], [TS, AP]])],
      [copyUrl]: ['text/html', freeCopy],
      [`https://web.archive.org/web/${TS}id_/https://apnews.com/site.css`]: ['text/css', '.a{color:red}'],
    });
    const r = await freezePage(AP, { fetchBytes, capturedAt: at });
    expect(r.via).toBe('the Wayback Machine');
    expect(r.html).toContain('Body text');
    expect(r.html).toContain('.a{color:red}');
    expect(r.html).toContain(`https://web.archive.org/web/${TS}/${AP}`);
    expect(r.html).toContain('the site refuses archivers');
  });

  it('refuses a copy whose own markup marks it subscriber-only', async () => {
    const walled =
      '<html><head><script type="application/ld+json">{"@type":"NewsArticle","isAccessibleForFree":false}</script></head><body>x</body></html>';
    const fetchBytes = fakeFetch({
      [AP]: ['text/html', 'Forbidden', 403],
      [cdx(AP)]: ['application/json', JSON.stringify([['timestamp', 'original'], [TS, AP]])],
      [copyUrl]: ['text/html', walled],
    });
    await expect(freezePage(AP, { fetchBytes })).rejects.toBeInstanceOf(SiteRefusedError);
  });

  it('never looks for copies of subscription publishers', async () => {
    const NYT = 'https://www.nytimes.com/2026/10/28/us/story.html';
    const fetchBytes = fakeFetch({ [NYT]: ['text/html', 'Forbidden', 403] });
    const err = await freezePage(NYT, { fetchBytes }).catch((e) => e);
    expect(err).toBeInstanceOf(SiteRefusedError);
    expect(err.freeCopyPossible).toBe(false);
    expect(fetchBytes.calls).toEqual([NYT]);
  });

  it('reports a refusal when no copy exists yet', async () => {
    const fetchBytes = fakeFetch({
      [AP]: ['text/html', 'Forbidden', 403],
      [cdx(AP)]: ['application/json', '[]'],
    });
    const err = await freezePage(AP, { fetchBytes }).catch((e) => e);
    expect(err).toBeInstanceOf(SiteRefusedError);
    expect(err.freeCopyPossible).toBe(true);
  });
});
