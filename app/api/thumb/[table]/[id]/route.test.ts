// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { NextRequest } from 'next/server';

const mocks = vi.hoisted(() => ({ row: vi.fn(), from: vi.fn(), safeFetchBytes: vi.fn() }));

vi.mock('@/lib/supabase', () => ({
  supabaseAdmin: () => ({
    from: (name: string) => {
      mocks.from(name);
      return { select: () => ({ eq: () => ({ maybeSingle: mocks.row }) }) };
    },
  }),
}));
vi.mock('@/lib/safe-fetch', () => ({ safeFetchBytes: mocks.safeFetchBytes }));

import { GET } from './route';
import { thumbSrc, thumbVersion } from '@/lib/thumb';

const ID = '6f9619ff-8b86-4011-b42d-00c04fc964ff';
const URL_ = 'https://evil.test/pixel.png';
const PNG = Buffer.concat([Buffer.from([0x89]), Buffer.from('PNG\r\n\x1a\n0000000000')]);

const get = (table: string, id: string, query: string) =>
  GET(new NextRequest(`https://app.test/api/thumb/${table}/${id}${query}`), {
    params: Promise.resolve({ table, id }),
  });

beforeEach(() => {
  mocks.from.mockReset();
  mocks.row.mockReset().mockResolvedValue({ data: { thumbnail_url: URL_ }, error: null });
  mocks.safeFetchBytes.mockReset().mockResolvedValue({ status: 200, bytes: PNG, truncated: false });
});

describe('thumbSrc', () => {
  it('never hands the browser a host a chatter chose', () => {
    expect(thumbSrc('s', ID, URL_)).toBe(`/api/thumb/s/${ID}?v=${thumbVersion(URL_)}`);
    expect(thumbSrc('s', ID, 'https://i.ytimg.com.evil.test/x')).toMatch(/^\/api\/thumb\//);
    expect(thumbSrc('s', ID, 'http://i.ytimg.com/x')).toMatch(/^\/api\/thumb\//);
    expect(thumbSrc('s', ID, '/relative')).toMatch(/^\/api\/thumb\//);
  });

  it('leaves YouTube thumbnails alone', () => {
    expect(thumbSrc('s', ID, 'https://i.ytimg.com/vi/a/hq.jpg')).toBe('https://i.ytimg.com/vi/a/hq.jpg');
  });
});

describe('GET /api/thumb', () => {
  const ok = `?v=${thumbVersion(URL_)}`;

  it('serves the image from the right table', async () => {
    const r = await get('l', ID, ok);
    expect(r.status).toBe(200);
    expect(r.headers.get('content-type')).toBe('image/png');
    expect(mocks.from).toHaveBeenCalledWith('list_items');
  });

  it('fetches nothing for an unknown table, a bad id or an invented query', async () => {
    expect((await get('streams', ID, ok)).status).toBe(404);
    expect((await get('constructor', ID, ok)).status).toBe(404);
    expect((await get('s', 'nope', ok)).status).toBe(404);
    expect((await get('s', ID, '')).status).toBe(404);
    expect((await get('s', ID, `${ok}&x=1`)).status).toBe(404);
    expect(mocks.safeFetchBytes).not.toHaveBeenCalled();
  });

  it('refuses anything that is not an image by its bytes', async () => {
    for (const body of ['<svg xmlns="http://www.w3.org/2000/svg"/>', '<html><script>1</script>', 'wOF2000000000000', '']) {
      mocks.safeFetchBytes.mockResolvedValueOnce({ status: 200, bytes: Buffer.from(body), truncated: false });
      expect((await get('s', ID, ok)).status).toBe(404);
    }
  });

  it('answers 404 when the image is too big, missing or unreachable', async () => {
    mocks.safeFetchBytes.mockResolvedValueOnce({ status: 200, bytes: PNG, truncated: true });
    expect((await get('s', ID, ok)).status).toBe(404);
    mocks.safeFetchBytes.mockResolvedValueOnce({ status: 403, bytes: PNG, truncated: false });
    expect((await get('s', ID, ok)).status).toBe(404);
    mocks.safeFetchBytes.mockRejectedValueOnce(new Error('private address'));
    expect((await get('s', ID, ok)).status).toBe(404);
  });
});
