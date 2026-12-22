'use client';

import Link from 'next/link';
import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { toast } from 'sonner';
import { Button } from '@/components/ui/button';
import { useConfirm } from '@/components/ui/confirm-dialog';
import { Input } from '@/components/ui/input';
import { queryKeys } from '@/lib/query-keys';
import { overlaySize, type SubathonDesign } from '@/lib/subathon-design';
import {
  MAX_ADJUSTMENT,
  nextGoal,
  type SubathonEntry,
  type SubathonEvent,
} from '@/lib/subathon-shared';
import { useRealtimeChannel } from '@/lib/use-realtime-channel';
import { useSubathonReader } from '@/lib/use-subathon-reader';
import { useThrottled } from '@/lib/use-throttled';
import { Design } from './DesignEditor';
import * as api from './events-api';
import { EventsShell } from './EventsShell';
import { Goals } from './GoalsEditor';
import { count, heading, type Run } from './shared-ui';
import { useRun } from './use-run';

const POLL_MS = 15_000;
const REFRESH_GAP_MS = 2000;

export function EventView({ id, channel }: { id: string; channel: string | null }) {
  const { data, error, isLoading } = useQuery({
    queryKey: queryKeys.subathonEvent(id),
    queryFn: () => api.fetchEvent(id),
    refetchInterval: POLL_MS,
    refetchOnWindowFocus: true,
  });
  const { busy, run, refresh } = useRun();
  const onPing = useThrottled(refresh, REFRESH_GAP_MS);
  useRealtimeChannel(data ? `subathon:${id}` : null, onPing);

  // This page counts too, as a second copy beside the OBS source.
  const event = data?.event;
  const reader = useSubathonReader(
    event && event.status !== 'ended' ? { token: event.countKey, eventId: id, channels: event.channels } : null,
  );

  return (
    <EventsShell channel={channel}>
      <Link href="/events" className="inline-block underline hover:text-rust font-mono text-sm">
        ← All events
      </Link>
      {error && <p className="text-rust">{(error as Error).message}</p>}
      {isLoading && <p className="text-ink/60">Loading…</p>}
      {data && <EventDetails {...data} joined={reader.joined} reporting={reader.reporting} busy={busy} run={run} />}
    </EventsShell>
  );
}

function EventDetails({
  event,
  design,
  defaultDesign,
  joined,
  reporting,
  busy,
  run,
}: {
  event: SubathonEvent;
  design: SubathonDesign;
  defaultDesign: SubathonDesign;
  joined: string[];
  reporting: boolean;
  busy: boolean;
  run: Run;
}) {
  const { confirm, confirmDialog } = useConfirm();
  const open = event.status !== 'ended';
  const goal = nextGoal(event.goals, event.total);
  // This page being in a chat is as good as the server having heard so.
  const isRead = (id: string, beingRead: boolean) => (joined.includes(id) && reporting) || beingRead;
  const unread = event.channels.filter((c) => !isRead(c.id, c.beingRead));

  const stop = async () => {
    const yes = await confirm({
      title: 'End the event?',
      description: 'Subs stop counting. The overlay keeps showing the final total, and you can reopen the event.',
      confirmText: 'End event',
    });
    if (yes) await run(() => api.updateEvent(event.id, { action: 'stop' }));
  };

  const remove = async (id: string, name: string, total: number) => {
    const yes = await confirm({
      title: `Remove ${name}?`,
      description:
        total !== 0
          ? `Its ${count(total)} counted subs come out of the total. This can’t be undone.`
          : 'Its subs won’t be counted.',
      confirmText: 'Remove',
      destructive: true,
    });
    if (yes) await run(() => api.removeChannel(event.id, id));
  };

  return (
    <div className="space-y-8">
      <section>
        <p className="font-mono text-xs uppercase tracking-widest text-ink/60">
          {event.status === 'live' ? 'Counting' : event.status === 'ready' ? 'Not started' : 'Ended'}
        </p>
        <h1 className="font-display text-3xl font-bold">{event.title}</h1>
        <p className="my-3">
          <span className="font-display text-6xl font-black tabular-nums">{count(event.total)}</span>{' '}
          <span className="font-mono text-sm text-ink/60">
            {goal ? `of ${count(goal.total)} subs · ${goal.label}` : 'subs'}
          </span>
        </p>
        <div className="flex flex-wrap gap-2">
          {event.status === 'ready' && (
            <Button disabled={busy} onClick={() => run(() => api.updateEvent(event.id, { action: 'start' }))}>
              Start counting
            </Button>
          )}
          {event.status === 'live' && (
            <Button variant="outline" disabled={busy} onClick={stop}>
              End event
            </Button>
          )}
          {event.status === 'ended' && (
            <Button
              variant="outline"
              disabled={busy}
              onClick={() => run(() => api.updateEvent(event.id, { action: 'reopen' }))}
            >
              Reopen
            </Button>
          )}
        </div>
      </section>

      {open && !reporting && (
        <p role="alert" className="border-2 border-rust text-rust p-3 text-sm">
          This page can’t reach Broadside, so new subs aren’t being saved right now. They’re kept here and
          sent once it’s back. Leave this page open.
        </p>
      )}
      {open && reporting && unread.length > 0 && (
        <p role="status" className="border-2 border-rust text-rust p-3 text-sm">
          Not reading chat in {unread.map((c) => c.displayName).join(', ')}, so subs there aren’t being
          counted. This is normal for a few seconds after opening the page. If it stays, check the channel
          still exists.
        </p>
      )}

      <section>
        <h2 className={heading}>Channels</h2>
        <ul className="divide-y divide-ink/15 border-y border-ink/15">
          {event.channels.map((c) => (
            <li key={c.id} className="flex items-center gap-3 py-2">
              <span className="flex-1 min-w-0 truncate">{c.displayName}</span>
              {open && (
                <span className={`font-mono text-xs ${isRead(c.id, c.beingRead) ? 'text-moss' : 'text-rust'}`}>
                  {isRead(c.id, c.beingRead) ? 'Reading chat' : 'Not reading'}
                </span>
              )}
              <span className="font-mono font-bold tabular-nums w-16 text-right">{count(c.total)}</span>
              <Button
                variant="outline"
                size="xs"
                disabled={busy}
                onClick={() => remove(c.id, c.displayName, c.total)}
                aria-label={`Remove ${c.displayName}`}
              >
                Remove
              </Button>
            </li>
          ))}
        </ul>
        {open && <AddChannel eventId={event.id} busy={busy} run={run} />}
      </section>

      <Goals event={event} busy={busy} run={run} />
      <Design event={event} design={design} defaultDesign={defaultDesign} busy={busy} run={run} />
      <Links event={event} design={design} />
      <Adjust event={event} busy={busy} run={run} />
      <Recent event={event} />
      {confirmDialog}
    </div>
  );
}

function AddChannel({ eventId, busy, run }: { eventId: string; busy: boolean; run: Run }) {
  const [login, setLogin] = useState('');
  return (
    <form
      className="flex gap-2 mt-3"
      onSubmit={async (e) => {
        e.preventDefault();
        if (await run(() => api.addChannel(eventId, login))) setLogin('');
      }}
    >
      <Input
        value={login}
        onChange={(e) => setLogin(e.target.value)}
        placeholder="Twitch channel"
        aria-label="Twitch channel to add"
        required
        className="flex-1 min-w-0"
      />
      <Button type="submit" size="sm" disabled={busy}>
        Add
      </Button>
    </form>
  );
}

function Links({ event, design }: { event: SubathonEvent; design: SubathonDesign }) {
  const [split, setSplit] = useState(true);
  const origin = typeof window === 'undefined' ? '' : window.location.origin;
  const lines = split && event.channels.length > 1 ? event.channels.length : 0;
  const { width, height } = overlaySize(design, event.goals, lines);
  const url = (key: string) => `${origin}/events/overlay?token=${key}${split ? '' : '&split=0'}`;
  return (
    <section>
      <h2 className={heading}>Overlay links</h2>
      <p className="text-sm text-ink/70 leading-relaxed mb-3">
        Add as a Browser Source in OBS, about {width}×{height}. Turn off “Shutdown source when
        not visible” on yours so it keeps counting in every scene. These links are for this event only.
      </p>
      <label className="flex items-center gap-2 mb-3 cursor-pointer text-sm">
        <input type="checkbox" checked={split} onChange={(e) => setSplit(e.target.checked)} />
        Show each channel’s count
      </label>
      <CopyRow label="Yours: shows and counts. Keep this one private." value={url(event.countKey)} />
      <CopyRow label="For the other streamers: shows the total only." value={url(event.viewKey)} />
    </section>
  );
}

function CopyRow({ label, value }: { label: string; value: string }) {
  const [copied, setCopied] = useState(false);
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(value);
      setCopied(true);
      setTimeout(() => setCopied(false), 1500);
    } catch {
      toast.error('Couldn’t copy. Select the link and copy it yourself.');
    }
  };
  return (
    <div className="mb-3">
      <p className="text-sm mb-1">{label}</p>
      <div className="flex gap-1">
        <Input
          readOnly
          value={value}
          onFocus={(e) => e.currentTarget.select()}
          aria-label={label}
          className="flex-1 min-w-0 text-xs"
        />
        <Button size="sm" onClick={copy}>
          {copied ? 'Copied!' : 'Copy'}
        </Button>
      </div>
    </div>
  );
}

function Adjust({ event, busy, run }: { event: SubathonEvent; busy: boolean; run: Run }) {
  const [amount, setAmount] = useState('1');
  const [channelId, setChannelId] = useState('');
  const apply = (sign: 1 | -1) => {
    const n = Number(amount);
    if (!Number.isInteger(n) || n < 1 || n > MAX_ADJUSTMENT) {
      toast.error('Enter a whole number of subs.');
      return;
    }
    void run(() => api.adjust(event.id, channelId || null, sign * n));
  };
  return (
    <section>
      <h2 className={heading}>Correct the total</h2>
      <div className="flex flex-wrap gap-2 items-center">
        <Input
          type="number"
          min={1}
          max={MAX_ADJUSTMENT}
          value={amount}
          onChange={(e) => setAmount(e.target.value)}
          aria-label="Number of subs"
          className="w-24"
        />
        <select
          value={channelId}
          onChange={(e) => setChannelId(e.target.value)}
          aria-label="Channel to correct"
          className="border border-ink/30 bg-paper px-2 py-1.5 font-mono text-sm"
        >
          <option value="">Total only</option>
          {event.channels.map((c) => (
            <option key={c.id} value={c.id}>
              {c.displayName}
            </option>
          ))}
        </select>
        <Button size="sm" variant="outline" disabled={busy} onClick={() => apply(1)}>
          Add
        </Button>
        <Button size="sm" variant="outline" disabled={busy} onClick={() => apply(-1)}>
          Subtract
        </Button>
      </div>
    </section>
  );
}

function describe(e: SubathonEntry): string {
  const who = e.userName ?? 'Someone';
  const tier = e.tier === 'prime' ? ' with Prime' : e.tier && e.tier !== '1000' ? ` at tier ${e.tier[0]}` : '';
  switch (e.kind) {
    case 'sub':
      return `${who} subscribed${tier}`;
    case 'resub':
      return `${who} resubscribed${tier}`;
    case 'gift':
      return `${who} gifted a sub${tier}`;
    case 'gift_bomb':
      return `${who} gifted ${count(e.amount)} ${e.amount === 1 ? 'sub' : 'subs'}${tier}`;
    case 'manual':
      return `Correction by ${who}`;
  }
}

function Recent({ event }: { event: SubathonEvent }) {
  const names = new Map(event.channels.map((c) => [c.id, c.displayName]));
  return (
    <section>
      <h2 className={heading}>Latest</h2>
      {event.recent.length === 0 ? (
        <p className="text-sm text-ink/60">No subs counted yet.</p>
      ) : (
        <ul className="space-y-1 text-sm">
          {event.recent.map((e) => (
            <li key={e.id} className="flex gap-3">
              <time dateTime={e.at} className="font-mono text-xs text-ink/60 pt-0.5">
                {new Date(e.at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}
              </time>
              <span className="flex-1 min-w-0 break-words">
                {describe(e)}
                {e.channelId && <span className="text-ink/60"> · {names.get(e.channelId) ?? e.channelId}</span>}
              </span>
              <span className="font-mono tabular-nums">
                {e.amount > 0 ? '+' : '−'}
                {count(Math.abs(e.amount))}
              </span>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
