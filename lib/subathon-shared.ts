// Events (first built as the subathon counter, hence the names): types, limits and the chat-notice parser, shared by the
// readers (browser) and the API routes. No server imports.

import type { SubathonDesign } from './subathon-design';

/** Twitch lets one connection join 20 chats per 10 seconds; staying within
 *  that keeps joining to a single burst. */
export const MAX_SUBATHON_CHANNELS = 20;
/** Per stream, ended ones included. */
export const MAX_EVENTS = 100;
export const MAX_REPORT_SUBS = 200;
export const MAX_ADJUSTMENT = 100_000;
export const MAX_GOAL = 1_000_000;
/** As many labels as fit side by side under the overlay's bar. */
export const MAX_GOALS = 10;
export const MAX_GOAL_LABEL_CHARS = 30;
/** Pictures are sent as PNGs twice the size shown, to stay sharp. */
export const GOAL_IMAGE_SAVED_PX = 128;
export const LOGO_SAVED_PX = 256;
export const MAX_IMAGE_BASE64 = 140_000;

export const UUID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
export const MAX_TITLE_CHARS = 80;
/** Far above any real gift bomb: only stops a forged report. */
export const MAX_GIFT_BOMB = 10_000;

/** How often a reader says which chats it's in. */
export const READER_HEARTBEAT_MS = 30_000;
/** A channel nobody has reported for this long isn't being read. Wide because
 *  browsers slow a background tab's timers to once a minute. */
export const READER_STALE_MS = 150_000;

export type SubKind = 'sub' | 'resub' | 'gift' | 'gift_bomb';
export type SubTier = 'prime' | '1000' | '2000' | '3000';

/** One subscription notice as a reader reports it. */
export type ReportedSub = {
  key: string;
  channelId: string;
  kind: SubKind;
  tier: SubTier | null;
  amount: number;
  giftId: string | null;
  userLogin: string | null;
  userName: string | null;
  /** Twitch's timestamp, ms. */
  at: number;
};

export type SubathonStatus = 'ready' | 'live' | 'ended';

export function subathonStatus(e: { started_at: string | null; ended_at: string | null }): SubathonStatus {
  if (e.ended_at) return 'ended';
  return e.started_at ? 'live' : 'ready';
}

// ── Goals ──────────────────────────────────────────────────────

/** An event's goals are kept sorted by total, no two the same. */
export type SubathonGoal = {
  label: string;
  total: number;
  /** The id of a saved picture or, on its way to the server, a PNG data URL. */
  image?: string;
};

const PNG_URL = 'data:image/png;base64,';

/** The base64 of a picture not saved yet, or null if it's a saved one's id. */
export const newImageData = (image: string): string | null =>
  image.startsWith(PNG_URL) ? image.slice(PNG_URL.length) : null;

/** Whether this names a saved picture, or is a new one small enough to save. */
export function isImageRef(v: string): boolean {
  const data = newImageData(v);
  if (data === null) return UUID.test(v);
  return data.length <= MAX_IMAGE_BASE64 && /^[A-Za-z0-9+/]+={0,2}$/.test(data);
}

export const imageSrc = (image: string) =>
  newImageData(image) === null ? `/api/subathon/image/${image}` : image;

/** Goals as typed or sent, tidied and sorted; null if any isn't valid. */
export function cleanGoals(raw: unknown): SubathonGoal[] | null {
  if (!Array.isArray(raw) || raw.length > MAX_GOALS) return null;
  const goals: SubathonGoal[] = [];
  for (const g of raw) {
    const label = typeof g?.label === 'string' ? g.label.trim() : '';
    const total = Number(g?.total);
    if (!label || label.length > MAX_GOAL_LABEL_CHARS) return null;
    if (!Number.isInteger(total) || total < 1 || total > MAX_GOAL) return null;
    const image = g.image ?? undefined;
    if (image !== undefined && !(typeof image === 'string' && isImageRef(image))) return null;
    goals.push({ label, total, ...(image ? { image } : {}) });
  }
  if (new Set(goals.map((g) => g.total)).size !== goals.length) return null;
  return goals.sort((a, b) => a.total - b.total);
}

/** The first goal not reached yet, or the last one once they all are. */
export function nextGoal(goals: SubathonGoal[], total: number): SubathonGoal | null {
  return goals.find((g) => total < g.total) ?? goals.at(-1) ?? null;
}

/** How full each goal's stretch of the bar is, 0 to 100: a stretch runs from
 *  the goal before it. */
export function goalProgress(goals: SubathonGoal[], total: number): number[] {
  return goals.map((g, i) => {
    const from = i > 0 ? goals[i - 1].total : 0;
    return Math.min(100, Math.max(0, ((total - from) / (g.total - from)) * 100));
  });
}

export type SubathonChannel = { id: string; login: string; displayName: string; total: number };

/** What an overlay link returns. */
export type SubathonOverlayState = {
  eventId: string;
  title: string;
  goals: SubathonGoal[];
  status: SubathonStatus;
  total: number;
  channels: SubathonChannel[];
  design: SubathonDesign;
  /** This link may read chat and report subs. */
  canCount: boolean;
};

export type SubathonEntry = {
  id: string;
  channelId: string | null;
  kind: SubKind | 'manual';
  tier: SubTier | null;
  amount: number;
  userName: string | null;
  at: string;
};

/** An event as its own page shows it. */
export type SubathonEvent = {
  id: string;
  title: string;
  goals: SubathonGoal[];
  status: SubathonStatus;
  startedAt: string | null;
  endedAt: string | null;
  total: number;
  /** `beingRead`: a reader reported being in this chat recently. */
  channels: (SubathonChannel & { beingRead: boolean })[];
  recent: SubathonEntry[];
  countKey: string;
  viewKey: string;
};

/** An event in the list. */
export type SubathonSummary = {
  id: string;
  title: string;
  status: SubathonStatus;
  createdAt: string;
  endedAt: string | null;
  total: number;
  channelCount: number;
  /** A reader reported being in every channel's chat recently. */
  beingRead: boolean;
};

export type SubathonState = {
  event: SubathonEvent;
  /** The overlay's design now, and the one it goes back to on reset. */
  design: SubathonDesign;
  defaultDesign: SubathonDesign;
};

// ── Twitch chat lines ──────────────────────────────────────────

export type ChatLine = { tags: Record<string, string>; command: string; params: string };

const UNESCAPE: Record<string, string> = { ':': ';', s: ' ', r: '\r', n: '\n', '\\': '\\' };
const unescapeTag = (v: string) => v.replace(/\\(.?)/g, (_, c: string) => UNESCAPE[c] ?? c);

/** Splits one IRC line. Reads the command from its own position, so a chat
 *  message that merely says "USERNOTICE" is never taken for one. */
export function parseChatLine(line: string): ChatLine | null {
  let rest = line;
  const tags: Record<string, string> = Object.create(null);
  if (rest.startsWith('@')) {
    const end = rest.indexOf(' ');
    if (end < 0) return null;
    for (const part of rest.slice(1, end).split(';')) {
      const eq = part.indexOf('=');
      if (eq > 0) tags[part.slice(0, eq)] = unescapeTag(part.slice(eq + 1));
    }
    rest = rest.slice(end + 1);
  }
  if (rest.startsWith(':')) {
    const end = rest.indexOf(' ');
    if (end < 0) return null;
    rest = rest.slice(end + 1);
  }
  const end = rest.indexOf(' ');
  const command = end < 0 ? rest : rest.slice(0, end);
  if (!command) return null;
  return { tags, command, params: end < 0 ? '' : rest.slice(end + 1) };
}

const TIERS: Record<string, SubTier> = { prime: 'prime', '1000': '1000', '2000': '2000', '3000': '3000' };

/**
 * The sub in a chat line, or null if it isn't one we count.
 *
 * A gift bomb arrives as one 'submysterygift' plus a 'subgift' per recipient.
 * Both are reported, tied by giftId; the database works out the total
 * (subathon_totals), so either can go missing without a wrong count.
 *
 * Shared Chat copies another channel's notices into this one. Those are
 * dropped: if we follow that channel, its own chat has the original.
 */
export function parseSub(line: ChatLine): ReportedSub | null {
  if (line.command !== 'USERNOTICE') return null;
  const t = line.tags;
  const key = t.id;
  const channelId = t['room-id'];
  if (!key || !channelId) return null;
  if (t['source-room-id'] && t['source-room-id'] !== channelId) return null;

  const giftTag = t['msg-param-community-gift-id'] || t['msg-param-origin-id'] || null;
  let kind: SubKind;
  let amount = 1;
  let giftId: string | null = null;
  switch (t['msg-id']) {
    case 'sub':
    case 'resub':
      kind = t['msg-id'];
      break;
    case 'subgift':
      kind = 'gift';
      giftId = giftTag;
      break;
    case 'submysterygift':
      kind = 'gift_bomb';
      amount = Number.parseInt(t['msg-param-mass-gift-count'] ?? '', 10);
      giftId = giftTag ?? key;
      if (!(amount > 0)) return null;
      break;
    default:
      return null;
  }

  const sent = Number(t['tmi-sent-ts']);
  return {
    key,
    channelId,
    kind,
    tier: TIERS[(t['msg-param-sub-plan'] ?? '').toLowerCase()] ?? null,
    amount,
    giftId,
    userLogin: t.login || null,
    userName: t['display-name'] || t.login || null,
    at: sent > 0 ? sent : Date.now(),
  };
}

// ── Report validation ──────────────────────────────────────────

const shortText = (v: unknown, max: number): string | null =>
  typeof v === 'string' && v.length > 0 && v.length <= max ? v : null;

/** A reported sub as it came off the wire, or null if it's malformed. */
export function cleanReportedSub(raw: unknown): ReportedSub | null {
  if (!raw || typeof raw !== 'object') return null;
  const r = raw as Record<string, unknown>;
  const key = shortText(r.key, 100);
  const channelId = shortText(r.channelId, 30);
  const kind = r.kind;
  if (!key || !channelId) return null;
  if (kind !== 'sub' && kind !== 'resub' && kind !== 'gift' && kind !== 'gift_bomb') return null;
  const amount = Number(r.amount);
  if (!Number.isInteger(amount) || amount < 1 || amount > (kind === 'gift_bomb' ? MAX_GIFT_BOMB : 1)) return null;
  const at = Number(r.at);
  if (!Number.isFinite(at) || at <= 0 || at > 8.64e15) return null;
  const giftId = shortText(r.giftId, 100);
  if (kind === 'gift_bomb' && !giftId) return null;
  return {
    key,
    channelId,
    kind,
    tier: typeof r.tier === 'string' && Object.hasOwn(TIERS, r.tier) ? TIERS[r.tier] : null,
    amount,
    giftId: kind === 'gift' || kind === 'gift_bomb' ? giftId : null,
    userLogin: shortText(r.userLogin, 50),
    userName: shortText(r.userName, 100),
    at,
  };
}
