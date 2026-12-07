// Browser-side client for the Streamlabs Desktop remote-control API, used only
// by the stream-control relay page on the streamer's own PC.
//
// The token this connects with can do anything to the stream, going live and
// deleting scenes included. This class is the line that keeps mods away from
// all of that: it reads scenes, and its only write methods are switchScene,
// setVisibility, addMediaSource (a browser source or media source showing a
// Broadside media URL) and removeMediaSource (only sources showing one).
// addMediaSource is also the one place that calls something undocumented: the
// editor's own "new source" command (see there). Nothing here sends a
// Streamlabs method name chosen by anyone but this file — keep it that way. A generic "call any
// method" escape hatch would turn a mod's panel into full control of the
// streamer's broadcast.

import type { ControlItem, ControlSnapshot } from './stream-control-shared';

export const STREAMLABS_URL = 'ws://127.0.0.1:59650/api/websocket';
const CALL_TIMEOUT_MS = 5000;

/** The parts of a Streamlabs scene node this file reads. */
export type RawNode = {
  id: string;
  name?: string;
  sceneNodeType?: string;
  visible?: boolean;
  parentId?: string | null;
  sourceId?: string;
  resourceId?: string;
};
export type RawScene = { id: string; name?: string; nodes?: RawNode[]; resourceId?: string };

/** The browser source a media page is drawn in: a 1920×1080 canvas, left at
 *  Streamlabs' default placement (top-left, scale 1). Resizing it straight
 *  after creating it (stretchToScreen) left it drawing nothing in practice,
 *  most likely because Streamlabs doesn't know a new browser source's size
 *  yet at that point. */
export const MEDIA_SOURCE_SIZE = { width: 1920, height: 1080 };

/** OBS's monitoring type for "Monitor and Output" (0 is off, 1 monitor only). */
const MONITOR_AND_OUTPUT = 2;

/** Turns Streamlabs' scene models into the snapshot broadside stores. */
export function toSnapshot(scenes: RawScene[], activeSceneId: string | null): ControlSnapshot {
  return {
    activeSceneId,
    scenes: scenes.map((s) => ({
      id: s.id,
      name: s.name ?? '',
      items: (s.nodes ?? []).map(
        (n): ControlItem => ({
          id: n.id,
          name: n.name ?? '',
          type: n.sceneNodeType === 'folder' ? 'folder' : 'item',
          visible: n.visible !== false,
          parentId: n.parentId || null,
        }),
      ),
    })),
  };
}

/** The resource a scene item's methods are called on. Streamlabs includes it
 *  on the node; older versions didn't, and it can be built from the ids. */
export function itemResource(sceneId: string, node: RawNode): string {
  return node.resourceId || `SceneItem${JSON.stringify([sceneId, node.id, node.sourceId ?? ''])}`;
}

// Everything Streamlabs announces that can change what mods see. Any of them
// just triggers a fresh read; the event payloads themselves aren't used.
const SUBSCRIPTIONS: [resource: string, event: string][] = [
  ['ScenesService', 'sceneSwitched'],
  ['ScenesService', 'sceneAdded'],
  ['ScenesService', 'sceneRemoved'],
  ['ScenesService', 'itemAdded'],
  ['ScenesService', 'itemRemoved'],
  ['ScenesService', 'itemUpdated'],
  ['SourcesService', 'sourceUpdated'],
];

/** `unreachable`: nothing answered at 127.0.0.1:59650 (Streamlabs closed,
 *  Remote Control off, or the browser refused). `auth`: Streamlabs answered
 *  and refused the token, so retrying with the same one is pointless. */
export class StreamlabsError extends Error {
  constructor(
    message: string,
    readonly code: 'unreachable' | 'auth' | 'other' = 'other',
  ) {
    super(message);
  }
}

type Options = {
  /** Something in Streamlabs changed. */
  onChange: () => void;
  /** The connection ended, for whatever reason. Not called after close(). */
  onClose: () => void;
  url?: string;
  /** For tests. */
  WebSocketImpl?: typeof WebSocket;
};

export class StreamlabsClient {
  private ws: WebSocket | null = null;
  private nextId = 1;
  private pending = new Map<number, { resolve: (v: unknown) => void; reject: (e: Error) => void; timer: ReturnType<typeof setTimeout> }>();
  private closedByUs = false;

  constructor(private opts: Options) {}

  /** Opens the socket, signs in with the token, and subscribes to changes.
   *  Rejects with a StreamlabsError saying what went wrong. */
  async connect(token: string): Promise<void> {
    const Impl = this.opts.WebSocketImpl ?? WebSocket;
    await new Promise<void>((resolve, reject) => {
      let ws: WebSocket;
      try {
        ws = new Impl(this.opts.url ?? STREAMLABS_URL);
      } catch {
        reject(new StreamlabsError('This browser blocked the connection to Streamlabs.', 'unreachable'));
        return;
      }
      this.ws = ws;
      let opened = false;
      ws.onopen = () => {
        opened = true;
        resolve();
      };
      ws.onerror = () => {
        if (!opened) {
          reject(
            new StreamlabsError(
              'Could not reach Streamlabs. Check it is running with Remote Control turned on, and that this browser allowed access to your local network.',
              'unreachable',
            ),
          );
        }
      };
      ws.onclose = () => {
        this.failPending(new StreamlabsError('Streamlabs connection closed.'));
        if (opened && !this.closedByUs) this.opts.onClose();
      };
      ws.onmessage = (e) => this.handleMessage(e.data);
    });

    try {
      await this.call('TcpServerService', 'auth', [token]);
    } catch {
      this.close();
      throw new StreamlabsError('Streamlabs rejected the token. Copy it again from Settings → Remote Control.', 'auth');
    }
    // Change events are a nicety: the relay still works, just with a staler
    // scene list, if a Streamlabs version doesn't offer one of them.
    await Promise.all(SUBSCRIPTIONS.map(([resource, event]) => this.call(resource, event).catch(() => null)));
  }

  close(): void {
    this.closedByUs = true;
    this.ws?.close();
    this.ws = null;
    this.failPending(new StreamlabsError('Disconnected.'));
  }

  /** Every scene and what's in it, plus which one is live. */
  async readSnapshot(): Promise<ControlSnapshot> {
    const scenes = (await this.call('ScenesService', 'getScenes')) as RawScene[];
    const active = (await this.call('ScenesService', 'activeScene')) as RawScene | null;
    return toSnapshot(scenes ?? [], active?.id ?? null);
  }

  /** Write action 1 of 2. */
  async switchScene(sceneId: string): Promise<void> {
    const ok = await this.call('ScenesService', 'makeSceneActive', [sceneId]);
    if (ok === false) throw new StreamlabsError('That scene no longer exists.');
  }

  /** Write action 2 of 2. Looks the item up fresh by id, so it acts on what is
   *  in Streamlabs now, not on what a panel showed a few seconds ago, and
   *  refuses folders. */
  async setVisibility(sceneId: string, itemId: string, visible: boolean): Promise<void> {
    const scene = (await this.call('ScenesService', 'getScene', [sceneId])) as RawScene | null;
    if (!scene) throw new StreamlabsError('That scene no longer exists.');
    const node = (scene.nodes ?? []).find((n) => n.id === itemId);
    if (!node) throw new StreamlabsError('That source is no longer in the scene.');
    if (node.sceneNodeType === 'folder') throw new StreamlabsError('Folders cannot be shown or hidden.');
    await this.call(itemResource(sceneId, node), 'setVisibility', [visible]);
  }

  /** Write action 3 of 4. Adds a source showing a Broadside media URL, which
   *  the relay built from its own origin. Either way it's silent and stopped
   *  while hidden, and starts over each time it's shown.
   *   - An image: a browser source on the media page, which lays it out.
   *   - A video: a native media source, since Streamlabs' browser can't
   *     decode every video (an HEVC phone clip played sound but no picture).
   *     Its sound goes to the mixer like any media source. Placed with an
   *     explicit transform worked out by the relay.
   *
   *  How it's created matters. A source made with the documented
   *  Scene.createAndAddSource played its sound but drew nothing, with or
   *  without Dual Output, while a hand-made source with the same URL drew
   *  fine. So this first uses the command Streamlabs' own Add Source window
   *  runs (EditorCommandsService "CreateNewItemCommand"), which the remote API
   *  reaches through an undocumented pass-through to its internal services.
   *  If a Streamlabs version doesn't have it, it falls back to the documented
   *  call.
   *
   *  The new source starts hidden, and a video's sound is set to play both
   *  on stream and through the streamer's monitoring. */
  async addMediaSource(
    sceneId: string,
    name: string,
    media:
      | { kind: 'image'; url: string }
      | { kind: 'video'; url: string; loop: boolean; placement: { position: { x: number; y: number }; scale: { x: number; y: number } } },
  ): Promise<void> {
    const scene = (await this.call('ScenesService', 'getScene', [sceneId])) as RawScene | null;
    if (!scene) throw new StreamlabsError('That scene no longer exists.');

    const [type, settings] =
      media.kind === 'image'
        ? [
            'browser_source',
            {
              url: media.url,
              width: MEDIA_SOURCE_SIZE.width,
              height: MEDIA_SOURCE_SIZE.height,
              reroute_audio: true,
              shutdown: true,
              restart_when_active: true,
            },
          ]
        : [
            'ffmpeg_source',
            {
              is_local_file: false,
              input: media.url,
              looping: media.loop,
              restart_on_activate: true,
              close_when_inactive: true,
              clear_on_media_end: true,
            },
          ];

    let created = true;
    await this.call('EditorCommandsService', 'executeCommand', [
      'CreateNewItemCommand',
      sceneId,
      name,
      type,
      settings,
      { sourceAddOptions: {}, display: 'horizontal' },
    ]).catch(() => {
      created = false;
    });
    if (!created) {
      await this.call(scene.resourceId || `Scene${JSON.stringify([sceneId])}`, 'createAndAddSource', [name, type, settings]);
    }

    // Found by name, which the relay made unique: the editor command's
    // return value isn't something the remote API can send back.
    const after = (await this.call('ScenesService', 'getScene', [sceneId]).catch(() => null)) as RawScene | null;
    const node = after?.nodes?.find((n) => n.name === name && n.sceneNodeType !== 'folder');
    if (!node) return;
    const resource = itemResource(sceneId, node);
    // New sources start hidden, so adding one never puts it on stream: it's
    // shown with the item controls like anything else. Streamlabs has no way
    // to create one hidden, so it's hidden straight away.
    await this.call(resource, 'setVisibility', [false]).catch(() => null);
    // Best effort: if the transform doesn't take, the video still plays, at
    // its own size from the top-left corner.
    if (media.kind !== 'video') return;
    await this.call(resource, 'setTransform', [media.placement]).catch(() => null);
    // A new media source's audio monitoring is off: it goes to the stream but
    // the streamer can't hear it. Set it to "Monitor and Output" with the
    // command Streamlabs' Advanced Audio Properties window runs.
    if (node.sourceId) {
      await this.call('EditorCommandsService', 'executeCommand', [
        'SetAudioSettingsCommand',
        node.sourceId,
        { monitoringType: MONITOR_AND_OUTPUT },
      ]).catch(() => null);
    }
  }

  /** Write action 4 of 4. Removes a source from a scene, but only one whose
   *  URL starts with `allowedUrlPrefix` (Broadside's media URLs): the
   *  name is never trusted, so nothing a person built in Streamlabs can be
   *  removed through this. */
  async removeMediaSource(sceneId: string, itemId: string, allowedUrlPrefix: string): Promise<void> {
    const scene = (await this.call('ScenesService', 'getScene', [sceneId])) as RawScene | null;
    if (!scene) throw new StreamlabsError('That scene no longer exists.');
    const node = (scene.nodes ?? []).find((n) => n.id === itemId);
    if (!node) throw new StreamlabsError('That source is no longer in the scene.');
    if (node.sceneNodeType === 'folder' || !node.sourceId) throw new StreamlabsError('Only added media can be removed.');
    const settings = (await this.call(`Source${JSON.stringify([node.sourceId])}`, 'getSettings')) as
      | { url?: unknown; input?: unknown }
      | null;
    // A browser source keeps its address in `url`, a media source in `input`.
    const shown = typeof settings?.url === 'string' ? settings.url : settings?.input;
    if (typeof shown !== 'string' || !shown.startsWith(allowedUrlPrefix)) {
      throw new StreamlabsError('Only added media can be removed.');
    }
    await this.call(itemResource(sceneId, node), 'remove');
  }

  private call(resource: string, method: string, args: unknown[] = []): Promise<unknown> {
    const ws = this.ws;
    if (!ws || ws.readyState !== 1) return Promise.reject(new StreamlabsError('Not connected to Streamlabs.'));
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        if (this.pending.delete(id)) reject(new StreamlabsError(`Streamlabs did not answer ${method}.`));
      }, CALL_TIMEOUT_MS);
      this.pending.set(id, { resolve, reject, timer });
      ws.send(JSON.stringify({ jsonrpc: '2.0', id, method, params: { resource, args } }));
    });
  }

  private handleMessage(data: unknown): void {
    let msg: { id?: number | null; result?: { _type?: string }; error?: { message?: string } };
    try {
      msg = JSON.parse(String(data));
    } catch {
      return;
    }
    if (msg.result?._type === 'EVENT') {
      this.opts.onChange();
      return;
    }
    const p = typeof msg.id === 'number' ? this.pending.get(msg.id) : undefined;
    if (!p) return;
    this.pending.delete(msg.id as number);
    clearTimeout(p.timer);
    if (msg.error) p.reject(new StreamlabsError(msg.error.message || 'Streamlabs returned an error.'));
    else p.resolve(msg.result);
  }

  private failPending(err: Error): void {
    for (const p of this.pending.values()) {
      clearTimeout(p.timer);
      p.reject(err);
    }
    this.pending.clear();
  }
}
