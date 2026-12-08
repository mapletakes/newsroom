import { describe, expect, it, vi } from 'vitest';
import { StreamlabsClient, itemResource, toSnapshot, type RawScene } from './streamlabs-client';

type Sent = { id: number; method: string; params: { resource: string; args: unknown[] } };

// A stand-in for Streamlabs: answers each call from `handlers`, keyed
// "Resource.method", and records everything sent.
function fakeStreamlabs(handlers: Record<string, (args: unknown[]) => unknown>) {
  const sent: Sent[] = [];
  let socket: FakeSocket | null = null;
  class FakeSocket {
    readyState = 0;
    onopen: (() => void) | null = null;
    onerror: (() => void) | null = null;
    onclose: (() => void) | null = null;
    onmessage: ((e: { data: string }) => void) | null = null;
    constructor() {
      // eslint-disable-next-line @typescript-eslint/no-this-alias
      socket = this;
      queueMicrotask(() => {
        this.readyState = 1;
        this.onopen?.();
      });
    }
    send(raw: string) {
      const msg = JSON.parse(raw) as Sent;
      sent.push(msg);
      const key = `${msg.params.resource}.${msg.method}`;
      const handler = handlers[key] ?? (msg.params.resource.startsWith('SceneItem') ? handlers['SceneItem.*'] : undefined);
      queueMicrotask(() => {
        if (!handler) {
          this.onmessage?.({ data: JSON.stringify({ jsonrpc: '2.0', id: msg.id, error: { message: `no ${key}` } }) });
          return;
        }
        try {
          const result = handler(msg.params.args);
          this.onmessage?.({ data: JSON.stringify({ jsonrpc: '2.0', id: msg.id, result }) });
        } catch (err) {
          this.onmessage?.({ data: JSON.stringify({ jsonrpc: '2.0', id: msg.id, error: { message: (err as Error).message } }) });
        }
      });
    }
    close() {
      this.readyState = 3;
      this.onclose?.();
    }
  }
  return {
    sent,
    WebSocketImpl: FakeSocket as unknown as typeof WebSocket,
    emit: () => socket?.onmessage?.({ data: JSON.stringify({ jsonrpc: '2.0', id: null, result: { _type: 'EVENT', resourceId: 'ScenesService.sceneSwitched' } }) }),
    drop: () => socket?.close(),
  };
}

const live: RawScene = {
  id: 'scene-live',
  name: 'Live Scene',
  nodes: [
    { id: 'cam', name: 'Cam', sceneNodeType: 'item', visible: true, sourceId: 'src-cam', resourceId: 'SceneItem["scene-live","cam","src-cam"]' },
    { id: 'folder', name: 'Overlays', sceneNodeType: 'folder', visible: true },
    { id: 'logo', name: 'Logo', sceneNodeType: 'item', visible: false, parentId: 'folder', sourceId: 'src-logo' },
  ],
};

const baseHandlers = () => ({
  'TcpServerService.auth': () => true,
  'ScenesService.getScenes': () => [live, { id: 'scene-brb', name: 'BRB', nodes: [] }],
  'ScenesService.activeScene': () => live,
  'ScenesService.getScene': ([id]: unknown[]) => (id === live.id ? live : null),
  'ScenesService.makeSceneActive': ([id]: unknown[]) => id === 'scene-brb' || id === live.id,
  'SceneItem.*': () => true,
});

async function connected(handlers = baseHandlers()) {
  const fake = fakeStreamlabs(handlers);
  const onChange = vi.fn();
  const onClose = vi.fn();
  const client = new StreamlabsClient({ onChange, onClose, WebSocketImpl: fake.WebSocketImpl });
  await client.connect('tok');
  return { client, fake, onChange, onClose };
}

describe('toSnapshot', () => {
  it('maps nodes to items and folders', () => {
    expect(toSnapshot([live], 'scene-live')).toEqual({
      activeSceneId: 'scene-live',
      scenes: [
        {
          id: 'scene-live',
          name: 'Live Scene',
          items: [
            { id: 'cam', name: 'Cam', type: 'item', visible: true, parentId: null },
            { id: 'folder', name: 'Overlays', type: 'folder', visible: true, parentId: null },
            { id: 'logo', name: 'Logo', type: 'item', visible: false, parentId: 'folder' },
          ],
        },
      ],
    });
  });
});

describe('itemResource', () => {
  it('prefers the resource Streamlabs gives, else builds one', () => {
    expect(itemResource('s', { id: 'i', resourceId: 'X' })).toBe('X');
    expect(itemResource('s', { id: 'i', sourceId: 'src' })).toBe('SceneItem["s","i","src"]');
  });
});

describe('StreamlabsClient', () => {
  it('signs in with the token first, then subscribes', async () => {
    const { fake } = await connected();
    expect(fake.sent[0]).toMatchObject({ method: 'auth', params: { resource: 'TcpServerService', args: ['tok'] } });
    expect(fake.sent.map((m) => m.method)).toContain('sceneSwitched');
  });

  it('reports a rejected token', async () => {
    const fake = fakeStreamlabs({ ...baseHandlers(), 'TcpServerService.auth': () => { throw new Error('bad token'); } });
    const client = new StreamlabsClient({ onChange: vi.fn(), onClose: vi.fn(), WebSocketImpl: fake.WebSocketImpl });
    await expect(client.connect('nope')).rejects.toThrow(/rejected the token/);
  });

  it('reads a snapshot with the live scene', async () => {
    const { client } = await connected();
    const snap = await client.readSnapshot();
    expect(snap.activeSceneId).toBe('scene-live');
    expect(snap.scenes.map((s) => s.name)).toEqual(['Live Scene', 'BRB']);
  });

  it('switches scenes, and says so when the scene is gone', async () => {
    const { client, fake } = await connected();
    await client.switchScene('scene-brb');
    expect(fake.sent.at(-1)).toMatchObject({ method: 'makeSceneActive', params: { args: ['scene-brb'] } });
    await expect(client.switchScene('deleted')).rejects.toThrow(/no longer exists/);
  });

  it('sets visibility on the item found by id', async () => {
    const { client, fake } = await connected();
    await client.setVisibility('scene-live', 'cam', false);
    expect(fake.sent.at(-1)).toMatchObject({
      method: 'setVisibility',
      params: { resource: 'SceneItem["scene-live","cam","src-cam"]', args: [false] },
    });
  });

  it('refuses folders and missing items without touching Streamlabs', async () => {
    const { client, fake } = await connected();
    const before = fake.sent.length;
    await expect(client.setVisibility('scene-live', 'folder', false)).rejects.toThrow(/Folders/);
    await expect(client.setVisibility('scene-live', 'gone', false)).rejects.toThrow(/no longer in the scene/);
    await expect(client.setVisibility('deleted', 'cam', false)).rejects.toThrow(/scene no longer exists/);
    // Only the getScene lookups went out; no setVisibility.
    expect(fake.sent.slice(before).map((m) => m.method)).toEqual(['getScene', 'getScene', 'getScene']);
  });

  it('only ever sends the methods it is built around', async () => {
    const { client, fake } = await connected();
    await client.readSnapshot();
    await client.switchScene('scene-brb');
    await client.setVisibility('scene-live', 'cam', true);
    const methods = new Set(fake.sent.map((m) => m.method));
    const allowed = new Set([
      'auth', 'getScenes', 'activeScene', 'getScene', 'makeSceneActive', 'setVisibility',
      'sceneSwitched', 'sceneAdded', 'sceneRemoved', 'itemAdded', 'itemRemoved', 'itemUpdated', 'sourceUpdated',
    ]);
    for (const m of methods) expect(allowed).toContain(m);
  });

  describe('media sources', () => {
    const folder = 'D:\\Stream\\Broadside media';
    const id = '77777777-7777-4777-8777-777777777777';
    const legacyUrlPrefix = 'https://broadside.test/sc/';
    const allowed = { folder, legacyUrlPrefix };
    const placement = { position: { x: 10, y: 20 }, scale: { x: 0.5, y: 0.5 } };

    /** Handlers where `media` is an existing media source with these
     *  settings, and the editor command adds a node with `name`. */
    const handlersFor = (settings: Record<string, unknown>, name = 'Broadside · Fog (ab12)') => {
      const scene: RawScene = {
        ...live,
        nodes: [
          ...(live.nodes ?? []),
          { id: 'media', name: 'Broadside · Fog', sceneNodeType: 'item', visible: true, sourceId: 'src-media' },
        ],
      };
      return {
        ...baseHandlers(),
        'ScenesService.getScene': ([sid]: unknown[]) => (sid === live.id ? scene : null),
        'Source["src-media"].getSettings': () => settings,
        'Source["src-cam"].getSettings': () => ({}),
        'EditorCommandsService.executeCommand': ([command]: unknown[]) => {
          if (command === 'CreateNewItemCommand') {
            scene.nodes = [...(scene.nodes ?? []), { id: 'new', name, sceneNodeType: 'item', visible: true, sourceId: 'src-new' }];
          }
          return true;
        },
        'Scene["scene-live"].createAndAddSource': () => ({ id: 'new', sourceId: 'src-new' }),
        'SceneItem.*': () => true,
      };
    };
    const newItem = 'SceneItem["scene-live","new","src-new"]';

    it("adds an image as an image source on its file, through the editor's own command, hidden and placed", async () => {
      const { client, fake } = await connected(handlersFor({}));
      await client.addMediaSource('scene-live', 'Broadside · Fog (ab12)', folder, {
        kind: 'image',
        file: `${id}.png`,
        loop: false,
        placement,
      });
      const create = fake.sent.find((m) => m.method === 'executeCommand')!;
      expect(create.params.args).toEqual([
        'CreateNewItemCommand',
        'scene-live',
        'Broadside · Fog (ab12)',
        'image_source',
        { file: `${folder}\\${id}.png`, unload: true },
        { sourceAddOptions: {}, display: 'horizontal' },
      ]);
      const item = fake.sent.filter((m) => m.params.resource === newItem);
      expect(item.map((m) => [m.method, m.params.args])).toEqual([
        ['setVisibility', [false]],
        ['setTransform', [placement]],
      ]);
      expect(fake.sent.map((m) => m.method)).not.toContain('createAndAddSource');
      // An image has no sound to monitor.
      expect(fake.sent.filter((m) => m.method === 'executeCommand')).toHaveLength(1);
    });

    it('adds a video as a local media source, with its sound monitored', async () => {
      const { client, fake } = await connected(handlersFor({}, 'Broadside · Clip (ab12)'));
      await client.addMediaSource('scene-live', 'Broadside · Clip (ab12)', `${folder}\\`, {
        kind: 'video',
        file: `${id}.mov`,
        loop: true,
        placement,
      });
      const [create, audio] = fake.sent.filter((m) => m.method === 'executeCommand');
      expect(create.params.args[3]).toBe('ffmpeg_source');
      expect(create.params.args[4]).toEqual({
        is_local_file: true,
        local_file: `${folder}\\${id}.mov`,
        looping: true,
        restart_on_activate: true,
        close_when_inactive: true,
        clear_on_media_end: true,
      });
      expect(fake.sent.filter((m) => m.params.resource === newItem).map((m) => m.method)).toEqual([
        'setVisibility',
        'setTransform',
      ]);
      expect(audio.params.args).toEqual(['SetAudioSettingsCommand', 'src-new', { monitoringType: 2 }]);
    });

    it("falls back to the scene's createAndAddSource when the editor command isn't there", async () => {
      const handlers = {
        ...handlersFor({}),
        'EditorCommandsService.executeCommand': () => {
          throw new Error('no such service');
        },
      };
      const { client, fake } = await connected(handlers);
      await client.addMediaSource('scene-live', 'Broadside · Fog (ab12)', folder, {
        kind: 'image',
        file: `${id}.png`,
        loop: false,
        placement,
      });
      const create = fake.sent.find((m) => m.method === 'createAndAddSource')!;
      expect(create.params.resource).toBe('Scene["scene-live"]');
      expect(create.params.args).toEqual(['Broadside · Fog (ab12)', 'image_source', { file: `${folder}\\${id}.png`, unload: true }]);
    });

    it("won't add a file that isn't an upload in the folder", async () => {
      const { client, fake } = await connected(handlersFor({}));
      for (const file of ['..\\..\\Windows\\win.ini', 'notes.txt', `sub\\${id}.png`]) {
        await expect(
          client.addMediaSource('scene-live', 'Broadside · X', folder, { kind: 'image', file, loop: false, placement }),
        ).rejects.toThrow(/media folder/);
      }
      expect(fake.sent.map((m) => m.method)).not.toContain('executeCommand');
    });

    it.each([
      ['an image source on a file in the folder', { file: `${folder}\\${id}.png` }],
      ['a media source on a file in the folder, written differently', { local_file: `d:/stream/broadside media/${id}.MOV` }],
      ['an old one on the media page', { url: `${legacyUrlPrefix}abc?k=1` }],
      ['an old one on the media file URL', { input: `${legacyUrlPrefix}abc/file?k=1` }],
    ])('removes %s', async (_, settings) => {
      const { client, fake } = await connected(handlersFor(settings));
      await client.removeMediaSource('scene-live', 'media', allowed);
      expect(fake.sent.at(-1)).toMatchObject({ method: 'remove', params: { resource: 'SceneItem["scene-live","media","src-media"]' } });
    });

    it.each([
      ['a file elsewhere', { local_file: `D:\\Videos\\${id}.mp4` }],
      ['a file in a folder inside it', { file: `${folder}\\old\\${id}.png` }],
      ['a file not named like an upload', { file: `${folder}\\intro.mp4` }],
      ['a web page', { url: 'https://elsewhere.test/sc/abc' }],
    ])('refuses to remove %s, whatever it is called', async (_, settings) => {
      const { client, fake } = await connected(handlersFor(settings));
      await expect(client.removeMediaSource('scene-live', 'media', allowed)).rejects.toThrow(/Only added media/);
      expect(fake.sent.map((m) => m.method)).not.toContain('remove');
    });

    it('refuses sources that are not media, and folders', async () => {
      const { client, fake } = await connected(handlersFor({ file: `${folder}\\${id}.png` }));
      await expect(client.removeMediaSource('scene-live', 'cam', allowed)).rejects.toThrow(/Only added media/);
      await expect(client.removeMediaSource('scene-live', 'folder', allowed)).rejects.toThrow(/Only added media/);
      expect(fake.sent.map((m) => m.method)).not.toContain('remove');
    });

    it('with no folder set, removes only the old web-based ones', async () => {
      const { client } = await connected(handlersFor({ file: `${folder}\\${id}.png` }));
      await expect(
        client.removeMediaSource('scene-live', 'media', { folder: null, legacyUrlPrefix }),
      ).rejects.toThrow(/Only added media/);
    });
  });

  it('passes change events on, and reports an unexpected drop', async () => {
    const { fake, onChange, onClose } = await connected();
    fake.emit();
    expect(onChange).toHaveBeenCalledTimes(1);
    fake.drop();
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('does not report its own close as a drop', async () => {
    const { client, onClose } = await connected();
    client.close();
    expect(onClose).not.toHaveBeenCalled();
  });
});
