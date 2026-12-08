// Stream control types, limits and validators that both the server and the
// relay page in the browser use. No server imports here: the relay bundle
// pulls this file in. Server-only access checks live in ./stream-control.ts.

// ---------------------------------------------------------------------------
// Snapshot: what the relay last saw in Streamlabs.

export type ControlItem = {
  /** Streamlabs scene node id (sceneItemId for items, the folder id for
   *  folders). Commands target this, never the name: one scene can hold two
   *  items with the same name. */
  id: string;
  name: string;
  /** 'folder' groups items in the Streamlabs UI; only 'item' can be toggled. */
  type: 'item' | 'folder';
  visible: boolean;
  /** The folder this sits in, if any. */
  parentId: string | null;
};

export type ControlScene = { id: string; name: string; items: ControlItem[] };

export type ControlSnapshot = { activeSceneId: string | null; scenes: ControlScene[] };

// Caps on what the relay may store. Generous for any real scene collection
// (the largest seen so far has 16 scenes); they exist so a broken or hostile
// client can't park megabytes of JSON on the stream row.
export const MAX_SCENES = 200;
export const MAX_ITEMS_PER_SCENE = 500;
export const MAX_NAME_LENGTH = 200;
export const MAX_ID_LENGTH = 200;

const isId = (v: unknown): v is string =>
  typeof v === 'string' && v.length > 0 && v.length <= MAX_ID_LENGTH;

const cleanName = (v: unknown): string =>
  typeof v === 'string' ? v.slice(0, MAX_NAME_LENGTH) : '';

/** Validates a snapshot from the relay, returning a clean copy (unknown fields
 *  dropped) or null if anything is malformed or over the caps. */
export function parseSnapshot(raw: unknown): ControlSnapshot | null {
  if (!raw || typeof raw !== 'object') return null;
  const r = raw as Record<string, unknown>;
  if (!Array.isArray(r.scenes) || r.scenes.length > MAX_SCENES) return null;
  const activeSceneId = r.activeSceneId === null || r.activeSceneId === undefined ? null : r.activeSceneId;
  if (activeSceneId !== null && !isId(activeSceneId)) return null;

  // Repeated ids are dropped, keeping the first: commands target ids, and the
  // panel keys its buttons on them, so a repeat would render twice and pile up
  // on every refetch.
  const scenes: ControlScene[] = [];
  const sceneIds = new Set<string>();
  for (const s of r.scenes) {
    if (!s || typeof s !== 'object') return null;
    const scene = s as Record<string, unknown>;
    if (!isId(scene.id) || !Array.isArray(scene.items) || scene.items.length > MAX_ITEMS_PER_SCENE) return null;
    if (sceneIds.has(scene.id)) continue;
    sceneIds.add(scene.id);
    const items: ControlItem[] = [];
    const itemIds = new Set<string>();
    for (const i of scene.items) {
      if (!i || typeof i !== 'object') return null;
      const item = i as Record<string, unknown>;
      if (!isId(item.id)) return null;
      if (item.type !== 'item' && item.type !== 'folder') return null;
      if (typeof item.visible !== 'boolean') return null;
      const parentId = item.parentId === null || item.parentId === undefined ? null : item.parentId;
      if (parentId !== null && !isId(parentId)) return null;
      if (itemIds.has(item.id)) continue;
      itemIds.add(item.id);
      items.push({ id: item.id, name: cleanName(item.name), type: item.type, visible: item.visible, parentId });
    }
    scenes.push({ id: scene.id, name: cleanName(scene.name), items });
  }
  return { activeSceneId, scenes };
}

// ---------------------------------------------------------------------------
// Commands: the only two things a mod can ask the relay to do.

export type ControlCommand =
  | { kind: 'switch_scene'; args: { sceneId: string } }
  | { kind: 'set_visibility'; args: { sceneId: string; itemId: string; visible: boolean } };

/** The two scene actions. Hype train rules can only use these. */
export type SceneCommandKind = ControlCommand['kind'];

// ---------------------------------------------------------------------------
// Media: uploads shown on stream as a browser source the relay adds.

export const MEDIA_POSITIONS = ['full', 'center', 'lower-third', 'top-left', 'top-right', 'bottom-left', 'bottom-right'] as const;
export type MediaPosition = (typeof MEDIA_POSITIONS)[number];

export const MEDIA_POSITION_LABEL: Record<MediaPosition, string> = {
  full: 'Full screen',
  center: 'Centre',
  'lower-third': 'Lower third',
  'top-left': 'Top left',
  'top-right': 'Top right',
  'bottom-left': 'Bottom left',
  'bottom-right': 'Bottom right',
};

export const MAX_MEDIA_BYTES = 50 * 1024 * 1024;
export const MAX_MEDIA_PER_STREAM = 100;
export const MAX_MEDIA_NAME_LENGTH = 100;

export const MEDIA_TYPES: Record<string, { kind: 'image' | 'video'; ext: string }> = {
  'image/png': { kind: 'image', ext: 'png' },
  'image/jpeg': { kind: 'image', ext: 'jpg' },
  'image/gif': { kind: 'image', ext: 'gif' },
  'image/webp': { kind: 'image', ext: 'webp' },
  'video/mp4': { kind: 'video', ext: 'mp4' },
  'video/webm': { kind: 'video', ext: 'webm' },
  'video/quicktime': { kind: 'video', ext: 'mov' },
};

/** A file's media type: what the browser says, or from its extension when the
 *  browser says nothing (Windows often has no type registered for .mov). */
export function mediaMimeOf(file: { type: string; name: string }): string | null {
  if (MEDIA_TYPES[file.type]) return file.type;
  if (file.type) return null;
  const ext = file.name.toLowerCase().match(/\.([a-z0-9]+)$/)?.[1];
  const alias: Record<string, string> = { jpeg: 'jpg' };
  const found = Object.entries(MEDIA_TYPES).find(([, t]) => t.ext === (ext && (alias[ext] ?? ext)));
  return found ? found[0] : null;
}

/** Every source the relay adds is named with this, which is how the panel
 *  knows which sources can be removed. The relay doesn't trust the name: it
 *  checks the source's URL before removing anything. */
export const MEDIA_SOURCE_PREFIX = 'Broadside · ';
export const isMediaSourceName = (name: string) => name.startsWith(MEDIA_SOURCE_PREFIX);

/** The page a media source loads. The relay builds this itself, from its own
 *  origin, so a command can't point a source anywhere else. */
export const MEDIA_PAGE_PATH = '/sc/';

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export const isUuid = (v: unknown): v is string => typeof v === 'string' && UUID_RE.test(v);
const KEY_RE = /^[A-Za-z0-9_-]{32,64}$/;

export type MediaCommand =
  | { kind: 'add_media'; args: { sceneId: string; mediaId: string; position: MediaPosition; loop: boolean } }
  | { kind: 'remove_media'; args: { sceneId: string; itemId: string } };

/** Anything a person can ask for from the panel. */
export type PanelCommand = ControlCommand | MediaCommand;
export type ControlCommandKind = PanelCommand['kind'];

/** What an add_media command carries once the server has filled it in: the
 *  media's key and the source name. The relay checks every part of this
 *  before it builds the URL. */
export type StoredAddMediaArgs = {
  sceneId: string;
  mediaId: string;
  position: MediaPosition;
  loop: boolean;
  key: string;
  name: string;
  /** Images show through the media page in a browser source; videos play in
   *  a native media source (Streamlabs' browser can't decode every video). */
  kind: 'image' | 'video';
  /** Pixel size, when the uploader's browser could read it. */
  width: number | null;
  height: number | null;
};

const isDimension = (v: unknown): v is number => typeof v === 'number' && Number.isInteger(v) && v >= 1 && v <= 16384;

export function parseStoredAddMediaArgs(raw: unknown): StoredAddMediaArgs | null {
  if (!raw || typeof raw !== 'object') return null;
  const a = raw as Record<string, unknown>;
  if (!isId(a.sceneId) || !isUuid(a.mediaId) || typeof a.loop !== 'boolean') return null;
  if (!(MEDIA_POSITIONS as readonly unknown[]).includes(a.position)) return null;
  if (typeof a.key !== 'string' || !KEY_RE.test(a.key)) return null;
  if (typeof a.name !== 'string' || !isMediaSourceName(a.name) || a.name.length > MAX_NAME_LENGTH) return null;
  if (a.kind !== 'image' && a.kind !== 'video') return null;
  const width = a.width === null || a.width === undefined ? null : a.width;
  const height = a.height === null || a.height === undefined ? null : a.height;
  if ((width !== null && !isDimension(width)) || (height !== null && !isDimension(height))) return null;
  return {
    kind: a.kind,
    width,
    height,
    sceneId: a.sceneId,
    mediaId: a.mediaId,
    position: a.position as MediaPosition,
    loop: a.loop,
    key: a.key,
    name: a.name,
  };
}

/** The URL a media source loads, on `origin`. */
export function mediaPageUrl(origin: string, args: Pick<StoredAddMediaArgs, 'mediaId' | 'key' | 'position' | 'loop'>): string {
  const u = new URL(`${MEDIA_PAGE_PATH}${args.mediaId}`, origin);
  u.searchParams.set('k', args.key);
  u.searchParams.set('p', args.position);
  if (args.loop) u.searchParams.set('loop', '1');
  return u.toString();
}

/** Where a video's media source is fetched from: a redirect to a fresh signed
 *  Storage URL, so the source keeps working after any one signed URL expires. */
export function mediaFileUrl(origin: string, args: Pick<StoredAddMediaArgs, 'mediaId' | 'key'>): string {
  const u = new URL(`${MEDIA_PAGE_PATH}${args.mediaId}/file`, origin);
  u.searchParams.set('k', args.key);
  return u.toString();
}

/** The canvas media is laid out on. */
export const MEDIA_CANVAS = { width: 1920, height: 1080 };

/** Each position's box on the canvas, as fractions. The media page's CSS uses
 *  the same boxes, so an image and a video at one position line up. */
export const MEDIA_BOXES: Record<
  MediaPosition,
  { x: number; y: number; w: number; h: number; alignX: 'left' | 'center' | 'right'; alignY: 'top' | 'center' | 'bottom' }
> = {
  full: { x: 0, y: 0, w: 1, h: 1, alignX: 'center', alignY: 'center' },
  center: { x: 0.2, y: 0.2, w: 0.6, h: 0.6, alignX: 'center', alignY: 'center' },
  'lower-third': { x: 0.15, y: 0.68, w: 0.7, h: 0.28, alignX: 'center', alignY: 'bottom' },
  'top-left': { x: 0.03, y: 0.04, w: 0.32, h: 0.32, alignX: 'left', alignY: 'top' },
  'top-right': { x: 0.65, y: 0.04, w: 0.32, h: 0.32, alignX: 'right', alignY: 'top' },
  'bottom-left': { x: 0.03, y: 0.64, w: 0.32, h: 0.32, alignX: 'left', alignY: 'bottom' },
  'bottom-right': { x: 0.65, y: 0.64, w: 0.32, h: 0.32, alignX: 'right', alignY: 'bottom' },
};

/** The transform that fits media of this size into its position's box,
 *  keeping its shape, on a 1920×1080 canvas. Unknown sizes count as 1080p. */
export function mediaPlacement(
  position: MediaPosition,
  width: number | null,
  height: number | null,
): { position: { x: number; y: number }; scale: { x: number; y: number } } {
  const w = width ?? MEDIA_CANVAS.width;
  const h = height ?? MEDIA_CANVAS.height;
  const box = MEDIA_BOXES[position];
  const bx = box.x * MEDIA_CANVAS.width;
  const by = box.y * MEDIA_CANVAS.height;
  const bw = box.w * MEDIA_CANVAS.width;
  const bh = box.h * MEDIA_CANVAS.height;
  const scale = Math.min(bw / w, bh / h);
  const dw = w * scale;
  const dh = h * scale;
  const x = box.alignX === 'left' ? bx : box.alignX === 'right' ? bx + bw - dw : bx + (bw - dw) / 2;
  const y = box.alignY === 'top' ? by : box.alignY === 'bottom' ? by + bh - dh : by + (bh - dh) / 2;
  const round = (n: number) => Math.round(n * 1000) / 1000;
  return { position: { x: round(x), y: round(y) }, scale: { x: round(scale), y: round(scale) } };
}

/** Validates any panel request: the two scene actions, or the two media ones. */
export function parsePanelCommand(raw: unknown): PanelCommand | null {
  const scene = parseCommand(raw);
  if (scene) return scene;
  if (!raw || typeof raw !== 'object') return null;
  const r = raw as Record<string, unknown>;
  const args = r.args && typeof r.args === 'object' ? (r.args as Record<string, unknown>) : null;
  if (!args) return null;
  if (r.kind === 'add_media') {
    if (!isId(args.sceneId) || !isUuid(args.mediaId)) return null;
    if (!(MEDIA_POSITIONS as readonly unknown[]).includes(args.position)) return null;
    const loop = args.loop === undefined ? false : args.loop;
    if (typeof loop !== 'boolean') return null;
    return {
      kind: 'add_media',
      args: { sceneId: args.sceneId, mediaId: args.mediaId, position: args.position as MediaPosition, loop },
    };
  }
  if (r.kind === 'remove_media') {
    if (!isId(args.sceneId) || !isId(args.itemId)) return null;
    return { kind: 'remove_media', args: { sceneId: args.sceneId, itemId: args.itemId } };
  }
  return null;
}

/** A media upload as the panel lists it. */
export type ControlMedia = {
  id: string;
  name: string;
  kind: 'image' | 'video';
  bytes: number | null;
  uploadedBy: string;
  createdAt: string;
};

/** Validates a command request. Anything but these two exact shapes is
 *  rejected — the relay only knows these two verbs, but refusing here too
 *  keeps junk out of the record. */
export function parseCommand(raw: unknown): ControlCommand | null {
  if (!raw || typeof raw !== 'object') return null;
  const r = raw as Record<string, unknown>;
  const args = r.args && typeof r.args === 'object' ? (r.args as Record<string, unknown>) : null;
  if (!args) return null;
  if (r.kind === 'switch_scene') {
    if (!isId(args.sceneId)) return null;
    return { kind: 'switch_scene', args: { sceneId: args.sceneId } };
  }
  if (r.kind === 'set_visibility') {
    if (!isId(args.sceneId) || !isId(args.itemId) || typeof args.visible !== 'boolean') return null;
    return { kind: 'set_visibility', args: { sceneId: args.sceneId, itemId: args.itemId, visible: args.visible } };
  }
  return null;
}

/** A command the relay hasn't picked up within this long is expired rather
 *  than run: a scene switch arriving half a minute late, after the moment has
 *  passed, is worse than one that never happens. Judged on the server's clock
 *  only — the streamer's PC clock never comes into it. */
export const COMMAND_TTL_MS = 10_000;

/** The relay heartbeats every RELAY_HEARTBEAT_MS. Chrome slows timers in a
 *  hidden tab to about once a minute, so the offline threshold leaves room for
 *  a minimised relay to miss a beat or two before mods are told it's gone. */
export const RELAY_HEARTBEAT_MS = 30_000;
export const RELAY_OFFLINE_MS = 150_000;

export function isRelayOnline(relaySeenAt: string | null | undefined, now = Date.now()): boolean {
  if (!relaySeenAt) return false;
  const seen = Date.parse(relaySeenAt);
  return Number.isFinite(seen) && now - seen < RELAY_OFFLINE_MS;
}

/** How long finished commands are kept as the record of who did what. */
export const STREAM_CONTROL_RETENTION_MS = 30 * 24 * 60 * 60 * 1000;

// ---------------------------------------------------------------------------
// What the panels read.

export type ControlCommandStatus = 'pending' | 'running' | 'done' | 'failed' | 'expired';

/** One queued or finished command, as panels and the streamer's log show it. */
export type ControlRecord = {
  id: string;
  kind: ControlCommandKind;
  args: Record<string, unknown>;
  actorLogin: string;
  /** The scene or source name when the command was made. */
  targetName: string | null;
  status: ControlCommandStatus;
  error: string | null;
  createdAt: string;
};

export type ControlView = {
  snapshot: ControlSnapshot;
  /** The relay tab has checked in recently. */
  relayOnline: boolean;
  /** …and it has a working connection to Streamlabs. */
  streamlabsConnected: boolean;
  updatedAt: string | null;
  access: { canSwitchScenes: boolean; canToggleSources: boolean; canManageRules: boolean };
  recent: ControlRecord[];
};

export const COMMAND_COLUMNS = 'id, kind, args, actor_login, target_name, status, error, created_at';

export function toControlRecord(row: {
  id: string;
  kind: string;
  args: unknown;
  actor_login: string;
  target_name?: string | null;
  status: string;
  error: string | null;
  created_at: string;
}): ControlRecord {
  return {
    id: row.id,
    kind: row.kind as ControlCommandKind,
    args: (row.args && typeof row.args === 'object' ? row.args : {}) as Record<string, unknown>,
    actorLogin: row.actor_login,
    targetName: row.target_name ?? null,
    status: row.status as ControlCommandStatus,
    error: row.error,
    createdAt: row.created_at,
  };
}

/** A short phrase for a command ("switch to BRB", "hide Cam"). Names come
 *  from the current snapshot when the target still exists, else from the name
 *  recorded with the command. */
export function describeCommand(
  rec: Pick<ControlRecord, 'kind' | 'args' | 'targetName'>,
  snapshot: ControlSnapshot | null,
): string {
  const scene = snapshot?.scenes.find((s) => s.id === rec.args.sceneId);
  if (rec.kind === 'switch_scene') return `switch to ${scene?.name || rec.targetName || 'a scene'}`;
  if (rec.kind === 'add_media') return `add ${rec.targetName || 'media'} to ${scene?.name || 'a scene'}`;
  if (rec.kind === 'remove_media') return `remove ${rec.targetName || 'media'}`;
  const item = scene?.items.find((i) => i.id === rec.args.itemId);
  return `${rec.args.visible ? 'show' : 'hide'} ${item?.name || rec.targetName || 'a source'}`;
}

// ---------------------------------------------------------------------------
// Hype train rules: queue a command when a train reaches a level or ends. The
// streamer writes their own; mods with the grant write mod rules, which the
// streamer sees only as a ModRulesSummary.

export type RuleTrigger = { trigger: 'level'; level: number } | { trigger: 'end'; level: null };

export const MAX_RULE_LEVEL = 100;
export const MAX_RULES_PER_STREAM = 50;
export const MAX_RULE_NOTE_LENGTH = 200;

export type RuleInput = RuleTrigger & { command: ControlCommand; note: string | null; enabled: boolean };

/** Validates a rule from the editor. The command goes through parseCommand,
 *  so a rule can only ever queue one of the same two actions. */
export function parseRuleInput(raw: unknown): RuleInput | null {
  if (!raw || typeof raw !== 'object') return null;
  const r = raw as Record<string, unknown>;
  const command = parseCommand(r.command);
  if (!command) return null;
  const note =
    r.note === undefined || r.note === null || r.note === ''
      ? null
      : typeof r.note === 'string' && r.note.length <= MAX_RULE_NOTE_LENGTH
        ? r.note
        : undefined;
  if (note === undefined) return null;
  const enabled = r.enabled === undefined ? true : r.enabled;
  if (typeof enabled !== 'boolean') return null;
  if (r.trigger === 'end') return { trigger: 'end', level: null, command, note, enabled };
  if (r.trigger === 'level') {
    const level = r.level;
    if (typeof level !== 'number' || !Number.isInteger(level) || level < 1 || level > MAX_RULE_LEVEL) return null;
    return { trigger: 'level', level, command, note, enabled };
  }
  return null;
}

export type RuleAuthorRole = 'streamer' | 'mod';

/** A rule as someone allowed to read it sees it. */
export type ControlRule = RuleTrigger & {
  id: string;
  command: ControlCommand;
  targetName: string | null;
  note: string | null;
  enabled: boolean;
  authorRole: RuleAuthorRole;
  createdBy: string;
  updatedAt: string;
};

export type HypeStatus = 'off' | 'active' | 'needs_reconnect' | 'stopped';

/** All the streamer is told about mod rules. */
export type ModRulesSummary = { count: number; enabledCount: number; authors: string[] };

/** What the rules panel gets. The streamer: their own rules in `rules`, mod
 *  rules only as `hidden`. A mod: every rule, and `hidden` is null. `paused`
 *  is the streamer's switch for mod rules. */
export type RulesView = {
  rules: ControlRule[];
  hidden: ModRulesSummary | null;
  paused: boolean;
  hypeStatus: HypeStatus;
  /** The side this person writes for. */
  role: RuleAuthorRole;
};

export const RULE_COLUMNS =
  'id, trigger, level, kind, args, target_name, note, enabled, author_role, created_by_login, updated_at';

export function toControlRule(row: {
  id: string;
  trigger: string;
  level: number | null;
  kind: string;
  args: unknown;
  target_name: string | null;
  note: string | null;
  enabled: boolean;
  author_role: string;
  created_by_login: string;
  updated_at: string;
}): ControlRule | null {
  const command = parseCommand({ kind: row.kind, args: row.args });
  if (!command) return null;
  const base = {
    id: row.id,
    command,
    targetName: row.target_name,
    note: row.note,
    enabled: row.enabled,
    authorRole: (row.author_role === 'streamer' ? 'streamer' : 'mod') as RuleAuthorRole,
    createdBy: row.created_by_login,
    updatedAt: row.updated_at,
  };
  if (row.trigger === 'end') return { ...base, trigger: 'end', level: null };
  if (row.trigger === 'level' && typeof row.level === 'number') return { ...base, trigger: 'level', level: row.level };
  return null;
}

/** "At level 5" / "When it ends". */
export function describeTrigger(rule: RuleTrigger): string {
  return rule.trigger === 'end' ? 'When the train ends' : `At level ${rule.level}`;
}

/** Checks a command's target against what the relay last reported, and gives
 *  the name to record with it. `liveOnly` holds show/hide to the live scene,
 *  as the panel's own toggles are; surprise rules may aim at any scene, since
 *  that's where surprises are staged. */
export function resolveTarget(
  snapshot: ControlSnapshot | null,
  command: ControlCommand,
  { liveOnly }: { liveOnly: boolean },
): { ok: true; name: string } | { ok: false; status: number; error: string } {
  const scene = snapshot?.scenes.find((s) => s.id === command.args.sceneId);
  if (!snapshot || !scene) return { ok: false, status: 404, error: 'unknown-scene' };
  if (command.kind === 'switch_scene') return { ok: true, name: scene.name };
  if (liveOnly && scene.id !== snapshot.activeSceneId) return { ok: false, status: 409, error: 'not-live-scene' };
  const item = scene.items.find((i) => i.id === command.args.itemId);
  if (!item || item.type !== 'item') return { ok: false, status: 404, error: 'unknown-source' };
  return { ok: true, name: item.name };
}
