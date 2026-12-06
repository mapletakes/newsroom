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
