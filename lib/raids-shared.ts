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
  channel: { id: string; login: string; displayName: string };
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
