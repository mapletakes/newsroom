'use client';

import Link from 'next/link';
import { useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import { AppHeader } from '@/components/AppHeader';
import { Button } from '@/components/ui/button';
import { useConfirm } from '@/components/ui/confirm-dialog';
import { Input, Textarea } from '@/components/ui/input';
import { queryKeys } from '@/lib/query-keys';
import {
  MAX_ADJUSTMENT,
  cleanGoals,
  MAX_GOAL,
  MAX_GOAL_LABEL_CHARS,
  MAX_GOALS,
  MAX_TITLE_CHARS,
  nextGoal,
  overlayCardWidth,
  type PastSubathon,
  type SubathonEntry,
  type SubathonEvent,
  type SubathonGoal,
} from '@/lib/subathon-shared';
import { useRealtimeChannel } from '@/lib/use-realtime-channel';
import { useSubathonReader } from '@/lib/use-subathon-reader';
import { useThrottled } from '@/lib/use-throttled';
import * as api from './subathon-api';

const POLL_MS = 15_000;
const REFRESH_GAP_MS = 2000;

const count = (n: number) => n.toLocaleString('en-US');
const heading = 'font-mono text-xs uppercase tracking-widest text-ink/60 mb-2';

type Run = (work: () => Promise<unknown>) => Promise<boolean>;

export function SubathonView({ channel }: { channel: string | null }) {
  const queryClient = useQueryClient();
  const [busy, setBusy] = useState(false);
  const { data, error, isLoading } = useQuery({
    queryKey: queryKeys.subathon(),
    queryFn: api.fetchState,
    refetchInterval: POLL_MS,
    refetchOnWindowFocus: true,
  });
  const refresh = () => queryClient.invalidateQueries({ queryKey: queryKeys.subathon() });
  const onPing = useThrottled(refresh, REFRESH_GAP_MS);
  const event = data?.event ?? null;
  useRealtimeChannel(event ? `subathon:${event.id}` : null, onPing);

  // This page counts too, as a second copy beside the OBS source.
  const reader = useSubathonReader(
    event && event.status !== 'ended' ? { token: event.countKey, eventId: event.id, channels: event.channels } : null,
  );

  const run: Run = async (work) => {
    setBusy(true);
    try {
      await work();
      await refresh();
      return true;
    } catch (err) {
      toast.error((err as Error).message);
      return false;
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="min-h-screen flex flex-col">
      <AppHeader
        className="border-b-2 border-ink px-6 py-3 gap-6"
        section="subathon"
        right={
          <>
            {channel && <span className="uppercase tracking-widest">#{channel}</span>}
            <Link href="/deck" className="underline hover:text-rust">
              Deck
            </Link>
          </>
        }
      />
      <main className="px-6 py-6 max-w-3xl w-full mx-auto space-y-8">
        {error && <p className="text-rust">{(error as Error).message}</p>}
        {isLoading && <p className="text-ink/60">Loading…</p>}
        {event && (
          <CurrentEvent
            key={event.id}
            event={event}
            joined={reader.joined}
            reporting={reader.reporting}
            busy={busy}
            run={run}
          />
        )}
        {data && (!event || event.status === 'ended') && (
          <NewEvent defaultChannel={channel} busy={busy} run={run} />
        )}
        {data && data.past.length > 0 && <PastEvents past={data.past} busy={busy} run={run} />}
      </main>
    </div>
  );
}

function NewEvent({ defaultChannel, busy, run }: { defaultChannel: string | null; busy: boolean; run: Run }) {
  const [title, setTitle] = useState('');
  const [goals, setGoals] = useState<GoalRow[]>([]);
  const [channels, setChannels] = useState(defaultChannel ?? '');

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    const list = channels.split(/[\s,]+/).filter(Boolean);
    const wanted = readGoals(goals);
    if (wanted) await run(() => api.createEvent({ title, goals: wanted, channels: list }));
  };

  return (
    <form onSubmit={submit} className="space-y-4">
      <div>
        <h1 className="font-display text-3xl font-bold mb-1">New event</h1>
        <p className="text-ink/70 leading-relaxed">
          Counts subs and gift subs across every channel you list. The other streamers don’t need a
          Broadside account.
        </p>
      </div>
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
      </label>
      <div>
        <p className="font-mono text-xs mb-1">Goals (optional), in total subs</p>
        <GoalFields rows={goals} onChange={setGoals} />
      </div>
      <Button type="submit" disabled={busy}>
        Create event
      </Button>
      <p className="text-sm text-ink/60">Nothing counts until you press Start.</p>
    </form>
  );
}

function CurrentEvent({
  event,
  joined,
  reporting,
  busy,
  run,
}: {
  event: SubathonEvent;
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
    if (yes) await run(() => api.updateEvent({ action: 'stop' }));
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
    if (yes) await run(() => api.removeChannel(id));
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
            <Button disabled={busy} onClick={() => run(() => api.updateEvent({ action: 'start' }))}>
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
              onClick={() => run(() => api.updateEvent({ action: 'reopen' }))}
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
        {open && <AddChannel busy={busy} run={run} />}
      </section>

      <Links event={event} />
      <Adjust event={event} busy={busy} run={run} />
      <Goals event={event} busy={busy} run={run} />
      <Recent event={event} />
      {confirmDialog}
    </div>
  );
}

function AddChannel({ busy, run }: { busy: boolean; run: Run }) {
  const [login, setLogin] = useState('');
  return (
    <form
      className="flex gap-2 mt-3"
      onSubmit={async (e) => {
        e.preventDefault();
        if (await run(() => api.addChannel(login))) setLogin('');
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

function Links({ event }: { event: SubathonEvent }) {
  const [split, setSplit] = useState(true);
  const origin = typeof window === 'undefined' ? '' : window.location.origin;
  // The card grows by a 26px line per channel; this leaves it a little room.
  // Goals add their totals and up to three lines of label.
  const height =
    (split && event.channels.length > 1 ? 160 + event.channels.length * 26 : 150) +
    (event.goals.length > 0 ? 80 : 0);
  const width = overlayCardWidth(event.goals.length) + 20;
  const url = (key: string) => `${origin}/subathon/overlay?token=${key}${split ? '' : '&split=0'}`;
  return (
    <section>
      <h2 className={heading}>Overlay links</h2>
      <p className="text-sm text-ink/70 leading-relaxed mb-3">
        Add as a Browser Source in OBS, about {width}×{height}. Turn off “Shutdown source when
        not visible” on yours so it keeps counting in every scene. Links are new for each event.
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
    void run(() => api.adjust(channelId || null, sign * n));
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

type GoalRow = { key: number; label: string; total: string };

let goalKey = 0;
const goalRow = (label = '', total = ''): GoalRow => ({ key: goalKey++, label, total });
const goalRows = (goals: SubathonGoal[]) => goals.map((g) => goalRow(g.label, String(g.total)));

/** The typed goals, skipping blank rows, or null after saying what's wrong. */
function readGoals(rows: GoalRow[]): SubathonGoal[] | null {
  const goals = cleanGoals(rows.filter((r) => r.label.trim() || r.total));
  if (!goals) toast.error(api.BAD_GOALS);
  return goals;
}

function GoalFields({ rows, onChange }: { rows: GoalRow[]; onChange: (rows: GoalRow[]) => void }) {
  const edit = (key: number, patch: Partial<GoalRow>) =>
    onChange(rows.map((r) => (r.key === key ? { ...r, ...patch } : r)));
  return (
    <div className="space-y-2">
      {rows.map((r, i) => (
        <div key={r.key} className="flex gap-2 items-center">
          <Input
            value={r.label}
            onChange={(e) => edit(r.key, { label: e.target.value })}
            maxLength={MAX_GOAL_LABEL_CHARS}
            placeholder="Label"
            aria-label={`Goal ${i + 1} label`}
            className="flex-1 min-w-0"
          />
          <Input
            type="number"
            min={1}
            max={MAX_GOAL}
            value={r.total}
            onChange={(e) => edit(r.key, { total: e.target.value })}
            placeholder="Subs"
            aria-label={`Goal ${i + 1} subs`}
            className="w-28"
          />
          <Button
            type="button"
            variant="outline"
            size="xs"
            onClick={() => onChange(rows.filter((x) => x.key !== r.key))}
            aria-label={`Remove goal ${i + 1}`}
          >
            Remove
          </Button>
        </div>
      ))}
      {rows.length < MAX_GOALS && (
        <Button type="button" variant="outline" size="sm" onClick={() => onChange([...rows, goalRow()])}>
          Add goal
        </Button>
      )}
    </div>
  );
}

function Goals({ event, busy, run }: { event: SubathonEvent; busy: boolean; run: Run }) {
  const [rows, setRows] = useState(() => goalRows(event.goals));
  const text = (list: GoalRow[]) => JSON.stringify(list.map((r) => [r.label, r.total]));
  const unsaved = text(rows) !== text(goalRows(event.goals));
  const save = async (e: React.FormEvent) => {
    e.preventDefault();
    const goals = readGoals(rows);
    // Back in order, as the overlay shows them.
    if (goals && (await run(() => api.updateEvent({ goals })))) setRows(goalRows(goals));
  };
  return (
    <section>
      <h2 className={heading}>Goals</h2>
      <p className="text-sm text-ink/70 leading-relaxed mb-3">
        Each goal is a stop along the overlay’s bar, in order of subs. Totals count from the start of the
        event.
      </p>
      <form onSubmit={save} className="space-y-3">
        <GoalFields rows={rows} onChange={setRows} />
        <div className="flex items-center gap-3">
          <Button type="submit" size="sm" disabled={busy}>
            Save goals
          </Button>
          {unsaved && <span className="text-sm text-rust">Not saved yet</span>}
        </div>
      </form>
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

function PastEvents({ past, busy, run }: { past: PastSubathon[]; busy: boolean; run: Run }) {
  const { confirm, confirmDialog } = useConfirm();
  const remove = async (e: PastSubathon) => {
    const yes = await confirm({
      title: `Delete “${e.title}”?`,
      description: 'Its counts and overlay links go with it. This can’t be undone.',
      confirmText: 'Delete',
      destructive: true,
    });
    if (yes) await run(() => api.deleteEvent(e.id));
  };
  return (
    <section>
      <h2 className={heading}>Past events</h2>
      <ul className="divide-y divide-ink/15 border-y border-ink/15">
        {past.map((e) => (
          <li key={e.id} className="flex items-center gap-3 py-2">
            <span className="flex-1 min-w-0 truncate">{e.title}</span>
            <span className="font-mono text-xs text-ink/60">{new Date(e.endedAt).toLocaleDateString()}</span>
            <span className="font-mono font-bold tabular-nums">{count(e.total)}</span>
            <Button variant="outline" size="xs" disabled={busy} onClick={() => remove(e)}>
              Delete
            </Button>
          </li>
        ))}
      </ul>
      {confirmDialog}
    </section>
  );
}
