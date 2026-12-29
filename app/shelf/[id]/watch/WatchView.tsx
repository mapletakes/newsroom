'use client';

// Watching a shelf together: one player that everyone on the shelf controls,
// next to the list everyone can add to and pick from. Ordering, notes and
// segments are edited on the shelf page itself.

import { useCallback, useEffect, useMemo, useState } from 'react';
import Link from 'next/link';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import { AppHeader } from '@/components/AppHeader';
import { Button } from '@/components/ui/button';
import { Icon } from '@/components/ui/icon';
import { Input } from '@/components/ui/input';
import { Skeleton } from '@/components/ui/skeleton';
import { queryKeys } from '@/lib/query-keys';
import { byPosition } from '@/lib/reorder';
import { thumbSrc } from '@/lib/thumb';
import { formatDuration } from '@/lib/url';
import { useRealtimeChannel } from '@/lib/use-realtime-channel';
import { useShelfWatch, type ShelfWatch } from '@/lib/use-shelf-watch';
import { cn } from '@/lib/utils';
import { watchableVideoId } from '@/lib/watch-shared';
import { fetchShelf, save, ShelfGone, type ShelfData } from '../shelf-query';
import type { ShelfItem } from '../SortableItemRow';
import { WatchPlayer } from './WatchPlayer';

function listNames(names: string[]): string {
  const unique = [...new Set(names)];
  return unique.length < 2 ? (unique[0] ?? '') : `${unique.slice(0, -1).join(', ')} and ${unique.at(-1)}`;
}

/** The shelf's blocks in the order the shelf page shows them. */
function inShelfOrder(data: ShelfData): { id: string; name: string | null; items: ShelfItem[] }[] {
  const known = new Set(data.segments.map((s) => s.id));
  return [
    { id: 'ungrouped', name: null, position: data.list.ungrouped_position ?? 0 },
    ...data.segments.map((s) => ({ id: s.id, name: s.name as string | null, position: s.position })),
  ]
    .sort((a, b) => a.position - b.position)
    .map((b) => ({
      id: b.id,
      name: b.name,
      items: data.items
        .filter((i) => (b.name === null ? !i.segment_id || !known.has(i.segment_id) : i.segment_id === b.id))
        .sort(byPosition),
    }))
    .filter((b) => b.items.length > 0);
}

export function WatchView({ shelfId, displayName }: { shelfId: string; displayName: string }) {
  const queryClient = useQueryClient();
  const shelfKey = queryKeys.shelf(shelfId);
  const refetchShelf = useCallback(
    () => void queryClient.invalidateQueries({ queryKey: queryKeys.shelf(shelfId) }),
    [queryClient, shelfId],
  );

  const { data, error } = useQuery({
    queryKey: shelfKey,
    queryFn: () => fetchShelf(shelfId),
    refetchInterval: 30000,
    retry: (n, err) => !(err instanceof ShelfGone) && n < 3,
  });
  useRealtimeChannel(`shelf:${shelfId}`, refetchShelf);

  // Losing access shows up in the shelf query, which says so properly.
  const watch = useShelfWatch(shelfId, refetchShelf);
  const { joined, join, pick, state } = watch;

  // Browsers only let a page start video by itself once the person has clicked
  // in it. Coming from the shelf's button that's done; after a reload, or from
  // a link, ask for the click up front instead of failing when someone else
  // presses play.
  useEffect(() => {
    if (navigator.userActivation?.hasBeenActive) join();
  }, [join]);

  const blocks = useMemo(() => (data ? inShelfOrder(data) : []), [data]);
  const ordered = useMemo(() => blocks.flatMap((b) => b.items), [blocks]);
  const itemId = state?.itemId ?? null;
  const current = ordered.find((i) => i.id === itemId) ?? null;
  const videoId = current ? watchableVideoId(current) : null;

  // Someone put on a video they'd only just added.
  const missing = data && itemId && !current ? itemId : null;
  useEffect(() => {
    if (missing) refetchShelf();
  }, [missing, refetchShelf]);

  const next = useMemo(() => {
    const at = ordered.findIndex((i) => i.id === itemId);
    return ordered.slice(at + 1).find((i) => !i.watched_at && watchableVideoId(i)) ?? null;
  }, [ordered, itemId]);

  // Tied to the video it's about, so switching clears it.
  const [blockedOn, setBlockedOn] = useState<string | null>(null);
  const onBlocked = useCallback((blocked: boolean) => setBlockedOn(blocked ? itemId : null), [itemId]);

  const setItems = (change: (items: ShelfItem[]) => ShelfItem[]) =>
    queryClient.setQueryData<ShelfData>(shelfKey, (prev) => (prev ? { ...prev, items: change(prev.items) } : prev));
  const notSaved = () => {
    toast.error('That change was not saved');
    refetchShelf();
  };

  const watched = useMutation({
    mutationFn: (v: { id: string; watched: boolean }) =>
      save(`/api/lists/${shelfId}/items/${v.id}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ watched: v.watched }),
      }),
    onMutate: (v) =>
      setItems((items) =>
        items.map((i) => (i.id === v.id ? { ...i, watched_at: v.watched ? new Date().toISOString() : null } : i)),
      ),
    onError: notSaved,
  });

  const remove = useMutation({
    mutationFn: (id: string) => save(`/api/lists/${shelfId}/items/${id}`, { method: 'DELETE' }),
    onMutate: (id) => setItems((items) => items.filter((i) => i.id !== id)),
    onError: notSaved,
  });

  const [url, setUrl] = useState('');
  const add = useMutation({
    mutationFn: async (link: string) => {
      const r = await fetch(`/api/lists/${shelfId}/items`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ url: link }),
      });
      if (!r.ok) throw new Error('Failed to add');
      return r.json();
    },
    onSuccess: (r) => {
      setUrl('');
      if (r.added > 0) refetchShelf();
      else toast('Already on this shelf');
    },
    onError: () => toast.error('Could not add that link'),
  });

  if (error instanceof ShelfGone) {
    return (
      <main className="min-h-screen px-6 py-24 text-center">
        <p className="font-display text-3xl mb-3">You can&apos;t open this shelf anymore.</p>
        <p className="text-ink/60 mb-6">It was deleted, or its owner stopped sharing it with you.</p>
        <Link href="/shelf" className="underline hover:text-rust">Back to The Shelf</Link>
      </main>
    );
  }

  return (
    <div className="min-h-screen flex flex-col">
      <AppHeader
        className="border-b-2 border-ink px-6 py-3 gap-6"
        section="watch together"
        right={
          <>
            <Link href={`/shelf/${shelfId}`} className="underline hover:text-rust">← Back to the shelf</Link>
            <span>{displayName}</span>
          </>
        }
      />

      <main className="flex-1 px-6 py-6 grid gap-6 lg:grid-cols-[minmax(0,1fr)_22rem] items-start max-w-[110rem] w-full mx-auto">
        <section aria-label="Shared video">
          <div className="aspect-video max-h-[75vh] mx-auto bg-black text-white">
            {!joined ? (
              <Centered>
                <p className="mb-4">Everyone here shares one player.</p>
                <Button variant="moss" onClick={join} disabled={watch.joining}>
                  {watch.joining ? 'Joining…' : 'Join'}
                </Button>
              </Centered>
            ) : current && videoId ? (
              <WatchPlayer
                key={current.id}
                videoId={videoId}
                itemId={current.id}
                watch={watch}
                onBlocked={onBlocked}
                onWatched={() => {
                  if (!current.watched_at) watched.mutate({ id: current.id, watched: true });
                }}
              />
            ) : (
              <Centered>
                <p>{missing ? 'Loading…' : 'Pick a video from the list to put it on for everyone.'}</p>
              </Centered>
            )}
          </div>

          {joined && (
            <div className="flex items-center gap-3 flex-wrap mt-3" role="status">
              <Status watch={watch} hasVideo={!!videoId} blocked={!!itemId && blockedOn === itemId} />
              {next && (
                <Button variant="outline" size="sm" className="ml-auto" onClick={() => pick(next.id)}>
                  Next video →
                </Button>
              )}
            </div>
          )}

          {joined && current && (
            <div className="mt-4">
              <h1 className="font-display text-2xl font-bold leading-tight">{current.title || current.url}</h1>
              <p className="font-mono text-xs text-ink/50 mt-1">
                {current.publisher}
                {current.added_by && <> · added by {current.added_by}</>}
              </p>
              {current.note && <p className="border-l-2 border-ochre bg-ochre/10 px-3 py-1.5 text-sm mt-3">{current.note}</p>}
            </div>
          )}
        </section>

        <aside aria-label="Videos on this shelf" className="min-w-0">
          <h2 className="font-display text-xl font-bold mb-3 truncate">{data?.list.name ?? ' '}</h2>
          <form
            className="flex gap-2 mb-4"
            onSubmit={(e) => {
              e.preventDefault();
              if (url.trim() && !add.isPending) add.mutate(url.trim());
            }}
          >
            <Input
              type="url"
              value={url}
              onChange={(e) => setUrl(e.target.value)}
              placeholder="Paste a YouTube link…"
              aria-label="Add a link"
              className="flex-1 min-w-0"
              disabled={add.isPending}
            />
            <Button type="submit" disabled={add.isPending || !url.trim()}>
              {add.isPending ? '…' : 'Add'}
            </Button>
          </form>

          {!data ? (
            <Skeleton className="h-48 w-full" />
          ) : ordered.length === 0 ? (
            <p className="text-sm text-ink/60">Nothing here yet. Paste a link above.</p>
          ) : (
            <div className="space-y-4 lg:max-h-[75vh] lg:overflow-y-auto">
              {blocks.map((b) => (
                <div key={b.id}>
                  {b.name !== null && (
                    <h3 className="font-mono text-xs uppercase tracking-widest text-ink/60 mb-1">{b.name}</h3>
                  )}
                  <ul className="space-y-1">
                    {b.items.map((item) => (
                      <Row
                        key={item.id}
                        item={item}
                        current={joined && item.id === itemId}
                        canPick={joined}
                        onPick={() => pick(item.id)}
                        onWatched={(w) => watched.mutate({ id: item.id, watched: w })}
                        onRemove={() => remove.mutate(item.id)}
                      />
                    ))}
                  </ul>
                </div>
              ))}
            </div>
          )}
        </aside>
      </main>
    </div>
  );
}

function Centered({ children }: { children: React.ReactNode }) {
  return <div className="w-full h-full flex flex-col items-center justify-center text-center p-6">{children}</div>;
}

function Status({ watch, hasVideo, blocked }: { watch: ShelfWatch; hasVideo: boolean; blocked: boolean }) {
  const { others, state } = watch;
  let text = '';
  if (blocked) text = "Your video hasn't started. Press play on it to catch up.";
  else if (hasVideo && state) {
    if (state.playing) text = state.by ? `Playing, last changed by ${state.by}.` : 'Playing.';
    else if (state.position > 0) text = state.by ? `Paused, last changed by ${state.by}.` : 'Paused where you left off.';
    else text = `${state.by ? `${state.by} put this on. ` : ''}It starts for everyone when anyone presses play.`;
  }
  return (
    <>
      <span className="flex items-center gap-1.5 font-mono text-xs uppercase tracking-widest font-bold text-moss">
        <span className="inline-block w-1.5 h-1.5 rounded-full bg-moss" />
        {others.length ? `Watching with ${listNames(others)}` : 'Only you so far'}
      </span>
      <span className={blocked ? 'text-sm text-rust font-bold' : 'text-xs text-ink/70'}>{text}</span>
    </>
  );
}

function Row({
  item,
  current,
  canPick,
  onPick,
  onWatched,
  onRemove,
}: {
  item: ShelfItem;
  current: boolean;
  canPick: boolean;
  onPick: () => void;
  onWatched: (watched: boolean) => void;
  onRemove: () => void;
}) {
  const playable = watchableVideoId(item) !== null;
  const title = item.title || item.url;
  const body = (
    <>
      {item.thumbnail_url ? (
        <img src={thumbSrc('l', item.id, item.thumbnail_url)} alt="" loading="lazy" className="shrink-0 w-20 aspect-video object-cover" />
      ) : (
        <span className="shrink-0 w-20 aspect-video bg-ink/10" />
      )}
      <span className="min-w-0">
        <span className="block text-sm font-bold leading-snug line-clamp-2 break-words">{title}</span>
        <span className="block font-mono text-[11px] text-ink/60">
          {current ? 'On now' : !playable ? 'Opens in a new tab ↗' : item.duration_seconds ? formatDuration(item.duration_seconds) : ''}
        </span>
      </span>
    </>
  );
  const main = 'flex gap-2 flex-1 min-w-0 text-left p-1.5';
  return (
    <li
      className={cn(
        'flex items-center gap-1 border',
        current ? 'border-moss bg-moss/10' : 'border-transparent hover:border-ink/30',
        item.watched_at && !current && 'opacity-60',
      )}
    >
      {playable ? (
        <button type="button" onClick={onPick} disabled={!canPick || current} aria-current={current || undefined} className={main}>
          {body}
        </button>
      ) : (
        <a href={item.url} target="_blank" rel="noreferrer" className={main}>
          {body}
        </a>
      )}
      <button
        type="button"
        onClick={() => onWatched(!item.watched_at)}
        aria-pressed={!!item.watched_at}
        aria-label={`Watched: ${title}`}
        title={item.watched_at ? 'Watched. Click to unmark.' : 'Mark as watched'}
        className={cn('shrink-0 px-1.5 py-2', item.watched_at ? 'text-moss' : 'text-ink/25 hover:text-ink')}
      >
        ✓
      </button>
      <button
        type="button"
        onClick={onRemove}
        aria-label={`Remove ${title}`}
        className="shrink-0 px-1.5 py-2 text-ink/25 hover:text-rust"
      >
        <Icon name="remove" className="text-base" />
      </button>
    </li>
  );
}
