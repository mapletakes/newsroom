import { afterEach, describe, expect, it, vi } from 'vitest';
import type { SupabaseClient } from '@supabase/supabase-js';

vi.mock('./archive-freeze', () => {
  class SiteRefusedError extends Error {
    constructor(
      public status: number,
      public freeCopyPossible: boolean,
    ) {
      super('refused');
    }
  }
  const isEmptyCapture = (r: { textChars: number; images: number }) => r.textChars < 120 && r.images === 0;
  return { SiteRefusedError, freezePage: vi.fn(), isEmptyCapture, ASSET_SRC_RE: /\bsrc="broadside-asset:(\d+)"/g };
});

import { archiveSlugFromUrl, createArchive, deleteArchive, storeSnapshot } from './archive';
import { freezePage, SiteRefusedError } from './archive-freeze';

describe('archiveSlugFromUrl', () => {
  it('reads the slug from one of our /a/<id> links on any origin', () => {
    expect(archiveSlugFromUrl('https://thebroadside.net/a/Ab3dEf7hJk')).toBe('Ab3dEf7hJk');
    expect(archiveSlugFromUrl('https://newsroom-psi-five.vercel.app/a/Ab3dEf7hJk/')).toBe('Ab3dEf7hJk');
  });

  it('ignores archive.today and anything that is not a snapshot link', () => {
    expect(archiveSlugFromUrl('https://archive.today/newest/https://example.com/')).toBeNull();
    expect(archiveSlugFromUrl('https://archive.ph/Ab3dE')).toBeNull();
    expect(archiveSlugFromUrl('https://thebroadside.net/a/../setup')).toBeNull();
    expect(archiveSlugFromUrl('not a url')).toBeNull();
  });
});

describe('createArchive — sites that refuse us', () => {
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
  });

  const run = (freeCopyPossible: boolean) => {
    vi.mocked(freezePage).mockRejectedValueOnce(new SiteRefusedError(403, freeCopyPossible));
    // archive.today's best-effort submit, and any Wayback save request.
    const fetchMock = vi.fn(async () => new Response('', { status: 200 }));
    vi.stubGlobal('fetch', fetchMock);
    const background = vi.fn();
    const outcome = createArchive({
      sb: {} as SupabaseClient,
      url: 'https://apnews.com/article/x',
      submissionId: 's',
      streamId: 't',
      appUrl: 'https://thebroadside.net',
      background,
    });
    return { outcome, background };
  };

  it('reports the refusal and falls back to an archive.today link', async () => {
    const { outcome, background } = run(true);
    expect(await outcome).toEqual({
      url: 'https://archive.today/newest/https://apnews.com/article/x',
      refused: true,
      waybackRequested: false,
    });
    expect(background).not.toHaveBeenCalled();
  });

  it('asks the Wayback Machine to save a free page only when ARCHIVE_WAYBACK_SAVE=1', async () => {
    vi.stubEnv('ARCHIVE_WAYBACK_SAVE', '1');
    const { outcome, background } = run(true);
    expect((await outcome).waybackRequested).toBe(true);
    expect(background).toHaveBeenCalledOnce();
  });

  it('never asks for subscription publishers or walled copies', async () => {
    vi.stubEnv('ARCHIVE_WAYBACK_SAVE', '1');
    const { outcome, background } = run(false);
    expect((await outcome).waybackRequested).toBe(false);
    expect(background).not.toHaveBeenCalled();
  });
});

describe('createArchive — empty captures', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('falls back to archive.today instead of storing a page with nothing readable in it', async () => {
    vi.mocked(freezePage).mockResolvedValueOnce({
      html: '<html><body></body></html>', title: 'Doc', finalUrl: 'https://app.example/doc', bytes: 26,
      assetsInlined: 0, assetsDropped: 0, recoveredParagraphs: 0, via: null, textChars: 40, images: 0, assets: [], assetBytes: 0,
    });
    vi.stubGlobal('fetch', vi.fn(async () => new Response('', { status: 200 })));
    const upload = vi.fn();
    const outcome = await createArchive({
      sb: { storage: { from: () => ({ upload }) } } as unknown as SupabaseClient,
      url: 'https://app.example/doc',
      submissionId: 's',
      streamId: 't',
      appUrl: 'https://thebroadside.net',
    });
    expect(outcome.url).toBe('https://archive.today/newest/https://app.example/doc');
    expect(outcome.refused).toBe(false);
    expect(upload).not.toHaveBeenCalled();
  });
});

describe('storeSnapshot — pictures stored beside the page', () => {
  function fakeStorage({ failOn }: { failOn?: string } = {}) {
    const objects = new Map<string, { body: Buffer; contentType: string }>();
    const removed: string[] = [];
    const rows: Record<string, unknown>[] = [];
    const bucket = {
      upload: vi.fn(async (path: string, body: Buffer, opts: { contentType: string }) => {
        if (failOn && path.endsWith(failOn)) return { error: { message: 'boom' } };
        objects.set(path, { body, contentType: opts.contentType });
        return { error: null };
      }),
      remove: vi.fn(async (paths: string[]) => {
        removed.push(...paths);
        paths.forEach((p) => objects.delete(p));
        return { error: null };
      }),
      list: vi.fn(async (folder: string) => ({
        data: [...objects.keys()].filter((k) => k.startsWith(folder + '/')).map((k) => ({ name: k.slice(folder.length + 1) })),
      })),
    };
    const sb = {
      storage: { from: () => bucket },
      from: () => ({
        insert: async (row: Record<string, unknown>) => {
          rows.push(row);
          return { error: null };
        },
        select: () => {
          const q = { eq: () => q, maybeSingle: async () => ({ data: rows[0] ?? null }) };
          return q;
        },
        delete: () => ({ eq: async () => ({ error: null }) }),
      }),
    } as unknown as SupabaseClient;
    return { sb, objects, removed, rows };
  }

  const frozen = {
    html: '<body><img src="broadside-asset:0"><p>broadside-asset:1 in text</p><img src="broadside-asset:1"></body>',
    title: 'T', finalUrl: 'https://x.example/', bytes: 10, assetsInlined: 0, assetsDropped: 0, recoveredParagraphs: 0,
    via: null, textChars: 500, images: 2,
    assets: [
      { bytes: Buffer.from('jpegbytes'), mime: 'image/jpeg', ext: 'jpg' },
      { bytes: Buffer.from('pngbytes!'), mime: 'image/png', ext: 'png' },
    ],
    assetBytes: 18,
  };
  const input = { url: 'https://x.example/', submissionId: 's', streamId: 't', appUrl: 'https://thebroadside.net/', method: 'server' as const };

  it('uploads the pictures and points the page at them', async () => {
    const { sb, objects, rows } = fakeStorage();
    const link = await storeSnapshot(sb, frozen, input);
    const id = archiveSlugFromUrl(link)!;
    expect(objects.get(`${id}/i/0.jpg`)?.contentType).toBe('image/jpeg');
    expect(objects.get(`${id}/i/1.png`)?.contentType).toBe('image/png');
    const html = objects.get(`${id}.html`)!.body.toString('utf8');
    expect(html).toContain(`<img src="/a/${id}/i/0.jpg">`);
    expect(html).toContain(`<img src="/a/${id}/i/1.png">`);
    expect(html).toContain('broadside-asset:1 in text'); // only src attributes are rewritten
    expect(rows[0].bytes).toBe(Buffer.byteLength(html) + 18);
  });

  it('leaves nothing behind when an upload fails', async () => {
    const { sb, objects } = fakeStorage({ failOn: '.html' });
    await expect(storeSnapshot(sb, frozen, input)).rejects.toThrow(/upload failed/);
    expect(objects.size).toBe(0);
  });

  it('deletes the pictures with the snapshot', async () => {
    const { sb, objects } = fakeStorage();
    const link = await storeSnapshot(sb, frozen, input);
    await deleteArchive(sb, link, 't');
    expect(objects.size).toBe(0);
  });
});
