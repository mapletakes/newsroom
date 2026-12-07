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

export type ControlCommandKind = ControlCommand['kind'];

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
