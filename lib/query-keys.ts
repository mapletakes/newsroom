// Centralized query key factories — one place to see every cache key shape
// used across the deck/mod/shelf views, so a key never silently drifts
// between the place that reads it and the place that invalidates it.
export const queryKeys = {
  queue: (streamId: string | null, status?: string) =>
    status ? (['queue', streamId, status] as const) : (['queue', streamId] as const),
  // The deck's approved queue. Not queue(streamId, 'approved'): the mod view's
  // Approved tab caches a different shape there (it carries tab counts and the
  // full now-playing row), and the cache is shared across client-side
  // navigation. Still under the ['queue', streamId] prefix, so invalidating
  // every queue filter reaches it.
  deckQueue: (streamId: string | null) => ['queue', streamId, 'deck'] as const,
  questions: (streamId: string | null, status?: string) =>
    status ? (['questions', streamId, status] as const) : (['questions', streamId] as const),
  modStatus: (streamId: string | null) => ['mod-status', streamId] as const,
  raffle: (streamId: string | null) => ['raffle', streamId] as const,
  // Always holds SegmentsData (lib/segments-query); readers wanting less use `select`.
  segments: (streamId: string | null) => ['segments', streamId] as const,
  quickLinks: () => ['quick-links'] as const,
  shelves: () => ['shelves'] as const,
  shelf: (shelfId: string) => ['shelf', shelfId] as const,
  archives: () => ['archives'] as const,
  suspiciousLog: (params?: string) =>
    params === undefined ? (['suspicious-log'] as const) : (['suspicious-log', params] as const),
  suspiciousShares: () => ['suspicious-shares'] as const,
  // A different first element from suspiciousLog's, so invalidating one never
  // reaches the other by prefix.
  suspiciousChatters: (q?: string) =>
    q === undefined ? (['suspicious-chatters'] as const) : (['suspicious-chatters', q] as const),
  // The channel's chatter flags; with a chatter id, just that chatter's live one.
  chatterFlags: (chatterId?: string) =>
    chatterId === undefined ? (['chatter-flags'] as const) : (['chatter-flags', chatterId] as const),
  // Other channels' flags as this channel receives them, per review filter.
  networkFlags: (filter?: string) =>
    filter === undefined ? (['network-flags'] as const) : (['network-flags', filter] as const),
  // The stream-control panel (scene list, relay status, recent commands) and
  // the streamer's full command log in settings.
  streamControl: () => ['stream-control'] as const,
  streamControlLog: () => ['stream-control-log'] as const,
  streamControlRules: () => ['stream-control-rules'] as const,
  streamControlMedia: () => ['stream-control-media'] as const,
  // The raid log, per direction filter; with no filter, every filter (so one
  // realtime ping refreshes whichever tab is open).
  raids: (filter?: string, tag?: string | null) =>
    filter === undefined ? (['raids'] as const) : (['raids', filter, tag ?? 'any'] as const),
  // The events list, and one event's page. Refreshing the first refreshes both.
  subathon: () => ['subathon'] as const,
  subathonEvent: (id: string) => ['subathon', id] as const,
  // The raid channel directory and the channel's tag list.
  raidDirectory: () => ['raid-directory'] as const,
  // Live candidates for the raid picker, per tag set and cooldown.
  raidPicker: (tagIds?: string[], cooldownDays?: number) =>
    tagIds === undefined
      ? (['raid-picker'] as const)
      : (['raid-picker', [...tagIds].sort().join(','), cooldownDays ?? null] as const),
};
