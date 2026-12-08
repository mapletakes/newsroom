import { beforeEach, describe, expect, it, vi } from 'vitest';

const state = vi.hoisted(() => ({
  stream: null as Record<string, unknown> | null,
  mod: null as Record<string, unknown> | null,
}));

vi.mock('./supabase', () => ({
  supabaseAdmin: () => ({
    from: (table: string) => {
      const chain: Record<string, unknown> = {};
      chain.select = () => chain;
      chain.eq = () => chain;
      chain.maybeSingle = async () => ({ data: table === 'streams' ? state.stream : state.mod });
      return chain;
    },
  }),
}));

import {
  MAX_ITEMS_PER_SCENE,
  MAX_NAME_LENGTH,
  MAX_SCENES,
  RELAY_OFFLINE_MS,
  accessAllows,
  getStreamControlAccess,
  isRelayOnline,
  parseCommand,
  mediaPlacement,
  parsePanelCommand,
  parseRuleInput,
  parseSnapshot,
} from './stream-control';
import type { Session } from './session';
import { mediaMimeOf } from './stream-control-shared';

const item = (id: string, extra: Record<string, unknown> = {}) => ({
  id,
  name: `Item ${id}`,
  type: 'item',
  visible: true,
  parentId: null,
  ...extra,
});
const scene = (id: string, items: unknown[] = []) => ({ id, name: `Scene ${id}`, items });

describe('parseSnapshot', () => {
  it('accepts a well-formed snapshot and drops unknown fields', () => {
    const out = parseSnapshot({
      activeSceneId: 's1',
      extra: 'x',
      scenes: [scene('s1', [item('a', { resourceId: 'secret' }), item('f', { type: 'folder' }), item('b', { parentId: 'f', visible: false })])],
    });
    expect(out).toEqual({
      activeSceneId: 's1',
      scenes: [
        {
          id: 's1',
          name: 'Scene s1',
          items: [
            { id: 'a', name: 'Item a', type: 'item', visible: true, parentId: null },
            { id: 'f', name: 'Item f', type: 'folder', visible: true, parentId: null },
            { id: 'b', name: 'Item b', type: 'item', visible: false, parentId: 'f' },
          ],
        },
      ],
    });
  });

  it('keeps duplicate item names apart by id', () => {
    const out = parseSnapshot({ activeSceneId: 's1', scenes: [scene('s1', [item('a', { name: 'Social Media' }), item('b', { name: 'Social Media' })])] });
    expect(out?.scenes[0].items.map((i) => i.id)).toEqual(['a', 'b']);
  });

  it('drops repeated scene and item ids, keeping the first', () => {
    const out = parseSnapshot({
      activeSceneId: 's1',
      scenes: [scene('s1', [item('a'), item('a', { name: 'again' })]), scene('s2'), { ...scene('s1'), name: 'dup' }],
    });
    expect(out?.scenes.map((s) => s.name)).toEqual(['Scene s1', 'Scene s2']);
    expect(out?.scenes[0].items.map((i) => i.name)).toEqual(['Item a']);
  });

  it('allows no active scene', () => {
    expect(parseSnapshot({ scenes: [] })).toEqual({ activeSceneId: null, scenes: [] });
  });

  it('truncates long names', () => {
    const out = parseSnapshot({ activeSceneId: null, scenes: [scene('s1', [item('a', { name: 'x'.repeat(MAX_NAME_LENGTH + 50) })])] });
    expect(out?.scenes[0].items[0].name).toHaveLength(MAX_NAME_LENGTH);
  });

  it.each([
    ['not an object', 'nope'],
    ['scenes missing', { activeSceneId: 's1' }],
    ['bad active id', { activeSceneId: 5, scenes: [] }],
    ['scene without id', { scenes: [{ name: 'x', items: [] }] }],
    ['item with unknown type', { scenes: [scene('s1', [item('a', { type: 'filter' })])] }],
    ['item visible not boolean', { scenes: [scene('s1', [item('a', { visible: 'yes' })])] }],
    ['item without id', { scenes: [scene('s1', [item('', {})])] }],
    ['too many scenes', { scenes: Array.from({ length: MAX_SCENES + 1 }, (_, i) => scene(`s${i}`)) }],
    ['too many items', { scenes: [scene('s1', Array.from({ length: MAX_ITEMS_PER_SCENE + 1 }, (_, i) => item(`i${i}`)))] }],
  ])('rejects %s', (_label, raw) => {
    expect(parseSnapshot(raw)).toBeNull();
  });
});

describe('parseCommand', () => {
  it('accepts a scene switch', () => {
    expect(parseCommand({ kind: 'switch_scene', args: { sceneId: 's1', extra: 1 } })).toEqual({
      kind: 'switch_scene',
      args: { sceneId: 's1' },
    });
  });

  it('accepts a visibility change', () => {
    expect(parseCommand({ kind: 'set_visibility', args: { sceneId: 's1', itemId: 'a', visible: false } })).toEqual({
      kind: 'set_visibility',
      args: { sceneId: 's1', itemId: 'a', visible: false },
    });
  });

  it.each([
    ['delete', { kind: 'remove_scene', args: { sceneId: 's1' } }],
    ['no args', { kind: 'switch_scene' }],
    ['visibility without boolean', { kind: 'set_visibility', args: { sceneId: 's1', itemId: 'a', visible: 'false' } }],
    ['visibility without item', { kind: 'set_visibility', args: { sceneId: 's1', visible: true } }],
    ['null', null],
  ])('rejects %s', (_label, raw) => {
    expect(parseCommand(raw)).toBeNull();
  });
});

describe('isRelayOnline', () => {
  const now = Date.parse('2026-11-26T20:00:00Z');
  it('is online inside the window', () => {
    expect(isRelayOnline(new Date(now - RELAY_OFFLINE_MS + 1000).toISOString(), now)).toBe(true);
  });
  it('is offline outside it, or with no heartbeat', () => {
    expect(isRelayOnline(new Date(now - RELAY_OFFLINE_MS - 1).toISOString(), now)).toBe(false);
    expect(isRelayOnline(null, now)).toBe(false);
    expect(isRelayOnline('garbage', now)).toBe(false);
  });
});

describe('getStreamControlAccess', () => {
  const streamer = { streamId: 'st', role: 'streamer', twitchUserId: '100' } as Session;
  const mod = { streamId: 'st', role: 'mod', twitchUserId: '200' } as Session;

  beforeEach(() => {
    vi.clearAllMocks();
    state.stream = { stream_control_enabled: true, twitch_user_id: '100' };
    state.mod = { can_switch_scenes: true, can_toggle_sources: false };
  });

  it('gives nobody anything with the module off', async () => {
    state.stream = { stream_control_enabled: false, twitch_user_id: '100' };
    expect(await getStreamControlAccess(streamer)).toMatchObject({ enabled: false, canRunRelay: false, canSwitchScenes: false });
    expect(await getStreamControlAccess(mod)).toMatchObject({ enabled: false, canSwitchScenes: false });
  });

  it('gives the streamer everything, including the relay', async () => {
    expect(await getStreamControlAccess(streamer)).toEqual({
      enabled: true,
      canSwitchScenes: true,
      canToggleSources: true,
      canManageRules: true,
      canRunRelay: true,
    });
  });

  it('gives a current mod exactly their grants, never the relay', async () => {
    expect(await getStreamControlAccess(mod)).toEqual({
      enabled: true,
      canSwitchScenes: true,
      canToggleSources: false,
      canManageRules: false,
      canRunRelay: false,
    });
  });

  it('gives a mod with no grants nothing', async () => {
    state.mod = { can_switch_scenes: false, can_toggle_sources: false };
    expect(await getStreamControlAccess(mod)).toMatchObject({ enabled: true, canSwitchScenes: false, canToggleSources: false });
  });

  it('gives a mod with no row nothing', async () => {
    state.mod = null;
    expect(await getStreamControlAccess(mod)).toMatchObject({ canSwitchScenes: false, canToggleSources: false });
  });

  it('denies a mod session with no Twitch identity', async () => {
    expect(await getStreamControlAccess({ ...mod, twitchUserId: undefined })).toMatchObject({ canSwitchScenes: false });
  });
});

describe('accessAllows', () => {
  const access = { enabled: true, canSwitchScenes: true, canToggleSources: false, canManageRules: false, canRunRelay: false };
  it('maps each command kind to its grant', () => {
    expect(accessAllows(access, 'switch_scene')).toBe(true);
    expect(accessAllows(access, 'set_visibility')).toBe(false);
  });
});

describe('parsePanelCommand', () => {
  const mediaId = '66666666-6666-4666-8666-666666666666';

  it('keeps only the fields a person may set on add_media', () => {
    expect(
      parsePanelCommand({ kind: 'add_media', args: { sceneId: 's', mediaId, position: 'full', key: 'x', url: 'y' } }),
    ).toEqual({ kind: 'add_media', args: { sceneId: 's', mediaId, position: 'full', loop: false } });
  });

  it.each([
    ['a non-uuid media id', { kind: 'add_media', args: { sceneId: 's', mediaId: 'abc', position: 'full' } }],
    ['an unknown position', { kind: 'add_media', args: { sceneId: 's', mediaId, position: 'side' } }],
    ['remove without an item', { kind: 'remove_media', args: { sceneId: 's' } }],
  ])('rejects %s', (_, raw) => {
    expect(parsePanelCommand(raw)).toBeNull();
  });

  it('keeps media out of hype train rules', () => {
    expect(
      parseRuleInput({ trigger: 'level', level: 5, command: { kind: 'add_media', args: { sceneId: 's', mediaId, position: 'full' } } }),
    ).toBeNull();
  });
});

describe('mediaPlacement', () => {
  it('fills the canvas with a 1080p video at full screen', () => {
    expect(mediaPlacement('full', 1920, 1080)).toEqual({ position: { x: 0, y: 0 }, scale: { x: 1, y: 1 } });
  });

  it('fits a 720p video in the bottom-right box, against the corner', () => {
    // Box: 614.4 × 345.6 at (1248, 691.2). 1280×720 scales by 0.48 to fill it.
    expect(mediaPlacement('bottom-right', 1280, 720)).toEqual({ position: { x: 1248, y: 691.2 }, scale: { x: 0.48, y: 0.48 } });
  });

  it('keeps a portrait video’s shape, centred in its box', () => {
    // Centre box: 1152 × 648 at (384, 216). A 1080×1920 phone clip is limited
    // by height: scale 0.3375, 364.5 wide, centred.
    const { position, scale } = mediaPlacement('center', 1080, 1920);
    expect(scale.x).toBe(0.338);
    expect(position.y).toBe(216);
    expect(position.x).toBeCloseTo(384 + (1152 - 364.5) / 2, 0);
  });

  it('treats an unknown size as 1080p', () => {
    expect(mediaPlacement('full', null, null)).toEqual(mediaPlacement('full', 1920, 1080));
  });
});

describe('mediaMimeOf', () => {
  it("takes the browser's type when it's one we accept", () => {
    expect(mediaMimeOf({ type: 'video/quicktime', name: 'clip.mov' })).toBe('video/quicktime');
    expect(mediaMimeOf({ type: 'image/png', name: 'a.png' })).toBe('image/png');
  });

  it("works it out from the extension when the browser doesn't know", () => {
    expect(mediaMimeOf({ type: '', name: 'Clip.MOV' })).toBe('video/quicktime');
    expect(mediaMimeOf({ type: '', name: 'photo.jpeg' })).toBe('image/jpeg');
  });

  it('refuses anything else', () => {
    expect(mediaMimeOf({ type: 'video/x-msvideo', name: 'old.mov' })).toBeNull();
    expect(mediaMimeOf({ type: '', name: 'notes.txt' })).toBeNull();
    expect(mediaMimeOf({ type: '', name: 'noextension' })).toBeNull();
  });
});
