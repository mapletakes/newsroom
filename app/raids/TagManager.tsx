'use client';

import { useState } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import { Button } from '@/components/ui/button';
import { useConfirm } from '@/components/ui/confirm-dialog';
import { Input } from '@/components/ui/input';
import { queryKeys } from '@/lib/query-keys';
import { TAG_CHIP, TAG_COLORS, TAG_NAME_MAX, type RaidTag, type TagColor } from '@/lib/raids-shared';
import { cn } from '@/lib/utils';
import { createTag, deleteTag, updateTag } from './raids-api';
import { TagChip } from './TagChip';

function ColorPicker({ value, onChange }: { value: TagColor | null; onChange: (c: TagColor | null) => void }) {
  return (
    <div className="flex gap-1" role="radiogroup" aria-label="Tag colour">
      {[null, ...TAG_COLORS].map((c) => (
        <button
          key={c ?? 'none'}
          type="button"
          role="radio"
          aria-checked={value === c}
          aria-label={c ?? 'plain'}
          title={c ?? 'plain'}
          onClick={() => onChange(c)}
          className={cn(
            'w-5 h-5',
            TAG_CHIP[c ?? 'none'],
            value === c ? 'ring-2 ring-offset-2 ring-ink ring-offset-paper' : 'opacity-70 hover:opacity-100',
          )}
        />
      ))}
    </div>
  );
}

function TagRow({ tag, count }: { tag: RaidTag; count: number }) {
  const queryClient = useQueryClient();
  const { confirm, confirmDialog } = useConfirm();
  const [editing, setEditing] = useState(false);
  const [name, setName] = useState(tag.name);
  const [color, setColor] = useState<TagColor | null>(tag.color);
  const refresh = () => queryClient.invalidateQueries({ queryKey: queryKeys.raidDirectory() });

  const save = useMutation({
    mutationFn: () => updateTag(tag.id, { name, color }),
    onSuccess: () => {
      setEditing(false);
      refresh();
    },
    onError: (e: Error) => toast.error(e.message),
  });
  const remove = useMutation({
    mutationFn: () => deleteTag(tag.id),
    onSuccess: () => {
      refresh();
      queryClient.invalidateQueries({ queryKey: queryKeys.raids() });
    },
    onError: (e: Error) => toast.error(e.message),
  });

  const askRemove = async () => {
    const ok = await confirm({
      title: `Delete the “${tag.name}” tag?`,
      description:
        count > 0
          ? `It comes off ${count} ${count === 1 ? 'channel' : 'channels'}. The channels themselves stay.`
          : 'No channels have it yet.',
      confirmText: 'Delete tag',
      destructive: true,
    });
    if (ok) remove.mutate();
  };

  if (!editing) {
    return (
      <li className="flex items-center gap-3 py-2">
        <TagChip tag={tag} />
        <span className="text-xs text-ink/50 flex-1">
          {count} {count === 1 ? 'channel' : 'channels'}
        </span>
        <Button size="xs" variant="outline" onClick={() => setEditing(true)}>
          Edit
        </Button>
        <Button size="xs" variant="outline" disabled={remove.isPending} onClick={askRemove}>
          Delete
        </Button>
        {confirmDialog}
      </li>
    );
  }

  return (
    <li className="py-2 space-y-2">
      <form
        className="flex flex-wrap items-center gap-3"
        onSubmit={(e) => {
          e.preventDefault();
          if (name.trim()) save.mutate();
        }}
      >
        <Input
          value={name}
          maxLength={TAG_NAME_MAX}
          onChange={(e) => setName(e.target.value)}
          aria-label="Tag name"
          className="w-40"
          autoFocus
        />
        <ColorPicker value={color} onChange={setColor} />
        <Button size="xs" type="submit" disabled={!name.trim() || save.isPending}>
          Save
        </Button>
        <Button
          size="xs"
          variant="outline"
          type="button"
          onClick={() => {
            setName(tag.name);
            setColor(tag.color);
            setEditing(false);
          }}
        >
          Cancel
        </Button>
      </form>
    </li>
  );
}

/** Create, rename, recolour and delete the channel's tags. */
export function TagManager({ tags, counts }: { tags: RaidTag[]; counts: Map<string, number> }) {
  const queryClient = useQueryClient();
  const [name, setName] = useState('');
  const [color, setColor] = useState<TagColor | null>(null);

  const create = useMutation({
    mutationFn: () => createTag(name, color),
    onSuccess: () => {
      setName('');
      queryClient.invalidateQueries({ queryKey: queryKeys.raidDirectory() });
    },
    onError: (e: Error) => toast.error(e.message),
  });

  return (
    <section className="border-2 border-ink/20 p-4 space-y-3">
      <h2 className="font-mono text-xs uppercase tracking-widest text-ink/60">Tags</h2>
      <form
        className="flex flex-wrap items-center gap-3"
        onSubmit={(e) => {
          e.preventDefault();
          if (name.trim()) create.mutate();
        }}
      >
        <Input
          value={name}
          maxLength={TAG_NAME_MAX}
          onChange={(e) => setName(e.target.value)}
          placeholder="New tag, e.g. animals"
          aria-label="New tag name"
          className="w-48"
        />
        <ColorPicker value={color} onChange={setColor} />
        <Button size="sm" type="submit" disabled={!name.trim() || create.isPending}>
          Add tag
        </Button>
      </form>
      {tags.length === 0 ? (
        <p className="text-sm text-ink/50">No tags yet. Add a few, then tag channels below.</p>
      ) : (
        <ul className="divide-y divide-ink/10">
          {tags.map((t) => (
            <TagRow key={t.id} tag={t} count={counts.get(t.id) ?? 0} />
          ))}
        </ul>
      )}
    </section>
  );
}
