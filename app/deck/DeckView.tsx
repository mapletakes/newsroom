'use client';

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import Link from 'next/link';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import type { Submission } from '@/components/SubmissionCard';
import { formatDuration, kindCategory, type KindCategory } from '@/lib/url';
import { positionsFromOrder, insertAtIndex, isSameOrder, byPosition } from '@/lib/reorder';
import { queryKeys } from '@/lib/query-keys';
import { resolveTitle } from '@/lib/title-override';
import { fetchSegmentsData, type SegmentsData } from '@/lib/segments-query';
import { QuickLinksDrawer } from './QuickLinksDrawer';
import { QuestionsPanel } from '@/components/QuestionsPanel';
import { DeckRail } from '@/components/DeckRail';
import { ModStatusPanel } from '@/components/ModStatusPanel';
import { RafflePanel } from '@/components/RafflePanel';
import { useElementHeight } from '@/lib/use-element-height';
import { DeckMobile } from './DeckMobile';
import { useMediaQuery, MOBILE_QUERY } from '@/lib/use-media-query';
import { ChatStatusBanner } from './ChatStatusBanner';
import { GettingStarted } from './GettingStarted';
import { ShortcutsModal } from './ShortcutsModal';
import { AppHeader } from '@/components/AppHeader';
import { Icon } from '@/components/ui/icon';
import { SaveToListMenu, type SaveResult } from '@/components/SaveToListMenu';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { ToggleGroup, ToggleGroupItem } from '@/components/ui/toggle-group';
import { Skeleton } from '@/components/ui/skeleton';
import { SimpleTooltip } from '@/components/ui/tooltip';
import { useConfirm } from '@/components/ui/confirm-dialog';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { toast } from 'sonner';
import { useQueueRealtime } from '@/lib/use-queue-realtime';
import {
  DndContext,
  DragOverlay,
  closestCorners,
  KeyboardSensor,
  MeasuringStrategy,
  PointerSensor,
  useSensor,
  useSensors,
  type DragEndEvent,
  type DragOverEvent,
  type DragStartEvent,
} from '@dnd-kit/core';
import {
  arrayMove,
  SortableContext,
  sortableKeyboardCoordinates,
  verticalListSortingStrategy,
} from '@dnd-kit/sortable';
import { SegmentBlock, type Segment } from './SegmentBlock';
import { ActiveItemCard } from './ActiveItemCard';

type QueueData = { submissions: Submission[]; nowPlayingId: string | null };

export function DeckView({
  displayName,
  streamId,
  isAdmin = false,
  curateOnly = false,
  chatEnabled = true,
  canSetNowPlaying = true,
  questionsEnabled = false,
  questionsOpen = true,
  modStatusEnabled = false,
  raffleEnabled = false,
  suspiciousLogEnabled = false,
  raidsEnabled = false,
  subathonEnabled = false,
  streamControlEnabled = false,
  discordWebhookConfigured = false,
  markerOnOpen = false,
}: {
  displayName: string;
  streamId: string;
  isAdmin?: boolean;
  curateOnly?: boolean;
  /** False when the stream has no linked Twitch channel: hides everything
   *  that reads or posts to chat (status banner, Post to chat, Mod View). */
  chatEnabled?: boolean;
  /** Only meaningful when curateOnly — the streamer always may. A curate mod
   *  granted this can correct what's on air (a misclick, a forgotten
   *  advance) without the rest of live playback control. */
  canSetNowPlaying?: boolean;
  questionsEnabled?: boolean;
  questionsOpen?: boolean;
  modStatusEnabled?: boolean;
  raffleEnabled?: boolean;
  suspiciousLogEnabled?: boolean;
  raidsEnabled?: boolean;
  /** Show the Events link: the module is on and this is the streamer. */
  subathonEnabled?: boolean;
  /** Show the Stream Control link: the module is on and this person may use
   *  the panel. The Relay link is the streamer's alone (never curateOnly). */
  streamControlEnabled?: boolean;
  discordWebhookConfigured?: boolean;
  /** Streamer's "marker when I open a source" setting (always false for mods). */
  markerOnOpen?: boolean;
}) {
  const queryClient = useQueryClient();
  const queueKey = queryKeys.deckQueue(streamId);
  const segmentsKey = queryKeys.segments(streamId);
  const headerRef = useRef<HTMLElement>(null);
  const headerHeight = useElementHeight(headerRef);

  // Shared across every mutation below (see beginPendingWrite/settlePendingWrite):
  // while any write is pending, the two queryFns return whatever's already
  // cached instead of hitting the network, so a realtime broadcast or the
  // slow poll can never clobber an optimistic update with pre-write server
  // state — replaces the old suppressRefreshUntil timestamp with the same
  // guarantee, enforced at the fetch boundary instead of a time window.
  const pendingWrites = useRef(0);

  const fetchQueue = useCallback(async (): Promise<QueueData> => {
    if (pendingWrites.current > 0) {
      const current = queryClient.getQueryData<QueueData>(queueKey);
      if (current) return current;
    }
    const r = await fetch('/api/queue?status=approved');
    if (!r.ok) throw new Error('Failed to load queue');
    const data = await r.json();
    return { submissions: data.submissions || [], nowPlayingId: data.nowPlaying?.id ?? null };
  }, [queryClient, queueKey]);

  const fetchSegments = useCallback(async (): Promise<SegmentsData> => {
    if (pendingWrites.current > 0) {
      const current = queryClient.getQueryData<SegmentsData>(segmentsKey);
      if (current) return current;
    }
    return fetchSegmentsData();
  }, [segmentsKey, queryClient]);

  const { data: queueData, isPending: queueLoading } = useQuery({
    queryKey: queueKey,
    queryFn: fetchQueue,
    refetchInterval: 120000,
  });
  const { data: segmentsData } = useQuery({
    queryKey: segmentsKey,
    queryFn: fetchSegments,
    refetchInterval: 120000,
  });

  const queue = useMemo(() => queueData?.submissions ?? [], [queueData]);
  const segments = useMemo(() => segmentsData?.segments ?? [], [segmentsData]);
  const ungroupedPosition = segmentsData?.ungroupedPosition ?? 0;
  // True once the first fetch resolves — distinguishes "still loading" from
  // "genuinely empty" so the deck doesn't flash a false empty state on load.
  const loaded = !queueLoading;

  // Seed for the takeaway box when an item becomes active: a note written
  // during Shelf prep (copied into prep_note when it was sent to the deck)
  // reappears here instead of being retyped, and still becomes the show
  // notes takeaway once the item is marked played.
  const prepNoteFor = useCallback(
    (id: string | null) => (id ? queue.find((s) => s.id === id)?.prep_note || '' : ''),
    [queue],
  );

  const [ungroupedCollapsed, setUngroupedCollapsed] = useState(false);
  const [activeId, setActiveId] = useState<string | null>(null);
  const [takeaway, setTakeaway] = useState('');
  const [startedAt, setStartedAt] = useState<number | null>(null);
  const [activeDragId, setActiveDragId] = useState<string | null>(null);
  const [overContainer, setOverContainer] = useState<string | null>(null);
  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set());
  const [shortcutsOpen, setShortcutsOpen] = useState(false);
  // Opt-in per click, not a sticky setting — a pin auto-replaces whatever's
  // currently pinned in the streamer's chat, so defaulting it on would mean
  // every "Post to chat" silently clobbers a pin someone set on purpose.
  const [pinOnAnnounce, setPinOnAnnounce] = useState(false);
  const lastSelectedRef = useRef<string | null>(null);
  // The items the current drag is carrying (the whole selection, or just one).
  const movingIdsRef = useRef<string[]>([]);

  const { confirm, confirmDialog } = useConfirm();

  // Which of the two decks to mount. False until mounted, so the server and
  // the first client render agree — see lib/use-media-query.ts for why this
  // mounts one tree rather than CSS-hiding the other.
  const isMobile = useMediaQuery(MOBILE_QUERY);

  const [addUrl, setAddUrl] = useState('');
  const [adding, setAdding] = useState(false);
  const announcingRef = useRef(false);
  const postingToDiscordRef = useRef(false);

  // A segment name being typed lives here, not in the query cache — same
  // reasoning as ShelfDetailView's name/editingNameRef: keeps a background
  // refetch (realtime, poll) from ever clobbering an in-progress rename.
  const [editingSegment, setEditingSegment] = useState<{ id: string; name: string } | null>(null);

  // Whether we've adopted the server's now-playing item into activeId yet.
  // Without this, every fresh tab/reload starts with activeId=null, the
  // "auto-select first item" fallback below picks orderedQueue[0], and the
  // now-playing effect immediately reports THAT as on-air — silently
  // clobbering whatever was actually live (the bug behind the overlay/mod
  // view flashing back to the wrong story whenever a tab is opened/refreshed).
  const seededActiveRef = useRef(false);
  // Tracks the last activeId we told the server about, so re-adopting the
  // server's own value on load doesn't re-POST (and re-broadcast) it right back.
  const lastSentNowPlaying = useRef<string | null>(null);

  useEffect(() => {
    if (!queueData || seededActiveRef.current) return;
    seededActiveRef.current = true;
    if (queueData.nowPlayingId) {
      setActiveId(queueData.nowPlayingId);
      setStartedAt(Date.now());
      setTakeaway(queueData.submissions.find((s) => s.id === queueData.nowPlayingId)?.prep_note || '');
      lastSentNowPlaying.current = queueData.nowPlayingId; // already on the server; skip the redundant re-POST
    }
  }, [queueData]);

  // Start tracking a write as "pending" — see the pendingWrites doc comment
  // above. Exposed separately from reconcileAfterWrites so a delayed write
  // behind an Undo toast (markPlayed, removeFromQueue) can start suppression
  // at the moment of the OPTIMISTIC update, not just once the real fetch
  // fires 5s later.
  const beginPendingWrite = useCallback(() => {
    pendingWrites.current += 1;
  }, []);

  // Mark a pending write as resolved (the fetch completed, or it was
  // cancelled via Undo) and, once every pending write has settled, do one
  // authoritative refetch of both queries — the only way local state
  // (including an Undo's optimistic re-insertion) ever gets confirmed
  // against the server.
  const settlePendingWrite = useCallback(() => {
    pendingWrites.current -= 1;
    if (pendingWrites.current > 0) return; // more writes pending; wait for them
    queryClient.invalidateQueries({ queryKey: queueKey });
    queryClient.invalidateQueries({ queryKey: segmentsKey });
  }, [queryClient, queueKey, segmentsKey]);

  const reconcileAfterWrites = useCallback(<T,>(p: Promise<T>): Promise<T> => {
    beginPendingWrite();
    p.then(settlePendingWrite, settlePendingWrite);
    return p;
  }, [beginPendingWrite, settlePendingWrite]);

  // Refetch instantly when the server broadcasts a queue change — one
  // subscription invalidating both queries, since they were always
  // refreshed together. Skipped while a write of our own is pending: the
  // queryFn-level pendingWrites check already stops a stale fetch from
  // landing, but invalidateQueries still marks the query stale and kicks off
  // a background refetch each time it's called — with the realtime
  // broadcast for our OWN write arriving independently of that write's own
  // fetch resolving, a fast broadcast can trigger this callback before
  // settlePendingWrite does, and again after, doubling up refetches around
  // the same optimistic update instead of the single authoritative one
  // settlePendingWrite already performs once every pending write settles.
  useQueueRealtime(streamId, () => {
    if (pendingWrites.current > 0) return;
    queryClient.invalidateQueries({ queryKey: queueKey });
    queryClient.invalidateQueries({ queryKey: segmentsKey });
  });

  // Ordered list of blocks (ungrouped + segments), sorted by position.
  // The ungrouped block participates via a sentinel id so segments can sit
  // above or below it.
  const blocks = useMemo(() => {
    const arr: { id: string; segment: Segment | null; position: number }[] = [
      { id: 'ungrouped', segment: null, position: ungroupedPosition },
      ...segments.map((s) => ({ id: s.id, segment: s, position: s.position })),
    ];
    arr.sort((a, b) => a.position - b.position);
    return arr;
  }, [segments, ungroupedPosition]);

  const blockIds = useMemo(() => blocks.map((b) => b.id), [blocks]);

  // Flattened play order follows the block order.
  const orderedQueue = useMemo(() => {
    const known = new Set(segments.map((s) => s.id));
    const flat: Submission[] = [];
    for (const b of blocks) {
      if (b.segment === null) {
        flat.push(
          ...queue
            .filter((s) => !s.segment_id || !known.has(s.segment_id))
            .sort(byPosition),
        );
      } else {
        flat.push(...queue.filter((s) => s.segment_id === b.segment!.id).sort(byPosition));
      }
    }
    return flat;
  }, [blocks, queue, segments]);

  // Auto-ADVANCE to the first item in play order when the active item has
  // left the queue (played/removed from elsewhere) — deliberately does NOT
  // also cover "nothing is active" (activeId === null). That used to be the
  // same branch, and it's what made opening the deck put something on air:
  // a fresh tab starts with activeId null, this effect picked
  // orderedQueue[0] as if the streamer had chosen it, and the now-playing
  // effect below immediately reported that to the server — before anyone
  // had actually clicked anything. Requiring an activeId first means this
  // only ever fires to replace something that WAS genuinely selected (by
  // the streamer's own click, or by the server-seeded now-playing item
  // above), never to invent a first selection out of an idle deck.
  useEffect(() => {
    if (!activeId) return;
    const activeExists = orderedQueue.some((s) => s.id === activeId);
    if (!activeExists && orderedQueue.length > 0) {
      setActiveId(orderedQueue[0].id);
      setStartedAt(Date.now());
      setTakeaway(orderedQueue[0].prep_note || '');
    }
  }, [orderedQueue, activeId]);

  // Drop any selected ids that have left the queue (played/removed/reassigned).
  useEffect(() => {
    setSelectedIds((prev) => {
      if (prev.size === 0) return prev;
      const live = new Set(orderedQueue.map((s) => s.id));
      let changed = false;
      const next = new Set<string>();
      prev.forEach((id) => (live.has(id) ? next.add(id) : (changed = true)));
      return changed ? next : prev;
    });
  }, [orderedQueue]);

  // Report the now-playing item to the server so the mod view can show it.
  // Curators don't drive the live show by default, so they never set "on
  // air" — unless separately granted canSetNowPlaying, in which case their
  // clicks are just as real as the streamer's own (the server enforces this
  // too; this is what keeps a plain curator's clicks a local-only preview).
  useEffect(() => {
    if (curateOnly && !canSetNowPlaying) return;
    if (lastSentNowPlaying.current === activeId) return;
    lastSentNowPlaying.current = activeId;
    fetch('/api/deck/now-playing', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ id: activeId }),
    }).catch(() => {});
  }, [activeId, curateOnly, canSetNowPlaying]);

  const active = useMemo(() => {
    const found = queue.find((s) => s.id === activeId) || null;
    if (found && found.related_coverage && !Array.isArray(found.related_coverage)) {
      try {
        found.related_coverage = JSON.parse(found.related_coverage as unknown as string);
      } catch {
        found.related_coverage = null;
      }
    }
    return found;
  }, [queue, activeId]);

  // Live clock tick for the "time on this item" readout — only runs while
  // something is actually on air, so an idle deck doesn't tick in the background.
  const [clockTick, setClockTick] = useState(() => Date.now());
  useEffect(() => {
    if (!active || !startedAt) return;
    const id = setInterval(() => setClockTick(Date.now()), 1000);
    return () => clearInterval(id);
  }, [active, startedAt]);
  const elapsedSeconds = active && startedAt ? Math.max(0, Math.floor((clockTick - startedAt) / 1000)) : 0;

  // Combined runtime of everything still in the deck — a rundown estimate,
  // not counting toward items with no known duration (articles, etc).
  const totalRemainingSeconds = useMemo(
    () => orderedQueue.reduce((sum, s) => sum + (s.duration_seconds || 0), 0),
    [orderedQueue],
  );

  // The item to advance to after playing/skipping/removing the active one:
  // the next item in play order, or the previous one if it was last.
  const nextAfterActive = useCallback((): Submission | null => {
    const idx = orderedQueue.findIndex((s) => s.id === activeId);
    if (idx < 0) return orderedQueue[0] || null;
    return orderedQueue[idx + 1] || orderedQueue[idx - 1] || null;
  }, [orderedQueue, activeId]);

  // The sidebar renders the FULL list (active item included, highlighted),
  // grouped by block.
  const knownSegmentIds = useMemo(() => new Set(segments.map((s) => s.id)), [segments]);
  const ungroupedItems = useMemo(
    () => orderedQueue.filter((s) => !s.segment_id || !knownSegmentIds.has(s.segment_id)),
    [orderedQueue, knownSegmentIds],
  );
  const itemsForSegment = useCallback(
    (segId: string) => orderedQueue.filter((s) => s.segment_id === segId),
    [orderedQueue],
  );

  // Quick view filter by media category. Purely visual — does not affect play
  // order, keyboard nav, or reorder (those use the unfiltered lists above).
  const [typeFilter, setTypeFilter] = useState<'all' | KindCategory>('all');
  const filterItems = useCallback(
    (items: Submission[]) =>
      typeFilter === 'all' ? items : items.filter((s) => kindCategory(s.kind) === typeFilter),
    [typeFilter],
  );
  const catCounts = useMemo(() => {
    const c = { all: orderedQueue.length, video: 0, social: 0, article: 0, other: 0 };
    for (const s of orderedQueue) c[kindCategory(s.kind)]++;
    return c;
  }, [orderedQueue]);

  // How many of the selected items are still in the deck (selection can hold
  // stale ids briefly before the prune effect runs).
  const selectedCount = useMemo(
    () => orderedQueue.reduce((n, s) => (selectedIds.has(s.id) ? n + 1 : n), 0),
    [orderedQueue, selectedIds],
  );

  // Toggle one item in the multi-select; shift-click extends a range over the
  // current play order from the last-clicked item.
  const toggleSelect = (id: string, shiftKey: boolean) => {
    setSelectedIds((prev) => {
      const next = new Set(prev);
      const order = orderedQueue.map((s) => s.id);
      const anchor = lastSelectedRef.current;
      if (shiftKey && anchor) {
        const a = order.indexOf(anchor);
        const b = order.indexOf(id);
        if (a >= 0 && b >= 0) {
          const [lo, hi] = a < b ? [a, b] : [b, a];
          for (let i = lo; i <= hi; i++) next.add(order[i]);
          lastSelectedRef.current = id;
          return next;
        }
      }
      if (next.has(id)) next.delete(id);
      else next.add(id);
      lastSelectedRef.current = id;
      return next;
    });
  };

  const clearSelection = () => {
    setSelectedIds(new Set());
    lastSelectedRef.current = null;
  };

  // Block ids that actually render under the current filter (so the block-level
  // SortableContext doesn't reference hidden blocks).
  const visibleBlockIds = useMemo(() => {
    if (typeFilter === 'all') return blockIds;
    return blocks
      .filter((b) =>
        b.segment === null
          ? segments.length === 0 || filterItems(ungroupedItems).length > 0
          : filterItems(itemsForSegment(b.segment.id)).length > 0,
      )
      .map((b) => b.id);
  }, [typeFilter, blockIds, blocks, segments, ungroupedItems, filterItems, itemsForSegment]);

  const selectItem = (id: string) => {
    if (id === activeId) return; // already playing — don't reset the timer/takeaway
    setActiveId(id);
    setStartedAt(Date.now());
    setTakeaway(prepNoteFor(id));
  };

  // Plain (unmodified) click on a card: activate it and drop any multi-selection.
  const activateItem = (id: string) => {
    clearSelection();
    selectItem(id);
  };

  // Removes instantly; the write goes to the server right away too, not
  // delayed behind a cancellable timer. The deck is a shared, realtime-synced
  // surface — the mod view's on-air bar and the overlay both read this same
  // state, and curator mods can act on the same deck from a second browser —
  // so pretending the write hasn't happened yet, even for a few seconds,
  // means any of those reading during that window sees the item as if it
  // were never removed (or a page reload on the deck itself does). Undo is a
  // second, equally real write back to 'approved', not a cancellation — same
  // reasoning as ModView's approve/reject (see its own comment on
  // approveItem/rejectItem for why that surface made the same call).
  const markPlayed = () => {
    if (!active) return;
    const playedId = active.id;
    const played = queue.find((s) => s.id === playedId);
    if (!played) return;
    const duration = startedAt ? Math.round((Date.now() - startedAt) / 1000) : null;
    const tk = takeaway || null;
    const next = nextAfterActive();
    setActiveId(next?.id || null);
    setStartedAt(next ? Date.now() : null);
    setTakeaway(prepNoteFor(next?.id ?? null));
    queryClient.setQueryData<QueueData>(queueKey, (prev) =>
      prev ? { ...prev, submissions: prev.submissions.filter((s) => s.id !== playedId) } : prev); // optimistic

    reconcileAfterWrites(
      fetch('/api/queue', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          id: playedId,
          status: 'played',
          takeaway: tk,
          duration_on_screen_s: duration,
        }),
      }),
    );

    toast('Marked played', {
      duration: 5000,
      action: {
        label: 'Undo',
        onClick: () => {
          queryClient.setQueryData<QueueData>(queueKey, (prev) =>
            prev ? { ...prev, submissions: [played, ...prev.submissions] } : prev);
          reconcileAfterWrites(
            fetch('/api/queue', {
              method: 'PATCH',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({ id: playedId, status: 'approved' }),
            }),
          );
        },
      },
    });
  };

  const skip = async () => {
    if (!active) return;
    const next = nextAfterActive();
    setActiveId(next?.id || null);
    setStartedAt(next ? Date.now() : null);
    setTakeaway(prepNoteFor(next?.id ?? null));
  };

  // Removes instantly; the write goes to the server right away too — see
  // markPlayed's doc comment for why. During a live show this is still
  // faster than a confirm dialog and makes the Del-key shortcut harmless if
  // it's hit by accident, since Undo is one click away either way.
  const removeFromQueue = (id: string) => {
    const removed = queue.find((s) => s.id === id);
    if (!removed) return;
    queryClient.setQueryData<QueueData>(queueKey, (prev) =>
      prev ? { ...prev, submissions: prev.submissions.filter((s) => s.id !== id) } : prev);

    reconcileAfterWrites(
      fetch('/api/queue', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ id, status: 'rejected' }),
      }),
    );

    toast('Removed from deck', {
      duration: 5000,
      action: {
        label: 'Undo',
        onClick: () => {
          queryClient.setQueryData<QueueData>(queueKey, (prev) =>
            prev ? { ...prev, submissions: [removed, ...prev.submissions] } : prev);
          reconcileAfterWrites(
            fetch('/api/queue', {
              method: 'PATCH',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({ id, status: 'approved' }),
            }),
          );
        },
      },
    });
  };

  // Remove the active item entirely (without marking it played) and advance.
  const rejectActive = () => {
    if (!active) return;
    const removedId = active.id;
    const next = nextAfterActive();
    setActiveId(next?.id || null);
    setStartedAt(next ? Date.now() : null);
    setTakeaway(prepNoteFor(next?.id ?? null));
    removeFromQueue(removedId);
  };

  // Keyboard controls: ↑/↓ move the selection, Delete/Backspace trash it.
  // Held in a ref so the single listener always sees the latest state.
  const keyHandlerRef = useRef<(e: KeyboardEvent) => void>(() => {});
  keyHandlerRef.current = (e: KeyboardEvent) => {
    // Don't hijack typing in inputs / textareas / contenteditable fields.
    const el = e.target as HTMLElement | null;
    const tag = el?.tagName;
    if (tag === 'INPUT' || tag === 'TEXTAREA' || el?.isContentEditable) return;

    // ? opens the shortcuts help.
    if (e.key === '?') {
      e.preventDefault();
      setShortcutsOpen(true);
      return;
    }

    // Escape clears a multi-selection.
    if (e.key === 'Escape' && selectedIds.size > 0) {
      e.preventDefault();
      clearSelection();
      return;
    }
    if (orderedQueue.length === 0) return;

    const withMod = e.ctrlKey || e.metaKey;

    // Ctrl/Cmd + ↑/↓ moves the selected item within its block.
    const nudge = (dir: -1 | 1) => {
      if (!active) return;
      const block = containerOf(active.id);
      const groupItems = containerItems(block);
      const i = groupItems.findIndex((s) => s.id === active.id);
      const j = i + dir;
      if (i < 0 || j < 0 || j >= groupItems.length) return;
      persistGroupOrder(arrayMove(groupItems, i, j));
    };

    const idx = orderedQueue.findIndex((s) => s.id === activeId);
    if (e.key === 'ArrowDown') {
      e.preventDefault();
      if (withMod) { nudge(1); return; }
      const next = orderedQueue[Math.min((idx < 0 ? -1 : idx) + 1, orderedQueue.length - 1)];
      if (next) selectItem(next.id);
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      if (withMod) { nudge(-1); return; }
      const prev = orderedQueue[Math.max((idx < 0 ? 1 : idx) - 1, 0)];
      if (prev) selectItem(prev.id);
    } else if (e.key === 'Delete' || e.key === 'Backspace') {
      e.preventDefault();
      rejectActive();
    } else if (e.key === 'Enter') {
      if (active) {
        e.preventDefault();
        window.open(active.url, '_blank', 'noopener,noreferrer');
      }
    } else if (!curateOnly && !withMod && (e.key === 'p' || e.key === 'P')) {
      e.preventDefault();
      markPlayed();
    }
  };
  useEffect(() => {
    const h = (e: KeyboardEvent) => keyHandlerRef.current(e);
    window.addEventListener('keydown', h);
    return () => window.removeEventListener('keydown', h);
  }, []);

  // Post "Watching: <title> <url>" to the streamer's chat for pinning.
  const announce = async () => {
    if (!active || announcingRef.current) return;
    // A curating mod's selection can be a private preview, or have fallen
    // behind the streamer's, and the message says "Watching: …" to the whole
    // chat — so check before posting something that isn't what's on air.
    const nowPlayingId = queueData?.nowPlayingId ?? null;
    if (curateOnly && active.id !== nowPlayingId) {
      const onAir = queue.find((s) => s.id === nowPlayingId);
      if (!(await confirm({
        title: 'Post an item that isn’t on air?',
        description: `Chat will see “Watching: ${resolveTitle(active) || active.url}”. ${
          onAir ? `On air right now: “${resolveTitle(onAir) || onAir.url}”.` : 'Nothing in the deck is on air right now.'
        }`,
        confirmText: 'Post anyway',
      }))) return;
    }
    announcingRef.current = true;
    const id = toast.loading('Posting to chat…');
    try {
      const r = await fetch('/api/deck/announce', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ id: active.id, pin: pinOnAnnounce }),
      });
      if (r.ok) {
        toast.success(pinOnAnnounce ? 'Posted and pinned' : 'Posted to chat', { id });
      } else {
        const e = await r.json().catch(() => ({}));
        toast.error(e.detail || e.error || 'Failed to post', { id });
      }
    } catch {
      toast.error('Failed to post', { id });
    } finally {
      announcingRef.current = false;
    }
  };

  // "Open source" also drops a Twitch marker titled after the item, when the
  // streamer turned that on. The link itself opens as normal; this runs beside
  // it and only ever reports trouble, never blocks the tab.
  const onOpenSource = markerOnOpen
    ? async () => {
        if (!active) return;
        try {
          const r = await fetch('/api/deck/marker', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ id: active.id }),
          });
          const e = await r.json().catch(() => ({}));
          if (!r.ok) toast.error(e.detail || e.error || 'Could not add a stream marker');
          else if (e.error === 'offline') toast(e.detail);
          else if (!e.skipped) toast.success('Marker added');
        } catch {
          toast.error('Could not add a stream marker');
        }
      }
    : undefined;

  // Posts everything played since the last Discord post to the configured
  // webhook (see lib/discord.ts). Confirmed first, same as deleteSegment and
  // clearBlock below — it reaches an audience outside the app and can't be
  // pulled back once Discord has it, unlike everything else on this page
  // which just edits local state.
  const postToDiscord = async () => {
    if (postingToDiscordRef.current) return;
    if (!(await confirm({
      title: 'Post played list to Discord?',
      description: 'Sends everything played since the last Discord post to your configured channel.',
      confirmText: 'Post',
    }))) return;
    postingToDiscordRef.current = true;
    const id = toast.loading('Posting to Discord…');
    try {
      const r = await fetch('/api/notes/discord', { method: 'POST' });
      const data = await r.json().catch(() => ({}));
      if (r.ok) {
        toast.success(`Posted ${data.count} item${data.count === 1 ? '' : 's'} to Discord`, { id });
      } else if (data.error === 'nothing-to-post') {
        toast('Nothing new to post', { id });
      } else if (data.error === 'no-webhook') {
        toast.error('No Discord webhook configured — add one in Settings', { id });
      } else {
        toast.error(data.detail || data.error || 'Could not post to Discord', { id });
      }
    } catch {
      toast.error('Could not post to Discord', { id });
    } finally {
      postingToDiscordRef.current = false;
    }
  };

  // Trigger warnings are authored here as well as in the mod view: during a
  // show it's usually the streamer who realises an item needs one, and it has
  // to reach the overlay before the item goes up rather than after a round
  // trip through a mod. Not gated on curateOnly — annotating content is the
  // same kind of act as removing it, which curators can already do.
  const saveTriggerWarning = useCallback(
    (id: string, value: string | null) => {
      queryClient.setQueryData<QueueData>(queueKey, (prev) =>
        prev
          ? {
              ...prev,
              submissions: prev.submissions.map((s) =>
                s.id === id ? { ...s, trigger_warning: value } : s,
              ),
            }
          : prev,
      );
      return reconcileAfterWrites(
        fetch('/api/queue', {
          method: 'PATCH',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ id, trigger_warning: value }),
        }),
      ).then(
        (r) => {
          if (!r.ok) {
            toast.error('Could not save the trigger warning');
            return { ok: false };
          }
          toast.success(value ? 'Trigger warning saved' : 'Trigger warning removed');
          return { ok: true };
        },
        () => {
          toast.error('Could not save the trigger warning');
          return { ok: false };
        },
      );
    },
    [queryClient, queueKey, reconcileAfterWrites],
  );

  // The title viewers see on the overlay and in the "Watching:" chat post,
  // when the scraped one isn't what the streamer wants on screen. Same
  // shape as saveTriggerWarning (optimistic cache update, then the PATCH,
  // reporting `{ ok }` so the editor stays open on failure) and not gated
  // on curateOnly for the same reason: it's annotation, not reorganizing.
  const saveTitleOverride = useCallback(
    (id: string, value: string | null) => {
      queryClient.setQueryData<QueueData>(queueKey, (prev) =>
        prev
          ? {
              ...prev,
              submissions: prev.submissions.map((s) =>
                s.id === id ? { ...s, title_override: value } : s,
              ),
            }
          : prev,
      );
      return reconcileAfterWrites(
        fetch('/api/queue', {
          method: 'PATCH',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ id, title_override: value }),
        }),
      ).then(
        (r) => {
          if (!r.ok) {
            toast.error('Could not save the title');
            return { ok: false };
          }
          toast.success(value ? 'Overlay & chat title saved' : 'Using the original title');
          return { ok: true };
        },
        () => {
          toast.error('Could not save the title');
          return { ok: false };
        },
      );
    },
    [queryClient, queueKey, reconcileAfterWrites],
  );

  // The takeaway box seeds from prep_note (see prepNoteFor above) but used
  // to live only as local state until markPlayed finally wrote it into
  // show_notes — so typing notes on an item (e.g. timestamps to watch),
  // then clicking to another item and back, silently lost everything that
  // hadn't been played yet. This autosaves back to prep_note instead:
  // debounced while actively typing, and flushed immediately on blur (which
  // fires before the click that activates a different item or button, so
  // switching away never races the debounce window). markPlayed still sends
  // the current value as `takeaway` for the show_notes row — by then it's
  // usually already persisted here too, this just guarantees it.
  const takeawaySaveTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  const savePrepNote = useCallback(
    (id: string, value: string) => {
      const trimmed = value.trim() || null;
      queryClient.setQueryData<QueueData>(queueKey, (prev) =>
        prev
          ? { ...prev, submissions: prev.submissions.map((s) => (s.id === id ? { ...s, prep_note: trimmed } : s)) }
          : prev,
      );
      reconcileAfterWrites(
        fetch('/api/queue', {
          method: 'PATCH',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ id, prep_note: trimmed }),
        }),
      ).catch(() => {});
    },
    [queryClient, queueKey, reconcileAfterWrites],
  );

  const onTakeawayChange = useCallback(
    (value: string) => {
      setTakeaway(value);
      if (takeawaySaveTimer.current) clearTimeout(takeawaySaveTimer.current);
      if (!activeId) return;
      const id = activeId;
      takeawaySaveTimer.current = setTimeout(() => {
        takeawaySaveTimer.current = null;
        savePrepNote(id, value);
      }, 1200);
    },
    [activeId, savePrepNote],
  );

  const onTakeawayBlur = useCallback(() => {
    if (takeawaySaveTimer.current) {
      clearTimeout(takeawaySaveTimer.current);
      takeawaySaveTimer.current = null;
    }
    if (activeId) savePrepNote(activeId, takeaway);
  }, [activeId, takeaway, savePrepNote]);

  // --- Segment handlers ---
  const addSegment = () => {
    reconcileAfterWrites(fetch('/api/segments', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: 'New segment' }),
    }));
  };

  const renameSegmentLocal = (id: string, name: string) => {
    setEditingSegment({ id, name });
  };

  const commitRename = (id: string) => {
    const name = editingSegment?.id === id ? editingSegment.name : segments.find((s) => s.id === id)?.name;
    setEditingSegment(null);
    if (name == null) return;
    queryClient.setQueryData<SegmentsData>(segmentsKey, (prev) =>
      prev ? { ...prev, segments: prev.segments.map((s) => (s.id === id ? { ...s, name } : s)) } : prev);
    reconcileAfterWrites(fetch('/api/segments', {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ id, name }),
    }));
  };

  // Rapid clicking can send several overlapping collapse PATCHes for the
  // same segment, and network completion order doesn't guarantee send
  // order — a later click's request can resolve before an earlier one,
  // letting the earlier (now-outdated) response win once everything settles
  // and the segment visibly reverts. Serializing per segment — never more
  // than one in-flight PATCH per id, with any clicks that land while one's
  // in flight coalesced into a single follow-up once it resolves —
  // guarantees whatever the user last clicked is always what gets sent last.
  const collapseInFlight = useRef<Set<string>>(new Set());
  const collapsePendingValue = useRef<Map<string, boolean>>(new Map());
  const sendCollapsePatchRef = useRef<(segId: string, value: boolean) => void>(() => {});
  sendCollapsePatchRef.current = (segId: string, value: boolean) => {
    collapseInFlight.current.add(segId);
    reconcileAfterWrites(fetch('/api/segments', {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ id: segId, collapsed: value }),
    })).finally(() => {
      collapseInFlight.current.delete(segId);
      const queued = collapsePendingValue.current.get(segId);
      if (queued !== undefined) {
        collapsePendingValue.current.delete(segId);
        sendCollapsePatchRef.current(segId, queued);
      }
    });
  };

  const toggleCollapse = (seg: Segment) => {
    const collapsed = !seg.collapsed;
    queryClient.setQueryData<SegmentsData>(segmentsKey, (prev) =>
      prev ? { ...prev, segments: prev.segments.map((s) => (s.id === seg.id ? { ...s, collapsed } : s)) } : prev);
    if (collapseInFlight.current.has(seg.id)) {
      collapsePendingValue.current.set(seg.id, collapsed);
      return;
    }
    sendCollapsePatchRef.current(seg.id, collapsed);
  };

  // Persist a new block order (ungrouped + segments) after a drag.
  const persistBlockOrder = (orderedIds: string[]) => {
    // Optimistic: assign positions 1..N across all blocks.
    const pos = positionsFromOrder(orderedIds);
    queryClient.setQueryData<SegmentsData>(segmentsKey, (prev) => {
      if (!prev) return prev;
      return {
        segments: prev.segments.map((s) => ({ ...s, position: pos.get(s.id) ?? s.position })),
        ungroupedPosition: pos.has('ungrouped') ? pos.get('ungrouped')! : prev.ungroupedPosition,
      };
    });

    return reconcileAfterWrites(fetch('/api/segments/reorder', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ ids: orderedIds }),
    }));
  };

  const deleteSegment = async (id: string) => {
    if (!(await confirm({
      title: 'Delete this segment?',
      description: 'Its items move back to Ungrouped.',
      confirmText: 'Delete',
      destructive: true,
    }))) return;
    await fetch('/api/segments', {
      method: 'DELETE',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ id }),
    });
    // Items on the deleted segment fall back to ungrouped server-side, so
    // both queries need a fresh read, not just segments.
    queryClient.invalidateQueries({ queryKey: segmentsKey });
    queryClient.invalidateQueries({ queryKey: queueKey });
  };

  // Copy queue items onto a shelf, in the order given (multi-select bar and
  // the per-segment "save to shelf" header button both go through here).
  const saveToShelf = async (listId: string, submissionIds: string[]): Promise<SaveResult> => {
    const r = await fetch(`/api/lists/${listId}/items`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ submissionIds }),
    });
    if (!r.ok) return { ok: false };
    const data = await r.json();
    return { ok: true, added: data.added, skipped: data.skipped };
  };

  // Reject every item in one block (a segment, or ungrouped) — end-of-day cleanup.
  const clearBlock = async (containerId: string, label: string) => {
    const inBlock = (s: Submission) =>
      containerId === 'ungrouped'
        ? !s.segment_id || !knownSegmentIds.has(s.segment_id)
        : s.segment_id === containerId;
    const count = queue.filter(inBlock).length;
    if (count === 0) return;
    if (!(await confirm({
      title: `Reject all ${count} item${count === 1 ? '' : 's'} in ${label}?`,
      description: 'They’ll be removed from the deck.',
      confirmText: 'Reject all',
      destructive: true,
    }))) return;
    // Optimistic: drop them from the deck immediately.
    queryClient.setQueryData<QueueData>(queueKey, (prev) =>
      prev ? { ...prev, submissions: prev.submissions.filter((s) => !inBlock(s)) } : prev);
    reconcileAfterWrites(fetch('/api/deck/clear-block', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ containerId }),
    }));
  };

  // Move one or more items into a block and set that block's full order. Used
  // for single drags, multi-select drags, and the "Move to…" picker.
  const moveItems = (movingIds: string[], segmentId: string | null, orderedTargetIds: string[]) => {
    const posMap = positionsFromOrder(orderedTargetIds);
    const movingSet = new Set(movingIds);
    queryClient.setQueryData<QueueData>(queueKey, (prev) => {
      if (!prev) return prev;
      return {
        ...prev,
        submissions: prev.submissions.map((s) => {
          const inMoving = movingSet.has(s.id);
          const pos = posMap.get(s.id);
          if (!inMoving && pos === undefined) return s;
          return { ...s, segment_id: inMoving ? segmentId : s.segment_id, position: pos ?? s.position };
        }),
      };
    });
    return reconcileAfterWrites(fetch('/api/queue/move', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ ids: movingIds, segmentId, orderedIds: orderedTargetIds }),
    }));
  };

  // Move the current selection to the bottom of a chosen block (the "Move to…"
  // picker); drag handles precise placement like the top of a segment.
  const moveSelectedTo = (target: string) => {
    const movingIds = orderedQueue.filter((s) => selectedIds.has(s.id)).map((s) => s.id);
    if (movingIds.length === 0) return;
    const movingSet = new Set(movingIds);
    const remaining = containerItems(target).filter((s) => !movingSet.has(s.id));
    const movingItems = orderedQueue.filter((s) => movingSet.has(s.id));
    const segId = target === 'ungrouped' ? null : target;
    moveItems(movingIds, segId, [...remaining, ...movingItems].map((s) => s.id));
    clearSelection();
  };

  // Persist a new within-group order (positions 1..N).
  const persistGroupOrder = (reordered: Submission[]) => {
    const pos = positionsFromOrder(reordered.map((s) => s.id));
    queryClient.setQueryData<QueueData>(queueKey, (prev) => {
      if (!prev) return prev;
      return { ...prev, submissions: prev.submissions.map((s) => (pos.has(s.id) ? { ...s, position: pos.get(s.id)! } : s)) };
    });
    return reconcileAfterWrites(fetch('/api/queue/reorder', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ ids: reordered.map((s) => s.id) }),
    }));
  };

  // Which block holds a given item id ('ungrouped' or a segment id).
  const containerOf = useCallback(
    (itemId: string): string => {
      const item = queue.find((s) => s.id === itemId);
      if (item?.segment_id && knownSegmentIds.has(item.segment_id)) return item.segment_id;
      return 'ungrouped';
    },
    [queue, knownSegmentIds],
  );

  // Reads straight from the (already up to date) query-derived lists — a
  // drag-end writes its new order directly into the query cache via
  // setQueryData before this is next called, in the same render that clears
  // the drag transform, so there's no separate "pending order" overlay to
  // maintain the way the old queue-as-local-state version needed.
  const containerItems = useCallback(
    (containerId: string): Submission[] =>
      containerId === 'ungrouped' ? ungroupedItems : itemsForSegment(containerId),
    [ungroupedItems, itemsForSegment],
  );

  const handleDragStart = (event: DragStartEvent) => {
    const id = String(event.active.id);
    setActiveDragId(id);
    movingIdsRef.current =
      !isBlockId(id) && selectedIds.has(id) && selectedCount > 1
        ? orderedQueue.filter((s) => selectedIds.has(s.id)).map((s) => s.id)
        : [id];
  };

  const isBlockId = useCallback(
    (id: string) => id === 'ungrouped' || knownSegmentIds.has(id),
    [knownSegmentIds],
  );

  const endDrag = () => {
    setActiveDragId(null);
    setOverContainer(null);
    movingIdsRef.current = [];
  };

  const handleDragOver = (event: DragOverEvent) => {
    const { active, over } = event;
    if (isBlockId(String(active.id))) { setOverContainer(null); return; }
    if (!over) { setOverContainer(null); return; }
    const overId = String(over.id);
    setOverContainer(isBlockId(overId) ? overId : containerOf(overId));
  };

  const handleDragEnd = (event: DragEndEvent) => {
    const { active: dragged, over } = event;
    const grabbed = movingIdsRef.current;

    if (!over) { endDrag(); return; }
    const draggedId = String(dragged.id);
    const overId = String(over.id);

    // Block reorder.
    if (isBlockId(draggedId)) {
      const overBlockId = isBlockId(overId) ? overId : containerOf(overId);
      if (draggedId !== overBlockId) {
        const oldIndex = blocks.findIndex((b) => b.id === draggedId);
        const newIndex = blocks.findIndex((b) => b.id === overBlockId);
        if (oldIndex >= 0 && newIndex >= 0) {
          persistBlockOrder(arrayMove(blocks, oldIndex, newIndex).map((b) => b.id));
        }
      }
      endDrag();
      return;
    }

    // Item drag — carries the whole multi-selection if the grabbed card was part of it.
    const movingIds = grabbed.length ? grabbed : [draggedId];
    const movingSet = new Set(movingIds);
    const movingItems = orderedQueue.filter((s) => movingSet.has(s.id));

    const sourceContainer = containerOf(draggedId);
    const targetContainer = isBlockId(overId) ? overId : containerOf(overId);
    const targetItems = containerItems(targetContainer);

    // Same-container single item: arrayMove handles direction correctly from indices.
    if (sourceContainer === targetContainer && movingIds.length === 1 && !isBlockId(overId)) {
      const fromIdx = targetItems.findIndex((s) => s.id === draggedId);
      const toIdx = targetItems.findIndex((s) => s.id === overId);
      if (fromIdx >= 0 && toIdx >= 0 && fromIdx !== toIdx) {
        const reordered = arrayMove(targetItems, fromIdx, toIdx);
        // persistGroupOrder writes the new order into the query cache
        // synchronously — same render as endDrag() clears transforms.
        persistGroupOrder(reordered);
      }
      endDrag();
      return;
    }

    // Cross-container or multi-select: insert at over.id's position in remaining.
    const remaining = targetItems.filter((s) => !movingSet.has(s.id));
    const overIdx = isBlockId(overId) ? -1 : remaining.findIndex((s) => s.id === overId);
    const result = insertAtIndex(remaining, movingItems, overIdx);

    // No-op: same-container drag that didn't change order.
    if (sourceContainer === targetContainer && isSameOrder(result, targetItems)) {
      endDrag();
      return;
    }

    const segId = targetContainer === 'ungrouped' ? null : targetContainer;
    moveItems(movingIds, segId, result.map((s) => s.id));
    if (movingIds.length > 1) clearSelection();
    endDrag();
  };

  // --- Direct add ---
  const handleAddLink = async (e: React.FormEvent) => {
    e.preventDefault();
    const url = addUrl.trim();
    if (!url || adding) return;
    setAdding(true);
    try {
      const r = await fetch('/api/deck/add', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ url }),
      });
      if (r.ok) {
        const data = await r.json();
        setAddUrl('');
        toast.success(data.expanded ? `Added ${data.count} videos from playlist` : 'Added to deck');
        queryClient.invalidateQueries({ queryKey: queueKey });
      } else {
        const err = await r.json().catch(() => ({}));
        toast.error(err.error || 'Failed to add');
      }
    } finally {
      setAdding(false);
    }
  };

  // Shared by the mobile shell's add form, which has its own local input
  // rather than the sidebar's — same write, different chrome.
  const addLinkByUrl = async (url: string): Promise<boolean> => {
    const r = await fetch('/api/deck/add', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ url }),
    }).catch(() => null);
    if (!r || !r.ok) {
      const err = r ? await r.json().catch(() => ({})) : {};
      toast.error(err.error || 'Failed to add');
      return false;
    }
    const data = await r.json();
    toast.success(data.expanded ? `Added ${data.count} videos from playlist` : 'Added to deck');
    queryClient.invalidateQueries({ queryKey: queueKey });
    return true;
  };

  // Touch stand-in for dragging a card up the list: put this item immediately
  // after whatever's on air, in the on-air item's own block. Covers the live
  // need ("do this one next") without asking anyone to drag inside a
  // scrolling list on a phone.
  const playNext = (id: string) => {
    if (!active || id === active.id) return;
    const moving = queue.find((s) => s.id === id);
    if (!moving) return;
    const target = containerOf(active.id);
    const rest = containerItems(target).filter((s) => s.id !== id);
    const at = rest.findIndex((s) => s.id === active.id);
    const ordered = [...rest.slice(0, at + 1), moving, ...rest.slice(at + 1)];
    moveItems([id], target === 'ungrouped' ? null : target, ordered.map((s) => s.id));
    toast.success('Playing next');
  };

  const sensors = useSensors(
    useSensor(PointerSensor, { activationConstraint: { distance: 5 } }),
    useSensor(KeyboardSensor, { coordinateGetter: sortableKeyboardCoordinates }),
  );

  const draggingBlock = activeDragId !== null && isBlockId(activeDragId);
  const activeDragItem = activeDragId && !draggingBlock ? queue.find((s) => s.id === activeDragId) || null : null;
  const activeDragBlock = draggingBlock
    ? blocks.find((b) => b.id === activeDragId) || null
    : null;
  const draggingSourceContainer = activeDragItem ? containerOf(activeDragItem.id) : null;
  // How many cards the current drag is carrying (the whole selection if the
  // grabbed card is part of it).
  const dragCount =
    activeDragItem && selectedIds.has(activeDragItem.id) && selectedCount > 1 ? selectedCount : 1;

  return (
    <>
    {confirmDialog}
    {isMobile ? (
      // canSetNowPlaying is passed for the questions panel's overlay takeover
      // and nothing else. Mobile's tap-to-select still routes through this
      // component's own onSelect={activateItem} below, which drives the same
      // activeId state the now-playing effect above already gates on — that
      // permission stays enforced once, centrally, whichever surface triggered
      // it. The takeover is the exception because it posts to its own endpoint
      // directly from the panel rather than passing through that state.
      <DeckMobile
        canSetNowPlaying={canSetNowPlaying}
        active={active}
        orderedQueue={orderedQueue}
        totalRemainingSeconds={totalRemainingSeconds}
        elapsedSeconds={elapsedSeconds}
        loaded={loaded}
        curateOnly={curateOnly}
        chatEnabled={chatEnabled}
        displayName={displayName}
        isAdmin={isAdmin}
        streamId={streamId}
        questionsEnabled={questionsEnabled}
        questionsOpen={questionsOpen}
        modStatusEnabled={modStatusEnabled}
        raffleEnabled={raffleEnabled}
        suspiciousLogEnabled={suspiciousLogEnabled}
        raidsEnabled={raidsEnabled}
        subathonEnabled={subathonEnabled}
        streamControlEnabled={streamControlEnabled}
        discordWebhookConfigured={discordWebhookConfigured}
        onSelect={activateItem}
        onPlayed={markPlayed}
        onSkip={skip}
        onRemove={removeFromQueue}
        onAnnounce={announce}
        onOpenSource={onOpenSource}
        onPlayNext={playNext}
        onSaveTriggerWarning={saveTriggerWarning}
        onSaveTitleOverride={saveTitleOverride}
        onAddUrl={addLinkByUrl}
        onPostToDiscord={postToDiscord}
      />
    ) : (
    <div className="min-h-screen flex flex-col">
      <DeckRail headerHeight={headerHeight}>
        {!curateOnly && <QuickLinksDrawer />}
        <QuestionsPanel
          streamId={streamId}
          enabled={questionsEnabled}
          open={questionsOpen}
          variant="tab"
          canSetNowPlaying={canSetNowPlaying}
        />
        <ModStatusPanel streamId={streamId} enabled={modStatusEnabled} variant="tab" />
        <RafflePanel streamId={streamId} enabled={raffleEnabled} variant="tab" />
      </DeckRail>
      <ShortcutsModal open={shortcutsOpen} onOpenChange={setShortcutsOpen} curateOnly={curateOnly} />
      <AppHeader
        ref={headerRef}
        className="sticky top-0 z-20 bg-paper border-b-2 border-ink pl-10 pr-6 py-3 gap-6"
        section={
          curateOnly
            ? canSetNowPlaying
              ? 'curating deck · sets live'
              : 'curating deck'
            : 'streamer deck'
        }
        right={
          <>
            <span className="uppercase tracking-widest">{queue.length} approved</span>
            {chatEnabled && (
              <Link href="/mod" className="underline hover:text-rust">
                Mod View &rarr;
              </Link>
            )}
            <Link href="/shelf" className="underline hover:text-rust">
              Shelf
            </Link>
            <Link href="/archives" className="underline hover:text-rust">
              Archives
            </Link>
            {suspiciousLogEnabled && (
              <Link href="/suspicious-log" className="underline hover:text-rust">
                Suspicious Log
              </Link>
            )}
            {raidsEnabled && (
              <Link href="/raids" className="underline hover:text-rust">
                Raids
              </Link>
            )}
            {subathonEnabled && (
              <Link href="/events" className="underline hover:text-rust">
                Events
              </Link>
            )}
            {streamControlEnabled && (
              <Link href="/stream-control" className="underline hover:text-rust">
                Stream Control
              </Link>
            )}
            {streamControlEnabled && !curateOnly && (
              <Link href="/stream-control/relay" className="underline hover:text-rust">
                Relay
              </Link>
            )}
            {!curateOnly && (
              <a href="/api/notes?format=markdown&commit=1" className="underline hover:text-rust">
                Export Notes
              </a>
            )}
            {!curateOnly && discordWebhookConfigured && (
              <button type="button" onClick={postToDiscord} className="underline hover:text-rust">
                Post to Discord
              </button>
            )}
            {!curateOnly && (
              <Link href="/setup" className="underline hover:text-rust">
                Settings
              </Link>
            )}
            {/* A curate mod has no channel settings to reach, but their own
                appearance is still theirs to set. */}
            {curateOnly && (
              <Link href="/preferences" className="underline hover:text-rust">
                Preferences
              </Link>
            )}
            {isAdmin && (
              <Link href="/admin" className="underline hover:text-rust">
                Admin
              </Link>
            )}
            <span>{displayName}</span>
          </>
        }
      />
      {!curateOnly && chatEnabled && <ChatStatusBanner />}

      <main className="flex-1 grid lg:grid-cols-2 gap-0 pl-3">
        {/* Active card */}
        {/* The divider follows the axis the panes are laid out on: a right
            edge only once there are two columns to separate, a bottom edge
            while they're stacked. Before the touch deck was gated on pointer
            type this stacked case was unreachable, so the right border was
            the only one it ever needed. */}
        <section className="p-8 border-b lg:border-b-0 lg:border-r border-ink/20">
          {!loaded ? (
            <div>
              <div className="flex gap-2 mb-4">
                <Skeleton className="h-6 w-24" />
                <Skeleton className="h-6 w-20" />
              </div>
              <Skeleton className="h-9 w-full mb-2" />
              <Skeleton className="h-9 w-2/3 mb-6" />
              <Skeleton className="h-4 w-full mb-2" />
              <Skeleton className="h-4 w-full mb-2" />
              <Skeleton className="h-4 w-3/4" />
            </div>
          ) : !active ? (
            <div className="text-center py-24">
              {orderedQueue.length === 0 ? (
                <>
                  <p className="font-display text-3xl mb-3">No approved items yet.</p>
                  <p className="text-ink/60 font-mono text-sm mb-6">
                    {chatEnabled ? (
                      <>
                        Your mods need to approve submissions in the
                        <Link href="/mod" className="underline ml-1">
                          Mod View
                        </Link>
                        , or add links directly from the sidebar.
                      </>
                    ) : (
                      <>Add links from the sidebar, or send a shelf to the deck.</>
                    )}
                  </p>
                </>
              ) : (
                // The queue isn't empty — nothing is active because nothing's
                // been chosen yet (a fresh deck, or one nothing has ever been
                // played on). Deliberately not auto-selected: see the play-order
                // effect above for why picking one silently would put it on air.
                <>
                  <p className="font-display text-3xl mb-3">Nothing on air yet.</p>
                  <p className="text-ink/60 font-mono text-sm mb-6">
                    Pick an item from the queue to bring it up.
                  </p>
                </>
              )}
            </div>
          ) : null}
          <ActiveItemCard
            active={active}
            elapsedSeconds={elapsedSeconds}
            curateOnly={curateOnly}
            takeaway={takeaway}
            onTakeawayChange={onTakeawayChange}
            onTakeawayBlur={onTakeawayBlur}
            pinOnAnnounce={pinOnAnnounce}
            onPinOnAnnounceChange={setPinOnAnnounce}
            onMarkPlayed={markPlayed}
            onSkip={skip}
            onReject={rejectActive}
            onAnnounce={announce}
            onOpenSource={onOpenSource}
            chatEnabled={chatEnabled}
            onSaveTriggerWarning={saveTriggerWarning}
            onSaveTitleOverride={saveTitleOverride}
          />
        </section>

        {/* Sidebar */}
        <aside className="p-4 bg-ink/5 flex flex-col">
          {!curateOnly && <GettingStarted chatEnabled={chatEnabled} />}
          {/* Add link */}
          <form onSubmit={handleAddLink} className="mb-4">
            <div className="flex gap-1">
              <Input
                type="url"
                value={addUrl}
                onChange={(e) => setAddUrl(e.target.value)}
                placeholder="Paste link or playlist URL..."
                className="flex-1 min-w-0 text-xs"
                disabled={adding}
              />
              <Button type="submit" size="sm" disabled={adding || !addUrl.trim()} className="shrink-0">
                {adding ? '...' : 'Add'}
              </Button>
            </div>
          </form>

          <div className="flex items-center gap-3 mb-3 flex-wrap">
            <span className="shrink-0 font-mono text-xs uppercase tracking-widest text-ink/60">
              Queue ({orderedQueue.length}
              {totalRemainingSeconds > 0 ? ` · ${formatDuration(totalRemainingSeconds)} left` : ''})
            </span>
            <span className="min-w-0 truncate font-mono text-[10px] text-ink/40">
              click select · ⇧/⌃-click multi · middle-click open · drag to reorder{!curateOnly && ' · P played'} · Del remove
            </span>
            <SimpleTooltip content="Keyboard shortcuts">
              <button
                onClick={() => setShortcutsOpen(true)}
                className="shrink-0 w-5 h-5 flex items-center justify-center rounded-full border border-ink/30 text-ink/50 hover:border-ink hover:text-ink font-mono text-[10px]"
                aria-label="Show keyboard shortcuts"
              >
                <Icon name="help" />
              </button>
            </SimpleTooltip>
            <Button variant="outline" size="xs" onClick={addSegment} className="shrink-0 ml-auto border-ink/30">
              + Segment
            </Button>
          </div>

          {/* Quick type filter */}
          <ToggleGroup
            type="single"
            value={typeFilter}
            onValueChange={(v) => { if (v) setTypeFilter(v as 'all' | KindCategory); }}
            className="mb-3 pb-1 border-b border-ink/20 text-[10px]"
          >
            {([
              ['all', 'All'],
              ['video', 'Videos'],
              ['social', 'Socials'],
              ['article', 'Articles'],
              ['other', 'Other'],
            ] as const).map(([key, label]) => (
              <ToggleGroupItem key={key} value={key} variant="tab">
                {label} ({catCounts[key]})
              </ToggleGroupItem>
            ))}
          </ToggleGroup>

          {/* Multi-select action bar */}
          {selectedCount > 0 && (
            <div className="flex items-center gap-2 mb-2 px-2 py-1.5 bg-ink text-paper font-mono text-xs uppercase tracking-widest">
              <span className="font-bold">{selectedCount} selected</span>
              <span className="opacity-50 normal-case tracking-normal">— drag to move, or</span>
              <DropdownMenu>
                <DropdownMenuTrigger
                  className="inline-flex items-center gap-1 bg-paper text-ink px-2 py-0.5 hover:bg-rust hover:text-paper transition-colors focus:outline-none"
                  aria-label="Move selected to block"
                >
                  Move to…
                  <Icon name="expand" className="text-sm leading-none" />
                </DropdownMenuTrigger>
                <DropdownMenuContent align="start">
                  <DropdownMenuLabel>Move to</DropdownMenuLabel>
                  <DropdownMenuItem onSelect={() => moveSelectedTo('ungrouped')}>
                    Ungrouped
                  </DropdownMenuItem>
                  {segments.length > 0 && <DropdownMenuSeparator />}
                  {segments.map((s) => (
                    <DropdownMenuItem key={s.id} onSelect={() => moveSelectedTo(s.id)}>
                      {s.name}
                    </DropdownMenuItem>
                  ))}
                </DropdownMenuContent>
              </DropdownMenu>
              <SaveToListMenu
                trigger={
                  <button className="inline-flex items-center gap-1 bg-paper text-ink px-2 py-0.5 hover:bg-rust hover:text-paper transition-colors focus:outline-none">
                    Save to…
                  </button>
                }
                onSave={(listId) =>
                  saveToShelf(listId, orderedQueue.filter((s) => selectedIds.has(s.id)).map((s) => s.id))
                }
              />
              <button onClick={clearSelection} className="ml-auto underline hover:opacity-70">
                Clear
              </button>
            </div>
          )}

          <div className="flex-1 overflow-y-auto">
            <DndContext
              sensors={sensors}
              collisionDetection={closestCorners}
              measuring={{ droppable: { strategy: MeasuringStrategy.Always } }}
              onDragStart={handleDragStart}
              onDragOver={handleDragOver}
              onDragEnd={handleDragEnd}
              onDragCancel={endDrag}
            >
              <SortableContext items={visibleBlockIds} strategy={verticalListSortingStrategy}>
                {blocks.map((b) => {
                  const filtering = typeFilter !== 'all';
                  if (b.segment === null) {
                    // Ungrouped block. Only gets a header (and drag handle) once
                    // at least one segment exists; otherwise renders flat.
                    const hasSegments = segments.length > 0;
                    const items = filterItems(containerItems('ungrouped'));
                    if (filtering && hasSegments && items.length === 0) return null;
                    return (
                      <SegmentBlock
                        key="ungrouped"
                        containerId="ungrouped"
                        title={hasSegments ? 'Ungrouped' : null}
                        editable={false}
                        collapsed={ungroupedCollapsed}
                        items={items}
                        filtering={filtering}
                        activeId={activeId}
                        draggingSourceContainer={draggingSourceContainer}
                        overContainerId={overContainer}
                        sortable={hasSegments}
                        selectedIds={selectedIds}
                        onSelectItem={activateItem}
                        onRemoveItem={removeFromQueue}
                        onToggleSelect={toggleSelect}
                        onToggleCollapse={hasSegments ? () => setUngroupedCollapsed((c) => !c) : undefined}
                        onClearItems={hasSegments ? () => clearBlock('ungrouped', 'the Ungrouped list') : undefined}
                        onSaveToShelf={hasSegments
                          ? (listId) => saveToShelf(listId, containerItems('ungrouped').map((s) => s.id))
                          : undefined}
                      />
                    );
                  }
                  const seg = b.segment;
                  const items = filterItems(containerItems(seg.id));
                  // Hide segments with nothing matching the active filter.
                  if (filtering && items.length === 0) return null;
                  return (
                    <SegmentBlock
                      key={seg.id}
                      containerId={seg.id}
                      title={editingSegment?.id === seg.id ? editingSegment.name : seg.name}
                      editable
                      collapsed={seg.collapsed}
                      items={items}
                      filtering={filtering}
                      activeId={activeId}
                      draggingSourceContainer={draggingSourceContainer}
                      overContainerId={overContainer}
                      sortable
                      selectedIds={selectedIds}
                      onSelectItem={activateItem}
                      onRemoveItem={removeFromQueue}
                      onToggleSelect={toggleSelect}
                      onRenameLocal={(name) => renameSegmentLocal(seg.id, name)}
                      onRenameCommit={() => commitRename(seg.id)}
                      onToggleCollapse={() => toggleCollapse(seg)}
                      onDelete={() => deleteSegment(seg.id)}
                      onClearItems={() => clearBlock(seg.id, `“${seg.name}”`)}
                      onSaveToShelf={(listId) => saveToShelf(listId, containerItems(seg.id).map((s) => s.id))}
                    />
                  );
                })}
              </SortableContext>
              <DragOverlay>
                {activeDragItem ? (
                  <div className="relative w-[300px]">
                    {dragCount > 1 && (
                      <>
                        <div className="absolute inset-0 translate-x-1.5 translate-y-1.5 card-paper bg-paper" />
                        <div className="absolute inset-0 translate-x-0.5 translate-y-0.5 card-paper bg-paper" />
                      </>
                    )}
                    <div className="relative card-paper p-2 shadow-lg bg-paper opacity-95 cursor-grabbing">
                      <div className="font-mono text-xs uppercase tracking-widest text-ink/60 mb-1">
                        {activeDragItem.kind.replace('_', ' ')}
                        {activeDragItem.duration_seconds ? ` · ${formatDuration(activeDragItem.duration_seconds)}` : ''}
                      </div>
                      <div className="font-display text-base font-bold leading-tight line-clamp-2">
                        {activeDragItem.title || activeDragItem.url}
                      </div>
                    </div>
                    {dragCount > 1 && (
                      <span className="absolute -top-2 -right-2 z-10 min-w-[1.5rem] h-6 px-1.5 flex items-center justify-center rounded-full bg-rust text-paper font-mono text-xs font-bold shadow">
                        {dragCount}
                      </span>
                    )}
                  </div>
                ) : activeDragBlock ? (
                  <div className="bg-ink/10 border border-ink/30 shadow-lg px-2 py-1.5 w-[300px] opacity-95 cursor-grabbing font-mono text-xs uppercase tracking-widest font-bold text-ink/70">
                    ⠿ {activeDragBlock.segment ? activeDragBlock.segment.name : 'Ungrouped'}
                  </div>
                ) : null}
              </DragOverlay>
            </DndContext>
          </div>
        </aside>
      </main>
    </div>
    )}
    </>
  );
}
