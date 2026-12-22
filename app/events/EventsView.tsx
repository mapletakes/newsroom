'use client';

import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Button } from '@/components/ui/button';
import { useConfirm } from '@/components/ui/confirm-dialog';
import { Input, Textarea } from '@/components/ui/input';
import { queryKeys } from '@/lib/query-keys';
import { MAX_TITLE_CHARS, type SubathonStatus, type SubathonSummary } from '@/lib/subathon-shared';
import * as api from './events-api';
import { EventsShell } from './EventsShell';
import { GoalFields, readGoals, type GoalRow } from './GoalsEditor';
import { count, heading, type Run } from './shared-ui';
import { useRun } from './use-run';

const POLL_MS = 15_000;

const GROUPS: [SubathonStatus, string][] = [
  ['live', 'Counting now'],
  ['ready', 'Not started'],
  ['ended', 'Ended'],
];

export function EventsView({ channel }: { channel: string | null }) {
  const [adding, setAdding] = useState(false);
  const { data, error, isLoading } = useQuery({
    queryKey: queryKeys.subathon(),
    queryFn: api.fetchEvents,
    refetchInterval: POLL_MS,
    refetchOnWindowFocus: true,
  });
  const { busy, run } = useRun();
  const showForm = adding || data?.length === 0;

  return (
    <EventsShell channel={channel}>
      <div>
        <div className="flex flex-wrap items-center justify-between gap-3 mb-1">
          <h1 className="font-display text-3xl font-bold">Events</h1>
          {data && !showForm && <Button onClick={() => setAdding(true)}>New event</Button>}
        </div>
        <p className="text-ink/70 leading-relaxed">
          Count subs and gift subs across several channels. Each event has its own channels, goals, overlay
          and links, so you can set them up ahead of time and start each one when you’re ready.
        </p>
      </div>
      {error && <p className="text-rust">{(error as Error).message}</p>}
      {isLoading && <p className="text-ink/60">Loading…</p>}
      {data && showForm && (
        <NewEvent
          defaultChannel={channel}
          busy={busy}
          run={run}
          onCancel={data.length > 0 ? () => setAdding(false) : null}
        />
      )}
      {data &&
        GROUPS.map(([status, label]) => {
          const events = data.filter((e) => e.status === status);
          return events.length > 0 && <EventList key={status} label={label} events={events} busy={busy} run={run} />;
        })}
    </EventsShell>
  );
}

function EventList({
  label,
  events,
  busy,
  run,
}: {
  label: string;
  events: SubathonSummary[];
  busy: boolean;
  run: Run;
}) {
  const { confirm, confirmDialog } = useConfirm();
  const remove = async (e: SubathonSummary) => {
    const yes = await confirm({
      title: `Delete “${e.title}”?`,
      description: 'Its counts, goals, design and overlay links go with it. This can’t be undone.',
      confirmText: 'Delete',
      destructive: true,
    });
    if (yes) await run(() => api.deleteEvent(e.id));
  };
  return (
    <section>
      <h2 className={heading}>{label}</h2>
      <ul className="divide-y divide-ink/15 border-y border-ink/15">
        {events.map((e) => (
          <li key={e.id} className="flex items-center gap-3 py-2">
            <div className="flex-1 min-w-0">
              <Link href={`/events/${e.id}`} className="block truncate font-bold underline hover:text-rust">
                {e.title}
              </Link>
              <p className="font-mono text-xs text-ink/60">
                {e.channelCount} {e.channelCount === 1 ? 'channel' : 'channels'} ·{' '}
                {e.endedAt
                  ? `ended ${new Date(e.endedAt).toLocaleDateString()}`
                  : `created ${new Date(e.createdAt).toLocaleDateString()}`}
              </p>
              {e.status === 'live' && !e.beingRead && (
                <p className="text-sm text-rust">
                  Not reading every chat, so subs may be missed. Open the event or its overlay in OBS.
                </p>
              )}
            </div>
            {e.status !== 'ready' && (
              <span className="font-mono font-bold tabular-nums">{count(e.total)}</span>
            )}
            {/* A running event has to be ended first. */}
            {e.status !== 'live' && (
              <Button
                variant="outline"
                size="xs"
                disabled={busy}
                onClick={() => remove(e)}
                aria-label={`Delete ${e.title}`}
              >
                Delete
              </Button>
            )}
          </li>
        ))}
      </ul>
      {confirmDialog}
    </section>
  );
}

function NewEvent({
  defaultChannel,
  busy,
  run,
  onCancel,
}: {
  defaultChannel: string | null;
  busy: boolean;
  run: Run;
  onCancel: (() => void) | null;
}) {
  const router = useRouter();
  const [title, setTitle] = useState('');
  const [goals, setGoals] = useState<GoalRow[]>([]);
  const [channels, setChannels] = useState(defaultChannel ?? '');

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    const list = channels.split(/[\s,]+/).filter(Boolean);
    const wanted = readGoals(goals);
    if (!wanted) return;
    await run(async () => {
      const { id } = await api.createEvent({ title, goals: wanted, channels: list });
      router.push(`/events/${id}`);
    });
  };

  return (
    <form onSubmit={submit} className="space-y-4 border-2 border-ink p-4">
      <h2 className="font-display text-2xl font-bold">New event</h2>
      <label className="block">
        <span className="block font-mono text-xs mb-1">Name, shown on the overlay</span>
        <Input
          value={title}
          onChange={(e) => setTitle(e.target.value)}
          maxLength={MAX_TITLE_CHARS}
          required
          className="w-full"
        />
      </label>
      <label className="block">
        <span className="block font-mono text-xs mb-1">Twitch channels, one per line</span>
        <Textarea
          value={channels}
          onChange={(e) => setChannels(e.target.value)}
          rows={4}
          required
          className="w-full"
        />
        <span className="block text-sm text-ink/60 mt-1">
          The other streamers don’t need a Broadside account.
        </span>
      </label>
      <div>
        <p className="font-mono text-xs mb-1">Goals (optional), in total subs</p>
        <GoalFields rows={goals} onChange={setGoals} />
      </div>
      <div className="flex gap-2">
        <Button type="submit" disabled={busy}>
          Create event
        </Button>
        {onCancel && (
          <Button variant="outline" disabled={busy} onClick={onCancel} type="button">
            Cancel
          </Button>
        )}
      </div>
      <p className="text-sm text-ink/60">Nothing counts until you open the event and start it.</p>
    </form>
  );
}
