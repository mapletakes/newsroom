'use client';

import { useMemo, useState } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import { Button } from '@/components/ui/button';
import { useConfirm } from '@/components/ui/confirm-dialog';
import { Input, Textarea } from '@/components/ui/input';
import { queryKeys } from '@/lib/query-keys';
import {
  CHANNEL_SORTS,
  NOTES_MAX,
  viewChannels,
  type ChannelSort,
  type RaidChannel,
  type RaidDirectory,
  type RaidTag,
  type TagFilter,
} from '@/lib/raids-shared';
import { relativeTime } from '@/lib/url';
import { addChannel, removeChannel, updateChannel } from './raids-api';
import { TagChip } from './TagChip';
import { TagManager } from './TagManager';

const times = (n: number) => (n === 1 ? 'once' : n === 2 ? 'twice' : `${n.toLocaleString()} times`);

export function Avatar({ channel, large }: { channel: RaidChannel; large?: boolean }) {
  const size = large ? 'w-16 h-16' : 'w-9 h-9';
  if (!channel.profileImageUrl) {
    return (
      <span className={`${size} shrink-0 bg-ink/10 flex items-center justify-center font-mono text-sm text-ink/50`}>
        {channel.displayName.slice(0, 1).toUpperCase()}
      </span>
    );
  }
  return (
    // Twitch's own image host only (lib/raids.ts twitchImageUrl); no optimizer.
    // eslint-disable-next-line @next/next/no-img-element
    <img
      src={channel.profileImageUrl}
      alt=""
      width={large ? 64 : 36}
      height={large ? 64 : 36}
      loading="lazy"
      referrerPolicy="no-referrer"
      className={`${size} shrink-0 object-cover`}
    />
  );
}

function ChannelEditor({ channel, tags }: { channel: RaidChannel; tags: RaidTag[] }) {
  const queryClient = useQueryClient();
  const { confirm, confirmDialog } = useConfirm();
  const [notes, setNotes] = useState(channel.notes);
  const refresh = () => {
    queryClient.invalidateQueries({ queryKey: queryKeys.raidDirectory() });
    queryClient.invalidateQueries({ queryKey: queryKeys.raids() });
  };

  const patch = useMutation({
    mutationFn: (p: { notes?: string; noSuggest?: boolean; tagIds?: string[] }) => updateChannel(channel.id, p),
    onSuccess: (_d, p) => {
      if (p.notes !== undefined) toast.success('Notes saved');
      refresh();
    },
    onError: (e: Error) => toast.error(e.message),
  });
  const remove = useMutation({
    mutationFn: () => removeChannel(channel.id),
    onSuccess: refresh,
    onError: (e: Error) => toast.error(e.message),
  });

  const toggleTag = (tagId: string) => {
    const next = channel.tagIds.includes(tagId)
      ? channel.tagIds.filter((t) => t !== tagId)
      : [...channel.tagIds, tagId];
    patch.mutate({ tagIds: next });
  };

  const canRemove = channel.timesIn + channel.timesOut === 0;

  return (
    <div className="mt-3 space-y-3 border-l-2 border-ink/20 pl-3">
      <div>
        <p className="font-mono text-[10px] uppercase tracking-widest text-ink/60 mb-1">Tags</p>
        {tags.length === 0 ? (
          <p className="text-sm text-ink/50">Add tags in “Manage tags” above first.</p>
        ) : (
          <div className="flex flex-wrap gap-1.5">
            {tags.map((t) => (
              <TagChip
                key={t.id}
                tag={t}
                selected={channel.tagIds.includes(t.id)}
                onClick={patch.isPending ? undefined : () => toggleTag(t.id)}
              />
            ))}
          </div>
        )}
      </div>

      <form
        className="space-y-2"
        onSubmit={(e) => {
          e.preventDefault();
          patch.mutate({ notes });
        }}
      >
        <label className="block">
          <span className="font-mono text-[10px] uppercase tracking-widest text-ink/60">Notes</span>
          <Textarea
            value={notes}
            maxLength={NOTES_MAX}
            onChange={(e) => setNotes(e.target.value)}
            rows={2}
            className="w-full mt-1"
            placeholder="Schedule, what they stream, anything worth knowing before a raid"
          />
        </label>
        <Button size="xs" type="submit" disabled={notes === channel.notes || patch.isPending}>
          Save notes
        </Button>
      </form>

      <label className="flex items-center gap-2 text-sm">
        <input
          type="checkbox"
          checked={channel.noSuggest}
          disabled={patch.isPending}
          onChange={(e) => patch.mutate({ noSuggest: e.target.checked })}
        />
        Don&apos;t suggest this channel when picking a raid
      </label>

      {canRemove && (
        <Button
          size="xs"
          variant="outline"
          disabled={remove.isPending}
          onClick={async () => {
            const ok = await confirm({
              title: `Remove ${channel.displayName} from the directory?`,
              description: 'Their tags and notes go with them. You can add them again any time.',
              confirmText: 'Remove',
              destructive: true,
            });
            if (ok) remove.mutate();
          }}
        >
          Remove from directory
        </Button>
      )}
      {confirmDialog}
    </div>
  );
}

function ChannelRow({
  channel,
  tags,
  tagsById,
  open,
  onToggle,
}: {
  channel: RaidChannel;
  tags: RaidTag[];
  tagsById: Map<string, RaidTag>;
  open: boolean;
  onToggle: () => void;
}) {
  const own = channel.tagIds.map((id) => tagsById.get(id)).filter((t): t is RaidTag => !!t);
  return (
    <li className="py-3">
      <div className="flex items-start gap-3">
        <Avatar channel={channel} />
        <div className="flex-1 min-w-0">
          <p className="flex flex-wrap items-center gap-x-2 gap-y-1">
            <a
              href={`https://twitch.tv/${encodeURIComponent(channel.login)}`}
              target="_blank"
              rel="noopener noreferrer"
              className="font-medium underline hover:text-rust"
            >
              {channel.displayName}
            </a>
            {own.map((t) => (
              <TagChip key={t.id} tag={t} />
            ))}
            {channel.noSuggest && (
              <span className="font-mono text-[10px] uppercase tracking-widest text-ink/50">not suggested</span>
            )}
          </p>
          <p className="text-sm text-ink/70">
            {channel.timesOut > 0
              ? `We raided them ${times(channel.timesOut)}, last ${relativeTime(channel.lastOutAt)}`
              : 'Never raided by us'}
            {' · '}
            {channel.timesIn > 0
              ? `they raided us ${times(channel.timesIn)}, last ${relativeTime(channel.lastInAt)}`
              : 'never raided us'}
          </p>
          {channel.lastCategory && (
            <p className="text-xs text-ink/50">Last seen streaming {channel.lastCategory}</p>
          )}
          {channel.notes && !open && <p className="text-sm text-ink/60 mt-1 line-clamp-2">{channel.notes}</p>}
        </div>
        <Button size="xs" variant={open ? 'default' : 'outline'} onClick={onToggle} aria-expanded={open}>
          {open ? 'Done' : 'Edit'}
        </Button>
      </div>
      {open && <ChannelEditor channel={channel} tags={tags} />}
    </li>
  );
}

function AddChannel() {
  const queryClient = useQueryClient();
  const [login, setLogin] = useState('');
  const add = useMutation({
    mutationFn: () => addChannel(login),
    onSuccess: (c) => {
      setLogin('');
      toast.success(`${c.displayName} is in the directory`);
      queryClient.invalidateQueries({ queryKey: queryKeys.raidDirectory() });
    },
    onError: (e: Error) => toast.error(e.message),
  });
  return (
    <form
      className="flex gap-2"
      onSubmit={(e) => {
        e.preventDefault();
        if (login.trim()) add.mutate();
      }}
    >
      <Input
        value={login}
        onChange={(e) => setLogin(e.target.value)}
        placeholder="Twitch username or link"
        aria-label="Add a channel by Twitch username"
        className="flex-1 min-w-0"
      />
      <Button size="sm" type="submit" disabled={!login.trim() || add.isPending}>
        {add.isPending ? 'Adding…' : 'Add channel'}
      </Button>
    </form>
  );
}

/** Everyone the channel has raided or been raided by, plus channels added by
 *  hand: filter by tag, search, sort, and edit tags and notes. */
export function RaidChannels({ directory }: { directory: RaidDirectory | undefined }) {
  const [tag, setTag] = useState<TagFilter>(null);
  const [query, setQuery] = useState('');
  const [sort, setSort] = useState<ChannelSort>('last-out');
  const [openId, setOpenId] = useState<string | null>(null);
  const [managing, setManaging] = useState(false);

  const tags = useMemo(() => directory?.tags ?? [], [directory]);
  const tagsById = useMemo(() => new Map(tags.map((t) => [t.id, t])), [tags]);
  const counts = useMemo(() => {
    const m = new Map<string, number>();
    for (const c of directory?.channels ?? []) for (const id of c.tagIds) m.set(id, (m.get(id) ?? 0) + 1);
    return m;
  }, [directory]);
  // A tag deleted elsewhere drops out of the filter instead of matching nothing.
  const activeTag: TagFilter = tag && tag !== 'untagged' && !tagsById.has(tag) ? null : tag;
  const shown = useMemo(
    () => viewChannels(directory?.channels ?? [], { tag: activeTag, query, sort }),
    [directory, activeTag, query, sort],
  );

  if (!directory) return <p className="text-sm text-ink/50">Loading…</p>;

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-center gap-3">
        <div className="flex-1 min-w-[16rem]">
          <AddChannel />
        </div>
        <Button size="sm" variant={managing ? 'default' : 'outline'} onClick={() => setManaging((v) => !v)}>
          {managing ? 'Done with tags' : 'Manage tags'}
        </Button>
      </div>

      {managing && <TagManager tags={tags} counts={counts} />}

      <div className="space-y-3">
        <div className="flex flex-wrap gap-1.5" aria-label="Filter by tag">
          <TagChip tag={{ name: 'All', color: 'ink' }} selected={activeTag === null} onClick={() => setTag(null)} />
          {tags.map((t) => (
            <TagChip
              key={t.id}
              tag={{ name: `${t.name} · ${counts.get(t.id) ?? 0}`, color: t.color }}
              selected={activeTag === t.id}
              onClick={() => setTag(activeTag === t.id ? null : t.id)}
            />
          ))}
          {tags.length > 0 && (
            <TagChip
              tag={{ name: 'Untagged', color: 'slate' }}
              selected={activeTag === 'untagged'}
              onClick={() => setTag(activeTag === 'untagged' ? null : 'untagged')}
            />
          )}
        </div>
        <div className="flex flex-wrap gap-3">
          <Input
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Search names, categories, notes"
            aria-label="Search channels"
            className="flex-1 min-w-0"
          />
          <select
            value={sort}
            onChange={(e) => setSort(e.target.value as ChannelSort)}
            aria-label="Sort channels"
            className="border border-ink/30 bg-paper px-2 py-1.5 font-mono text-sm focus:outline-none focus:border-ink"
          >
            {CHANNEL_SORTS.map((s) => (
              <option key={s.key} value={s.key}>
                {s.label}
              </option>
            ))}
          </select>
        </div>
      </div>

      {directory.channels.length === 0 ? (
        <p className="text-sm text-ink/50">
          No channels yet. Everyone you raid or who raids you lands here, or add a channel above.
        </p>
      ) : shown.length === 0 ? (
        <p className="text-sm text-ink/50">No channels match.</p>
      ) : (
        <>
          <p className="font-mono text-[10px] uppercase tracking-widest text-ink/50">
            {shown.length} of {directory.channels.length} channels
          </p>
          <ul className="divide-y divide-ink/10 border-y border-ink/10">
            {shown.map((c) => (
              <ChannelRow
                key={c.id}
                channel={c}
                tags={tags}
                tagsById={tagsById}
                open={openId === c.id}
                onToggle={() => setOpenId(openId === c.id ? null : c.id)}
              />
            ))}
          </ul>
        </>
      )}
    </div>
  );
}
