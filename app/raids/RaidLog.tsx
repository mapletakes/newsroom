'use client';

import { useMemo, useState } from 'react';
import { useInfiniteQuery } from '@tanstack/react-query';
import { Button } from '@/components/ui/button';
import { queryKeys } from '@/lib/query-keys';
import {
  SUMMARY_DAYS,
  type RaidFilter,
  type RaidRecord,
  type RaidTag,
  type RaidsPage,
} from '@/lib/raids-shared';
import { formatDateTime, relativeTime } from '@/lib/url';
import { TagChip } from './TagChip';

// Backstop for a dropped realtime subscription; pings are the normal path.
const POLL_MS = 60_000;

const FILTERS: { key: RaidFilter; label: string }[] = [
  { key: 'all', label: 'All' },
  { key: 'in', label: 'Incoming' },
  { key: 'out', label: 'Outgoing' },
];

async function fetchPage(filter: RaidFilter, tag: string | null, cursor: string | null): Promise<RaidsPage> {
  const u = new URLSearchParams({ direction: filter });
  if (tag) u.set('tag', tag);
  if (cursor) u.set('cursor', cursor);
  const r = await fetch(`/api/raids?${u}`, { cache: 'no-store' });
  if (!r.ok) throw new Error(`Couldn't load raids (${r.status})`);
  return r.json();
}

const plural = (n: number, one: string, many = `${one}s`) => `${n.toLocaleString()} ${n === 1 ? one : many}`;

function RaidRow({ raid, tagsById }: { raid: RaidRecord; tagsById: Map<string, RaidTag> }) {
  const incoming = raid.direction === 'in';
  const tags = raid.channel.tagIds.map((id) => tagsById.get(id)).filter((t): t is RaidTag => !!t);
  return (
    <li className="flex items-start gap-3 py-3">
      <span
        className={
          'shrink-0 w-20 font-mono text-[10px] uppercase tracking-widest pt-1 ' + (incoming ? 'text-moss' : 'text-ochre')
        }
      >
        {incoming ? '← Incoming' : 'Outgoing →'}
      </span>
      <div className="flex-1 min-w-0">
        <p className="flex flex-wrap items-center gap-x-1.5 gap-y-1">
          <span>
            {incoming ? '' : 'to '}
            <a
              href={`https://twitch.tv/${encodeURIComponent(raid.channel.login)}`}
              target="_blank"
              rel="noopener noreferrer"
              className="font-medium underline hover:text-rust"
            >
              {raid.channel.displayName}
            </a>
            {incoming ? ' raided with ' : ' with '}
            <span className="font-medium">{plural(raid.viewers, 'viewer')}</span>
          </span>
          {tags.map((t) => (
            <TagChip key={t.id} tag={t} />
          ))}
        </p>
        {(raid.category || raid.streamTitle) && (
          <p className="text-sm text-ink/60 truncate">
            {raid.category && <span className="font-medium">{raid.category}</span>}
            {raid.category && raid.streamTitle && ' · '}
            {raid.streamTitle}
          </p>
        )}
      </div>
      <time
        dateTime={raid.occurredAt}
        title={formatDateTime(raid.occurredAt)}
        className="shrink-0 font-mono text-xs text-ink/50 pt-1"
      >
        {relativeTime(raid.occurredAt)}
      </time>
    </li>
  );
}

/** Every raid in and out, newest first, filtered by direction and tag. */
export function RaidLog({ tags }: { tags: RaidTag[] }) {
  const [filter, setFilter] = useState<RaidFilter>('all');
  const [tag, setTag] = useState<string | null>(null);
  const tagsById = useMemo(() => new Map(tags.map((t) => [t.id, t])), [tags]);
  // A tag deleted elsewhere drops out of the filter.
  const activeTag = tag && tagsById.has(tag) ? tag : null;

  const query = useInfiniteQuery({
    queryKey: queryKeys.raids(filter, activeTag),
    queryFn: ({ pageParam }) => fetchPage(filter, activeTag, pageParam),
    initialPageParam: null as string | null,
    getNextPageParam: (last) => last.nextCursor,
    refetchInterval: POLL_MS,
    refetchOnWindowFocus: true,
  });

  const first = query.data?.pages[0];
  const raids = query.data?.pages.flatMap((p) => p.raids) ?? [];
  const summary = first?.summary;
  const tagName = activeTag ? tagsById.get(activeTag)?.name : null;

  return (
    <div className="space-y-6">
      {query.error && <p className="text-rust">{(query.error as Error).message}</p>}

      {summary && (
        <section aria-label={`Last ${SUMMARY_DAYS} days`} className="grid grid-cols-2 gap-3">
          <div className="border-2 border-ink/20 p-3">
            <p className="font-mono text-[10px] uppercase tracking-widest text-ink/60">
              Incoming · last {SUMMARY_DAYS} days
            </p>
            <p className="font-display text-2xl font-bold">{plural(summary.inCount, 'raid')}</p>
            <p className="text-sm text-ink/60">{plural(summary.inViewers, 'viewer')} brought in</p>
          </div>
          <div className="border-2 border-ink/20 p-3">
            <p className="font-mono text-[10px] uppercase tracking-widest text-ink/60">
              Outgoing · last {SUMMARY_DAYS} days
            </p>
            <p className="font-display text-2xl font-bold">{plural(summary.outCount, 'raid')}</p>
            <p className="text-sm text-ink/60">{plural(summary.outViewers, 'viewer')} sent</p>
          </div>
        </section>
      )}

      <section>
        <div className="flex gap-2 mb-3" role="tablist" aria-label="Which raids">
          {FILTERS.map((f) => (
            <Button
              key={f.key}
              size="sm"
              role="tab"
              aria-selected={filter === f.key}
              variant={filter === f.key ? 'default' : 'outline'}
              onClick={() => setFilter(f.key)}
            >
              {f.label}
            </Button>
          ))}
        </div>
        {tags.length > 0 && (
          <div className="flex flex-wrap gap-1.5 mb-3" aria-label="Filter by tag">
            {tags.map((t) => (
              <TagChip
                key={t.id}
                tag={t}
                selected={activeTag === t.id}
                onClick={() => setTag(activeTag === t.id ? null : t.id)}
              />
            ))}
          </div>
        )}

        {query.isPending ? (
          <p className="text-sm text-ink/50">Loading…</p>
        ) : raids.length === 0 ? (
          <p className="text-sm text-ink/50">
            {tagName
              ? `No raids with channels tagged “${tagName}” yet.`
              : filter === 'all'
                ? 'No raids yet. Raids in and out of the channel show up here as they happen.'
                : filter === 'in'
                  ? 'No incoming raids yet.'
                  : 'No outgoing raids yet.'}
          </p>
        ) : (
          <ul className="divide-y divide-ink/10 border-y border-ink/10">
            {raids.map((r) => (
              <RaidRow key={r.id} raid={r} tagsById={tagsById} />
            ))}
          </ul>
        )}

        {query.hasNextPage && (
          <div className="mt-4 text-center">
            <Button
              variant="outline"
              size="sm"
              disabled={query.isFetchingNextPage}
              onClick={() => query.fetchNextPage()}
            >
              {query.isFetchingNextPage ? 'Loading…' : 'Show older raids'}
            </Button>
          </div>
        )}
      </section>
    </div>
  );
}
