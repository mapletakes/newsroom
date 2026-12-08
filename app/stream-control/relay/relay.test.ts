import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { StreamlabsError } from '@/lib/streamlabs-client';
import { mediaPlacement, type ControlSnapshot } from '@/lib/stream-control-shared';
import { RETRY_MS, createRelay, type RelayCallbacks } from './relay';

const snapshot: ControlSnapshot = {
  activeSceneId: 'live',
  scenes: [
    { id: 'live', name: 'Live Scene', items: [{ id: 'cam', name: 'Cam', type: 'item', visible: true, parentId: null }] },
    { id: 'brb', name: 'BRB', items: [] },
  ],
};

type Posted = { path: string; body: unknown };

type MediaPlan = { files: string[]; downloads: { id: string; name: string; file: string; bytes: number; url: string }[] };

function setup(opts: { connectError?: Error; commands?: unknown[][]; media?: MediaPlan; mediaStatus?: number } = {}) {
  const posted: Posted[] = [];
  const claimBatches = [...(opts.commands ?? [])];
  const fetchImpl = vi.fn(async (url: string, init?: RequestInit) => {
    const path = url.replace('/api/stream-control/relay/', '');
    posted.push({ path, body: init?.body ? JSON.parse(String(init.body)) : undefined });
    const json =
      path === 'claim'
        ? { commands: claimBatches.shift() ?? [] }
        : path === 'media'
          ? (opts.media ?? { files: [], downloads: [] })
          : { ok: true };
    return new Response(JSON.stringify(json), { status: path === 'media' ? (opts.mediaStatus ?? 200) : 200 });
  });
  let hooks: { onChange: () => void; onClose: () => void } | null = null;
  const client = {
    connect: vi.fn(async () => {
      if (opts.connectError) throw opts.connectError;
    }),
    close: vi.fn(),
    readSnapshot: vi.fn(async () => snapshot),
    switchScene: vi.fn(async () => {}),
    setVisibility: vi.fn(async () => {}),
    addMediaSource: vi.fn(async () => {}),
    removeMediaSource: vi.fn(async () => {}),
  };
  const cb: RelayCallbacks = { onPhase: vi.fn(), onSnapshot: vi.fn(), onSync: vi.fn(), onLog: vi.fn() };
  const relay = createRelay(cb, {
    fetch: fetchImpl as unknown as typeof fetch,
    createClient: (h) => {
      hooks = h;
      return client;
    },
    now: () => 0,
    origin: 'https://broadside.test',
  });
  const paths = () => posted.map((p) => p.path);
  return { relay, client, cb, posted, paths, drop: () => hooks?.onClose(), change: () => hooks?.onChange() };
}

const flush = () => vi.advanceTimersByTimeAsync(0);

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

describe('relay', () => {
  it('connects, reports the scenes, then claims', async () => {
    const t = setup();
    t.relay.start('tok');
    await flush();
    expect(t.client.connect).toHaveBeenCalledWith('tok');
    expect(t.cb.onPhase).toHaveBeenLastCalledWith('connected', null);
    expect(t.posted[0]).toEqual({ path: 'state', body: { connected: true, snapshot } });
    expect(t.paths()).toEqual(['state', 'claim']);
    expect(t.relay.connected).toBe(true);
  });

  it('runs claimed commands and reports each result', async () => {
    const t = setup({
      commands: [
        [
          { id: 'c1', kind: 'switch_scene', args: { sceneId: 'brb' }, actor_login: 'modA' },
          { id: 'c2', kind: 'set_visibility', args: { sceneId: 'live', itemId: 'cam', visible: false }, actor_login: 'modB' },
        ],
      ],
    });
    t.relay.start('tok');
    await flush();
    expect(t.client.switchScene).toHaveBeenCalledWith('brb');
    expect(t.client.setVisibility).toHaveBeenCalledWith('live', 'cam', false);
    const results = t.posted.filter((p) => p.path === 'result').map((p) => p.body);
    expect(results).toEqual([
      { id: 'c1', ok: true },
      { id: 'c2', ok: true },
    ]);
    expect(t.cb.onLog).toHaveBeenCalledWith(expect.objectContaining({ text: 'modA switched to BRB' }));
    expect(t.cb.onLog).toHaveBeenCalledWith(expect.objectContaining({ text: 'modB hid Cam' }));
  });

  it('refuses anything that is not one of the two verbs', async () => {
    const t = setup({ commands: [[{ id: 'c1', kind: 'remove_scene', args: { sceneId: 'live' }, actor_login: 'modA' }]] });
    t.relay.start('tok');
    await flush();
    expect(t.posted.find((p) => p.path === 'result')?.body).toEqual({ id: 'c1', ok: false, error: 'Unsupported command.' });
    expect(t.client.switchScene).not.toHaveBeenCalled();
    expect(t.client.setVisibility).not.toHaveBeenCalled();
  });

  it('reports a Streamlabs failure as a failed command', async () => {
    const t = setup({ commands: [[{ id: 'c1', kind: 'switch_scene', args: { sceneId: 'gone' }, actor_login: 'modA' }]] });
    t.client.switchScene.mockRejectedValueOnce(new StreamlabsError('That scene no longer exists.'));
    t.relay.start('tok');
    await flush();
    expect(t.posted.find((p) => p.path === 'result')?.body).toEqual({ id: 'c1', ok: false, error: 'That scene no longer exists.' });
  });

  it('folds pings that arrive mid-run into one more pass', async () => {
    const t = setup();
    t.relay.start('tok');
    await flush();
    const before = t.paths().filter((p) => p === 'claim').length;
    void t.relay.claim();
    void t.relay.claim();
    void t.relay.claim();
    await flush();
    expect(t.paths().filter((p) => p === 'claim').length - before).toBe(2);
  });

  it('re-reports scenes when Streamlabs announces a change', async () => {
    const t = setup();
    t.relay.start('tok');
    await flush();
    t.change();
    t.change();
    await vi.advanceTimersByTimeAsync(300);
    expect(t.client.readSnapshot).toHaveBeenCalledTimes(2);
  });

  it('stops retrying on a rejected token', async () => {
    const t = setup({ connectError: new StreamlabsError('Streamlabs rejected the token.', 'auth') });
    t.relay.start('bad');
    await flush();
    expect(t.cb.onPhase).toHaveBeenLastCalledWith('error', 'Streamlabs rejected the token.');
    await vi.advanceTimersByTimeAsync(RETRY_MS * 3);
    expect(t.client.connect).toHaveBeenCalledTimes(1);
    expect(t.posted).toEqual([{ path: 'state', body: { connected: false } }]);
  });

  it('keeps retrying while Streamlabs is unreachable', async () => {
    const t = setup({ connectError: new StreamlabsError('Could not reach Streamlabs.', 'unreachable') });
    t.relay.start('tok');
    await flush();
    await vi.advanceTimersByTimeAsync(RETRY_MS * 2 + 10);
    expect(t.client.connect).toHaveBeenCalledTimes(3);
  });

  it('reports a drop, then reconnects', async () => {
    const t = setup();
    t.relay.start('tok');
    await flush();
    t.drop();
    await flush();
    expect(t.relay.connected).toBe(false);
    expect(t.posted.at(-1)).toEqual({ path: 'state', body: { connected: false } });
    await vi.advanceTimersByTimeAsync(RETRY_MS + 10);
    expect(t.client.connect).toHaveBeenCalledTimes(2);
    expect(t.relay.connected).toBe(true);
  });

  it('stop disconnects, reports, and does not retry', async () => {
    const t = setup();
    t.relay.start('tok');
    await flush();
    t.relay.stop();
    await flush();
    expect(t.client.close).toHaveBeenCalled();
    expect(t.posted.at(-1)).toEqual({ path: 'state', body: { connected: false } });
    await vi.advanceTimersByTimeAsync(RETRY_MS * 2);
    expect(t.client.connect).toHaveBeenCalledTimes(1);
  });

  it('heartbeats with the current connection state', async () => {
    const t = setup();
    await t.relay.heartbeat();
    expect(t.posted.at(-1)).toEqual({ path: 'state', body: { connected: false } });
  });

  describe('media', () => {
    const mediaId = '33333333-3333-4333-8333-333333333333';
    const otherId = '44444444-4444-4444-8444-444444444444';
    const add = (args: Record<string, unknown>) => ({ id: 'c9ab-1', kind: 'add_media', args, actor_login: 'modA' });
    const goodArgs = {
      sceneId: 'brb',
      mediaId,
      position: 'lower-third',
      loop: true,
      ext: 'png',
      name: 'Broadside · Fog',
      kind: 'image',
      width: 800,
      height: 600,
    };

    function fakeFolder(files: Record<string, number> = {}) {
      const state = { ...files };
      return {
        files: state,
        path: 'D:\\Stream\\Media',
        size: vi.fn(async (name: string): Promise<number | null> => state[name] ?? null),
        download: vi.fn(async (name: string) => {
          state[name] = 100;
          return 100;
        }),
        list: vi.fn(async () => Object.keys(state)),
        remove: vi.fn(async (name: string) => {
          delete state[name];
        }),
      };
    }

    it('adds an image from its file in the media folder, placed in its spot', async () => {
      const t = setup({
        commands: [[add({ ...goodArgs, file: 'C:\\Windows\\evil.png' })]],
        media: { files: [`${mediaId}.png`], downloads: [] },
      });
      t.relay.setFolder(fakeFolder({ [`${mediaId}.png`]: 100 }));
      t.relay.start('tok');
      await flush();
      expect(t.client.addMediaSource).toHaveBeenCalledWith('brb', 'Broadside · Fog (c9ab)', 'D:\\Stream\\Media', {
        kind: 'image',
        file: `${mediaId}.png`,
        loop: true,
        placement: mediaPlacement('lower-third', 800, 600),
      });
    });

    it('adds a video the same way', async () => {
      const t = setup({
        commands: [[add({ ...goodArgs, kind: 'video', ext: 'mov', width: 1920, height: 1080, position: 'full', loop: false })]],
        media: { files: [`${mediaId}.mov`], downloads: [] },
      });
      t.relay.setFolder(fakeFolder({ [`${mediaId}.mov`]: 100 }));
      t.relay.start('tok');
      await flush();
      expect(t.client.addMediaSource).toHaveBeenCalledWith('brb', 'Broadside · Fog (c9ab)', 'D:\\Stream\\Media', {
        kind: 'video',
        file: `${mediaId}.mov`,
        loop: false,
        placement: { position: { x: 0, y: 0 }, scale: { x: 1, y: 1 } },
      });
    });

    it.each([
      ['a media id that is not a uuid', { mediaId: '../../evil' }],
      ['an extension that is not an upload type', { ext: 'exe' }],
      ["an extension of the other kind's type", { ext: 'mp4' }],
      ['an unknown position', { position: 'everywhere' }],
      ['a name without the Broadside prefix', { name: 'Camera' }],
      ['an unknown kind', { kind: 'html' }],
      ['a nonsense size', { width: -5 }],
    ])('refuses %s', async (_, bad) => {
      const t = setup({ commands: [[add({ ...goodArgs, ...bad })]] });
      t.relay.setFolder(fakeFolder());
      t.relay.start('tok');
      await flush();
      expect(t.client.addMediaSource).not.toHaveBeenCalled();
      expect(t.posted.find((p) => p.path === 'result')?.body).toEqual({ id: 'c9ab-1', ok: false, error: 'Unsupported command.' });
    });

    it('says so when there is no media folder', async () => {
      const t = setup({ commands: [[add(goodArgs)]] });
      t.relay.start('tok');
      await flush();
      expect(t.client.addMediaSource).not.toHaveBeenCalled();
      expect(t.posted.find((p) => p.path === 'result')?.body).toMatchObject({ ok: false, error: expect.stringMatching(/no media folder/) });
    });

    it("fetches a file that isn't in the folder yet before adding it", async () => {
      const t = setup({
        commands: [[add(goodArgs)]],
        media: {
          files: [`${mediaId}.png`],
          downloads: [{ id: mediaId, name: 'Fog', file: `${mediaId}.png`, bytes: 100, url: 'https://store.test/x' }],
        },
      });
      const folder = fakeFolder();
      folder.size.mockResolvedValueOnce(null); // first look, before setFolder's sync has run
      t.relay.setFolder(folder);
      t.relay.start('tok');
      await flush();
      expect(folder.download).toHaveBeenCalledWith(`${mediaId}.png`, 'https://store.test/x');
      expect(t.client.addMediaSource).toHaveBeenCalled();
    });

    it("fails clearly when the file can't be had", async () => {
      const t = setup({ commands: [[add(goodArgs)]] });
      t.relay.setFolder(fakeFolder());
      t.relay.start('tok');
      await flush();
      expect(t.client.addMediaSource).not.toHaveBeenCalled();
      expect(t.posted.find((p) => p.path === 'result')?.body).toMatchObject({
        ok: false,
        error: expect.stringMatching(/isn't in the media folder/),
      });
    });

    it('saves waiting uploads, confirms each, and tidies away deleted ones only', async () => {
      const t = setup({
        media: {
          files: [`${mediaId}.mp4`, `${otherId}.png`],
          downloads: [
            { id: mediaId, name: 'Clip', file: `${mediaId}.mp4`, bytes: 100, url: 'https://store.test/a' },
            { id: otherId, name: 'Pic', file: `${otherId}.png`, bytes: 50, url: 'https://store.test/b' },
            { id: 'x', name: 'Bad', file: '..\\evil.exe', bytes: 1, url: 'https://store.test/c' },
          ],
        },
      });
      const gone = '55555555-5555-4555-8555-555555555555.png';
      const folder = fakeFolder({ [`${otherId}.png`]: 50, [gone]: 10, 'my notes.txt': 3 });
      t.relay.setFolder(folder);
      await flush();
      // Already there at the right size: confirmed without downloading again.
      expect(folder.download.mock.calls.map((c) => c[0])).toEqual([`${mediaId}.mp4`]);
      expect(t.posted.filter((p) => p.path.endsWith('/delivered'))).toEqual([
        { path: `media/${mediaId}/delivered`, body: { bytes: 100 } },
        { path: `media/${otherId}/delivered`, body: { bytes: 50 } },
      ]);
      expect(folder.remove.mock.calls.map((c) => c[0])).toEqual([gone]);
      expect(Object.keys(folder.files).sort()).toEqual([`${mediaId}.mp4`, `${otherId}.png`, 'my notes.txt'].sort());
    });

    it("leaves the folder alone when Broadside doesn't answer", async () => {
      const t = setup({ mediaStatus: 500 });
      const folder = fakeFolder({ [`${mediaId}.png`]: 1 });
      t.relay.setFolder(folder);
      await flush();
      expect(t.paths()).toContain('media');
      expect(folder.remove).not.toHaveBeenCalled();
      expect(folder.download).not.toHaveBeenCalled();
    });

    it('does nothing without a folder', async () => {
      const t = setup();
      await t.relay.syncMedia();
      expect(t.paths()).not.toContain('media');
    });

    it('removes only through the media-folder check', async () => {
      const t = setup({
        commands: [[{ id: 'c3', kind: 'remove_media', args: { sceneId: 'live', itemId: 'cam' }, actor_login: 'modA' }]],
      });
      t.relay.setFolder(fakeFolder());
      t.relay.start('tok');
      await flush();
      expect(t.client.removeMediaSource).toHaveBeenCalledWith('live', 'cam', {
        folder: 'D:\\Stream\\Media',
        legacyUrlPrefix: 'https://broadside.test/sc/',
      });
    });
  });
});
