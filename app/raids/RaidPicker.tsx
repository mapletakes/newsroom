'use client';

import { useMemo, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { toast } from 'sonner';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { queryKeys } from '@/lib/query-keys';
import {
  DEFAULT_COOLDOWN_DAYS,
  MAX_COOLDOWN_DAYS,
  weightedPick,
  type LiveCandidate,
  type RaidTag,
} from '@/lib/raids-shared';
import { relativeTime } from '@/lib/url';
import { useDebouncedValue } from '@/lib/use-debounced-value';
import { Avatar } from './RaidChannels';
import { fetchPicker } from './raids-api';
import { TagChip } from './TagChip';

// Who's live changes slowly enough that a minute-old answer is fine, and each
// check asks Twitch, so it isn't repeated on every click.
const STALE_MS = 60_000;

/** "1h 20m" since the stream started. */
export function liveFor(startedAt: string | null, now = Date.now()): string | null {
  if (!startedAt) return null;
  const mins = Math.floor((now - Date.parse(startedAt)) / 60_000);
  if (!Number.isFinite(mins) || mins < 0) return null;
  if (mins < 60) return `${mins}m`;
  const h = Math.floor(mins / 60);
  const m = mins % 60;
  return m === 0 ? `${h}h` : `${h}h ${m}m`;
}

const plural = (n: number, one: string, many = `${one}s`) => `${n.toLocaleString()} ${n === 1 ? one : many}`;

function LiveLine({ c }: { c: LiveCandidate }) {
  const dur = liveFor(c.live.startedAt);
  return (
    <p className="text-sm text-ink/70">
      <span className="text-rust font-mono text-[10px] uppercase tracking-widest mr-1.5">● live</span>
      {c.live.category && <span className="font-medium">{c.live.category}</span>}
      {c.live.category && ' · '}
      {plural(c.live.viewers, 'viewer')}
      {dur && ` · for ${dur}`}
    </p>
  );
}

const lastRaid = (c: LiveCandidate) =>
  c.channel.timesOut > 0
    ? `We last raided them ${relativeTime(c.channel.lastOutAt)} (${plural(c.channel.timesOut, 'time')} in all)`
    : 'We’ve never raided them';

async function copyRaid(login: string) {
  const text = `/raid ${login}`;
  try {
    await navigator.clipboard.writeText(text);
    toast.success(`Copied “${text}”`);
  } catch {
    toast.error(`Couldn’t copy. Type “${text}” in chat.`);
  }
}

function PickCard({
  c,
  tagsById,
  onAnother,
  canAnother,
}: {
  c: LiveCandidate;
  tagsById: Map<string, RaidTag>;
  onAnother: () => void;
  canAnother: boolean;
}) {
  const tags = c.channel.tagIds.map((id) => tagsById.get(id)).filter((t): t is RaidTag => !!t);
  return (
    <section className="border-2 border-ink p-4 space-y-3" aria-live="polite">
      <div className="flex items-start gap-4">
        <Avatar channel={c.channel} large />
        <div className="flex-1 min-w-0 space-y-1">
          <p className="flex flex-wrap items-center gap-2">
            <a
              href={`https://twitch.tv/${encodeURIComponent(c.channel.login)}`}
              target="_blank"
              rel="noopener noreferrer"
              className="font-display text-2xl font-bold underline hover:text-rust"
            >
              {c.channel.displayName}
            </a>
            {tags.map((t) => (
              <TagChip key={t.id} tag={t} />
            ))}
          </p>
          <LiveLine c={c} />
          {c.live.title && <p className="text-sm text-ink/60">{c.live.title}</p>}
          <p className="text-xs text-ink/50">{lastRaid(c)}</p>
          {c.channel.notes && <p className="text-sm border-l-2 border-ink/20 pl-2 mt-2">{c.channel.notes}</p>}
        </div>
      </div>
      <div className="flex flex-wrap gap-2">
        <Button size="sm" onClick={() => copyRaid(c.channel.login)}>
          Copy /raid {c.channel.login}
        </Button>
        <Button size="sm" variant="outline" disabled={!canAnother} onClick={onAnother}>
          Pick another
        </Button>
      </div>
    </section>
  );
}

/** Pick a live channel to raid: by tag, skipping recent raids and channels
 *  marked "don't suggest", favouring channels we haven't raided in longer. */
export function RaidPicker({ tags }: { tags: RaidTag[] }) {
  const [tagIds, setTagIds] = useState<string[]>([]);
  const [cooldownText, setCooldownText] = useState(String(DEFAULT_COOLDOWN_DAYS));
  const [pickedId, setPickedId] = useState<string | null>(null);
  const [passed, setPassed] = useState<string[]>([]);

  const tagsById = useMemo(() => new Map(tags.map((t) => [t.id, t])), [tags]);
  // Tags deleted elsewhere drop out of the selection.
  const activeTags = useMemo(() => tagIds.filter((id) => tagsById.has(id)), [tagIds, tagsById]);

  const parsed = Number(cooldownText);
  const cooldownValid = cooldownText !== '' && Number.isInteger(parsed) && parsed >= 0 && parsed <= MAX_COOLDOWN_DAYS;
  const cooldown = useDebouncedValue(cooldownValid ? parsed : DEFAULT_COOLDOWN_DAYS, 500);
  const tagsKey = useDebouncedValue(activeTags, 300);

  const query = useQuery({
    queryKey: queryKeys.raidPicker(tagsKey, cooldown),
    queryFn: () => fetchPicker(tagsKey, cooldown),
    staleTime: STALE_MS,
    refetchOnWindowFocus: false,
    retry: false,
  });

  const candidates = useMemo(() => query.data?.candidates ?? [], [query.data]);
  const picked = candidates.find((c) => c.channel.id === pickedId) ?? null;

  const resetPick = () => {
    setPickedId(null);
    setPassed([]);
  };

  const pick = () => {
    // Skip channels already passed over this round; once everyone has been,
    // start the round again (still never the one on screen).
    const skip = new Set(passed);
    if (pickedId) skip.add(pickedId);
    let pool = candidates.filter((c) => !skip.has(c.channel.id));
    let nextPassed = pickedId ? [...passed, pickedId] : passed;
    if (pool.length === 0) {
      pool = candidates.filter((c) => c.channel.id !== pickedId);
      nextPassed = pickedId ? [pickedId] : [];
    }
    const choice = weightedPick(pool, Math.random());
    setPassed(nextPassed);
    setPickedId(choice?.channel.id ?? null);
  };

  const toggleTag = (id: string) => {
    resetPick();
    setTagIds((cur) => (cur.includes(id) ? cur.filter((t) => t !== id) : [...cur, id]));
  };

  const data = query.data;
  const tagNames = activeTags.map((id) => tagsById.get(id)?.name).filter(Boolean).join(' or ');

  return (
    <div className="space-y-5">
      <section className="space-y-3">
        <div>
          <p className="font-mono text-[10px] uppercase tracking-widest text-ink/60 mb-1.5">Looking for</p>
          {tags.length === 0 ? (
            <p className="text-sm text-ink/50">
              No tags yet. Tag channels on the Channels tab to narrow this down; for now it picks from everyone.
            </p>
          ) : (
            <div className="flex flex-wrap gap-1.5" aria-label="Tags to pick from">
              <TagChip
                tag={{ name: 'Any', color: 'ink' }}
                selected={activeTags.length === 0}
                onClick={() => {
                  resetPick();
                  setTagIds([]);
                }}
              />
              {tags.map((t) => (
                <TagChip key={t.id} tag={t} selected={activeTags.includes(t.id)} onClick={() => toggleTag(t.id)} />
              ))}
            </div>
          )}
        </div>
        <label className="flex flex-wrap items-center gap-2 text-sm">
          Skip channels we raided in the last
          <Input
            type="number"
            min={0}
            max={MAX_COOLDOWN_DAYS}
            value={cooldownText}
            onChange={(e) => {
              resetPick();
              setCooldownText(e.target.value);
            }}
            aria-invalid={!cooldownValid}
            className="w-16"
          />
          days
        </label>
      </section>

      {query.isPending ? (
        <p className="text-sm text-ink/50">Checking who&apos;s live…</p>
      ) : query.error ? (
        <div className="border-2 border-rust text-rust p-3 text-sm space-y-2" role="alert">
          <p>{(query.error as Error).message}</p>
          <Button size="xs" variant="outline" onClick={() => query.refetch()}>
            Try again
          </Button>
        </div>
      ) : data ? (
        <>
          <p className="text-sm text-ink/60">
            {data.matched === 0
              ? tagNames
                ? `No channels are tagged ${tagNames}.`
                : 'No channels in the directory yet.'
              : `${plural(data.candidates.length, 'channel')} live and ready` +
                ` out of ${plural(data.matched, tagNames ? 'tagged channel' : 'channel')}` +
                [
                  data.skipped.cooldown > 0 && `${data.skipped.cooldown} raided recently`,
                  data.skipped.noSuggest > 0 && `${data.skipped.noSuggest} not suggested`,
                  data.skipped.offline > 0 && `${data.skipped.offline} offline`,
                ]
                  .filter(Boolean)
                  .map((s) => ` · ${s}`)
                  .join('')}
            <span className="text-ink/40"> · checked {relativeTime(data.checkedAt)}</span>{' '}
            <button
              type="button"
              className="underline hover:text-rust disabled:opacity-50"
              disabled={query.isFetching}
              onClick={() => query.refetch()}
            >
              {query.isFetching ? 'checking…' : 'check again'}
            </button>
          </p>

          {picked ? (
            <PickCard c={picked} tagsById={tagsById} onAnother={pick} canAnother={candidates.length > 1} />
          ) : (
            <Button size="lg" disabled={candidates.length === 0} onClick={pick}>
              {candidates.length === 0 ? 'Nobody to pick right now' : 'Pick a raid for me'}
            </Button>
          )}

          {candidates.length > 0 && (
            <section>
              <h2 className="font-mono text-xs uppercase tracking-widest text-ink/60 mb-2">
                Everyone live, longest since our last raid first
              </h2>
              <ul className="divide-y divide-ink/10 border-y border-ink/10">
                {candidates.map((c) => (
                  <li key={c.channel.id} className="flex items-center gap-3 py-2">
                    <Avatar channel={c.channel} />
                    <div className="flex-1 min-w-0">
                      <p>
                        <a
                          href={`https://twitch.tv/${encodeURIComponent(c.channel.login)}`}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="font-medium underline hover:text-rust"
                        >
                          {c.channel.displayName}
                        </a>
                      </p>
                      <LiveLine c={c} />
                      <p className="text-xs text-ink/50">{lastRaid(c)}</p>
                    </div>
                    <Button size="xs" variant="outline" onClick={() => copyRaid(c.channel.login)}>
                      Copy /raid
                    </Button>
                  </li>
                ))}
              </ul>
            </section>
          )}
        </>
      ) : null}
    </div>
  );
}
