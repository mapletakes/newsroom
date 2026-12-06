// Raid tracking types and helpers shared by the page and the API. Nothing
// server-only in here.

export type RaidDirection = 'in' | 'out';
export type RaidsStatus = 'off' | 'active' | 'stopped';
export type RaidFilter = 'all' | RaidDirection;

export type RaidRecord = {
  id: string;
  direction: RaidDirection;
  viewers: number;
  category: string | null;
  streamTitle: string | null;
  occurredAt: string;
  source: 'twitch' | 'manual' | 'import';
  channel: { id: string; login: string; displayName: string; tagIds: string[] };
};

export type RaidSummary = {
  /** Raids in each direction over the last SUMMARY_DAYS days. */
  inCount: number;
  inViewers: number;
  outCount: number;
  outViewers: number;
};

export type RaidsPage = {
  raids: RaidRecord[];
  nextCursor: string | null;
  status: RaidsStatus;
  statusAt: string | null;
  summary: RaidSummary;
  isStreamer: boolean;
};

export const SUMMARY_DAYS = 30;

export function isRaidFilter(v: unknown): v is RaidFilter {
  return v === 'all' || v === 'in' || v === 'out';
}

/** Cursor for the next page: the last row's time and id, so two raids in the
 *  same second can't fall between pages. */
export function encodeRaidCursor(r: Pick<RaidRecord, 'occurredAt' | 'id'>): string {
  return `${r.occurredAt}|${r.id}`;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function decodeRaidCursor(cursor: string | null | undefined): { occurredAt: string; id: string } | null {
  if (!cursor) return null;
  const at = cursor.lastIndexOf('|');
  if (at <= 0) return null;
  const occurredAt = cursor.slice(0, at);
  const id = cursor.slice(at + 1);
  if (!UUID.test(id) || Number.isNaN(Date.parse(occurredAt))) return null;
  return { occurredAt: new Date(occurredAt).toISOString(), id };
}

// ── Channel directory and tags ─────────────────────────────────

/** Theme colours a tag can take; they follow the streamer's theme. */
export const TAG_COLORS = ['ink', 'rust', 'ochre', 'moss', 'slate'] as const;
export type TagColor = (typeof TAG_COLORS)[number];

export function isTagColor(v: unknown): v is TagColor {
  return typeof v === 'string' && (TAG_COLORS as readonly string[]).includes(v);
}

/** Chip classes per colour. Written out in full so Tailwind sees them. */
export const TAG_CHIP: Record<TagColor | 'none', string> = {
  none: 'border border-ink/40 text-ink',
  ink: 'bg-ink text-paper',
  rust: 'bg-rust text-paper',
  ochre: 'bg-ochre text-paper',
  moss: 'bg-moss text-paper',
  slate: 'bg-slate text-paper',
};

export type RaidTag = { id: string; name: string; color: TagColor | null };

export const TAG_NAME_MAX = 32;
export const NOTES_MAX = 1000;

/** A tag name as stored: trimmed, inner whitespace collapsed. Null if empty
 *  or too long. */
export function cleanTagName(v: unknown): string | null {
  if (typeof v !== 'string') return null;
  const name = v.trim().replace(/\s+/g, ' ');
  return name.length >= 1 && name.length <= TAG_NAME_MAX ? name : null;
}

/** A Twitch login as typed, or null if it can't be one. Accepts a pasted
 *  twitch.tv link or a leading @. */
export function cleanTwitchLogin(v: unknown): string | null {
  if (typeof v !== 'string') return null;
  let s = v.trim();
  const m = s.match(/^(?:https?:\/\/)?(?:www\.|m\.)?twitch\.tv\/([^/?#\s]+)/i);
  if (m) s = m[1];
  s = s.replace(/^@/, '').toLowerCase();
  return /^[a-z0-9_]{1,25}$/.test(s) ? s : null;
}

export type RaidChannel = {
  id: string;
  login: string;
  displayName: string;
  profileImageUrl: string | null;
  notes: string;
  noSuggest: boolean;
  lastCategory: string | null;
  addedBy: 'raid' | 'manual';
  timesOut: number;
  lastOutAt: string | null;
  timesIn: number;
  lastInAt: string | null;
  tagIds: string[];
};

export type RaidDirectory = { channels: RaidChannel[]; tags: RaidTag[] };

export type ChannelSort = 'last-out' | 'most-out' | 'last-in' | 'most-in' | 'name';

export const CHANNEL_SORTS: { key: ChannelSort; label: string }[] = [
  { key: 'last-out', label: 'Last raided by us' },
  { key: 'most-out', label: 'Most raided by us' },
  { key: 'last-in', label: 'Last raided us' },
  { key: 'most-in', label: 'Most raided us' },
  { key: 'name', label: 'Name' },
];

/** 'untagged' picks channels with no tags; null means every channel. */
export type TagFilter = string | 'untagged' | null;

const time = (v: string | null) => (v ? Date.parse(v) : -Infinity);
const byName = (a: RaidChannel, b: RaidChannel) =>
  a.displayName.localeCompare(b.displayName, undefined, { sensitivity: 'base' });

/** The directory as shown: filtered by tag and search, then sorted. Channels
 *  never raided in the sort's direction go last, by name. */
export function viewChannels(
  channels: RaidChannel[],
  opts: { tag: TagFilter; query: string; sort: ChannelSort },
): RaidChannel[] {
  const q = opts.query.trim().toLowerCase();
  const shown = channels.filter((c) => {
    if (opts.tag === 'untagged' ? c.tagIds.length > 0 : opts.tag && !c.tagIds.includes(opts.tag)) return false;
    if (!q) return true;
    return (
      c.login.includes(q) ||
      c.displayName.toLowerCase().includes(q) ||
      (c.lastCategory ?? '').toLowerCase().includes(q) ||
      c.notes.toLowerCase().includes(q)
    );
  });

  const key: Record<ChannelSort, (c: RaidChannel) => number> = {
    'last-out': (c) => time(c.lastOutAt),
    'most-out': (c) => (c.timesOut > 0 ? c.timesOut : -Infinity),
    'last-in': (c) => time(c.lastInAt),
    'most-in': (c) => (c.timesIn > 0 ? c.timesIn : -Infinity),
    name: () => 0,
  };
  const k = key[opts.sort];
  return shown.sort((a, b) => {
    const d = k(b) - k(a);
    return d !== 0 && !Number.isNaN(d) ? d : byName(a, b);
  });
}

// ── Raid picker ────────────────────────────────────────────────

export const DEFAULT_COOLDOWN_DAYS = 7;
export const MAX_COOLDOWN_DAYS = 90;

const DAY_MS = 24 * 60 * 60 * 1000;

/** Why a tag-matching channel isn't a candidate. Live status is checked
 *  after these, on the server. */
export type PickSkips = { noSuggest: number; cooldown: number };

/**
 * Channels that could be suggested: any of `tagIds` (every channel when
 * empty), not marked "don't suggest", and not raided by us within the
 * cooldown. Channels never raided by us are always eligible.
 */
export function eligibleChannels<T extends Pick<RaidChannel, 'tagIds' | 'noSuggest' | 'lastOutAt'>>(
  channels: T[],
  opts: { tagIds: string[]; cooldownDays: number; now: number },
): { eligible: T[]; matched: number; skipped: PickSkips } {
  const cutoff = opts.now - opts.cooldownDays * DAY_MS;
  const skipped: PickSkips = { noSuggest: 0, cooldown: 0 };
  const eligible: T[] = [];
  let matched = 0;
  for (const c of channels) {
    if (opts.tagIds.length > 0 && !c.tagIds.some((t) => opts.tagIds.includes(t))) continue;
    matched++;
    if (c.noSuggest) skipped.noSuggest++;
    else if (c.lastOutAt && Date.parse(c.lastOutAt) > cutoff) skipped.cooldown++;
    else eligible.push(c);
  }
  return { eligible, matched, skipped };
}

/** How much more often a channel comes up: one point per day since we last
 *  raided them (capped at 90), and a channel we've never raided counts as a
 *  month. Nobody drops to zero. */
export function pickWeight(lastOutAt: string | null, now: number): number {
  if (!lastOutAt) return 30;
  const days = (now - Date.parse(lastOutAt)) / DAY_MS;
  return Math.min(90, Math.max(1, days));
}

/** A weighted random choice. `rand` is a number in [0, 1). */
export function weightedPick<T extends { weight: number }>(items: T[], rand: number): T | null {
  const total = items.reduce((sum, i) => sum + Math.max(0, i.weight), 0);
  if (items.length === 0 || total <= 0) return null;
  let r = rand * total;
  for (const item of items) {
    r -= Math.max(0, item.weight);
    if (r < 0) return item;
  }
  return items[items.length - 1];
}

export type LiveCandidate = {
  channel: RaidChannel;
  live: { category: string | null; title: string | null; viewers: number; startedAt: string | null };
  weight: number;
};

export type PickerResult = {
  candidates: LiveCandidate[];
  /** Channels with a chosen tag (all channels with none chosen). */
  matched: number;
  skipped: PickSkips & { offline: number };
  checkedAt: string;
};
