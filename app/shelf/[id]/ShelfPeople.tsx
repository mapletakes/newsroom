'use client';

// Who else is on a shelf, and (for its owner) inviting and removing them.
// Someone invited sees the same line with a way to leave instead.

import { useState } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { useConfirm } from '@/components/ui/confirm-dialog';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from '@/components/ui/dialog';
import { queryKeys } from '@/lib/query-keys';
import type { ShelfMember } from '@/lib/shelf-access';

async function call(url: string, method: string, body: unknown = {}) {
  const r = await fetch(url, { method, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  if (!r.ok) throw new Error(`${method} ${url}: ${r.status}`);
  return r.json();
}

export function ShelfPeople({
  shelfId,
  role,
  canInvite,
  owner,
  members,
  inviteToken,
}: {
  shelfId: string;
  role: 'owner' | 'member';
  canInvite: boolean;
  owner: string | null;
  members: ShelfMember[];
  inviteToken: string | null;
}) {
  const queryClient = useQueryClient();
  const { confirm, confirmDialog } = useConfirm();
  const [copied, setCopied] = useState(false);
  const refresh = () => queryClient.invalidateQueries({ queryKey: queryKeys.shelf(shelfId) });

  const link = useMutation({
    mutationFn: (regenerate: boolean) => call(`/api/lists/${shelfId}/invite`, 'POST', { regenerate }),
    onSuccess: refresh,
    onError: () => toast.error('Could not make an invite link'),
  });
  const turnOff = useMutation({
    mutationFn: () => call(`/api/lists/${shelfId}/invite`, 'DELETE'),
    onSuccess: refresh,
    onError: () => toast.error('Could not turn the link off'),
  });
  const remove = useMutation({
    mutationFn: (memberId: string) => call(`/api/lists/${shelfId}/members`, 'DELETE', { memberId }),
    onSuccess: refresh,
    onError: () => toast.error('Could not remove them'),
  });
  const leave = useMutation({
    mutationFn: () => call(`/api/lists/${shelfId}/members`, 'DELETE'),
    onSuccess: () => {
      window.location.href = '/shelf';
    },
    onError: () => toast.error('Could not leave this shelf'),
  });

  const names = members.map((m) => m.name).join(', ');

  if (role === 'member') {
    return (
      <div className="flex items-center gap-3 mb-6 flex-wrap text-sm">
        {confirmDialog}
        <span>
          <strong>{owner}</strong>&rsquo;s shelf{members.length > 1 && <>, shared with {names}</>}
        </span>
        <button
          onClick={async () => {
            if (
              await confirm({
                title: 'Leave this shelf?',
                description: `You'll need a new invite from ${owner} to come back. What you added stays on it.`,
                confirmText: 'Leave',
                destructive: true,
              })
            )
              leave.mutate();
          }}
          className="font-mono text-xs uppercase tracking-widest text-ink/50 hover:text-rust"
        >
          Leave
        </button>
      </div>
    );
  }

  const url = inviteToken && typeof window !== 'undefined' ? `${window.location.origin}/shelf/join/${inviteToken}` : '';
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(url);
      setCopied(true);
      setTimeout(() => setCopied(false), 1500);
    } catch {
      toast.error('Could not copy. Select the link and copy it instead.');
    }
  };

  return (
    <div className="flex items-center gap-3 mb-6 flex-wrap text-sm">
      {confirmDialog}
      {members.length > 0 && (
        <span>
          Shared with <strong>{names}</strong>
        </span>
      )}
      {canInvite && (
        <Dialog>
          <DialogTrigger asChild>
            <Button variant={members.length ? 'outline' : 'default'} size="sm">
              {members.length ? 'Manage people' : 'Invite streamers to edit'}
            </Button>
          </DialogTrigger>
          <DialogContent>
            <DialogHeader>
              <DialogTitle>Invite streamers to edit</DialogTitle>
              <DialogDescription>
                Anyone who opens this link and signs in can add, remove and reorder items. They see everything on the
                shelf, including your notes. They can’t delete the shelf or remove people.
              </DialogDescription>
            </DialogHeader>
            {inviteToken ? (
              <div className="flex flex-col gap-2">
                <div className="flex gap-2">
                  <Input
                    readOnly
                    value={url}
                    onFocus={(e) => e.currentTarget.select()}
                    className="flex-1 min-w-0 text-xs"
                    aria-label="Invite link"
                  />
                  <Button size="sm" onClick={copy}>
                    {copied ? 'Copied!' : 'Copy'}
                  </Button>
                </div>
                <div className="flex gap-2">
                  <Button variant="outline" size="xs" onClick={() => link.mutate(true)} disabled={link.isPending}>
                    New link
                  </Button>
                  <Button variant="outline" size="xs" onClick={() => turnOff.mutate()} disabled={turnOff.isPending}>
                    Turn link off
                  </Button>
                </div>
                <p className="text-xs text-ink/60">Either one stops the current link. People already here stay.</p>
              </div>
            ) : (
              <Button onClick={() => link.mutate(false)} disabled={link.isPending}>
                {link.isPending ? '…' : 'Create invite link'}
              </Button>
            )}
            {members.length > 0 && (
              <ul className="border-t border-ink/20 pt-3 space-y-2">
                {members.map((m) => (
                  <li key={m.id} className="flex items-center justify-between gap-3">
                    <span className="truncate">{m.name}</span>
                    <Button
                      variant="outlineDestructive"
                      size="xs"
                      disabled={remove.isPending}
                      aria-label={`Remove ${m.name}`}
                      onClick={async () => {
                        if (
                          await confirm({
                            title: `Remove ${m.name}?`,
                            description:
                              'They lose access right away. Your invite link is turned off too, so they can’t use it to come back.',
                            confirmText: 'Remove',
                            destructive: true,
                          })
                        )
                          remove.mutate(m.id);
                      }}
                    >
                      Remove
                    </Button>
                  </li>
                ))}
              </ul>
            )}
          </DialogContent>
        </Dialog>
      )}
    </div>
  );
}
