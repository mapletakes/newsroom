'use client';

import Link from 'next/link';
import { useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { AppHeader } from '@/components/AppHeader';
import { Button } from '@/components/ui/button';
import { queryKeys } from '@/lib/query-keys';
import type { RaidsStatus } from '@/lib/raids-shared';
import { useRealtimeChannel } from '@/lib/use-realtime-channel';
import { RaidChannels } from './RaidChannels';
import { RaidLog } from './RaidLog';
import { RaidPicker } from './RaidPicker';
import { fetchDirectory } from './raids-api';

// Backstop for a dropped realtime subscription; pings are the normal path.
const POLL_MS = 60_000;

type Tab = 'log' | 'channels' | 'pick';

export function RaidsView({
  streamId,
  channel,
  isMod,
  status,
}: {
  streamId: string;
  channel: string | null;
  isMod: boolean;
  status: RaidsStatus;
}) {
  const queryClient = useQueryClient();
  const [tab, setTab] = useState<Tab>('log');

  // Both tabs need the tag list; the Channels tab needs the rest.
  const directory = useQuery({
    queryKey: queryKeys.raidDirectory(),
    queryFn: fetchDirectory,
    refetchInterval: POLL_MS,
    refetchOnWindowFocus: true,
  });
  useRealtimeChannel(`raids:${streamId}`, () => {
    queryClient.invalidateQueries({ queryKey: queryKeys.raids() });
    queryClient.invalidateQueries({ queryKey: queryKeys.raidDirectory() });
    // A raid out or a tag change can change who the picker should offer.
    queryClient.invalidateQueries({ queryKey: queryKeys.raidPicker() });
  });

  return (
    <div className="min-h-screen flex flex-col">
      <AppHeader
        className="border-b-2 border-ink px-6 py-3 gap-6"
        section="raids"
        right={
          <>
            {channel && <span className="uppercase tracking-widest">#{channel}</span>}
            <Link href={isMod ? '/mod' : '/deck'} className="underline hover:text-rust">
              {isMod ? 'Mod View' : 'Deck'}
            </Link>
          </>
        }
      />
      <main className="px-6 py-6 max-w-3xl w-full mx-auto space-y-6">
        {status !== 'active' && (
          <p className="border-2 border-rust text-rust p-3 text-sm" role="status">
            {status === 'stopped'
              ? 'Twitch stopped sending raids for this channel, so new raids aren’t being logged.'
              : 'Raid tracking isn’t connected to Twitch yet, so new raids aren’t being logged.'}{' '}
            A Broadside admin can reconnect it.
          </p>
        )}

        <nav className="flex gap-6 border-b border-ink/20" role="tablist" aria-label="Raids sections">
          {(
            [
              ['log', 'Log'],
              ['channels', 'Channels'],
              ['pick', 'Pick a raid'],
            ] as const
          ).map(([key, label]) => (
            <Button
              key={key}
              variant="ghost"
              role="tab"
              aria-selected={tab === key}
              onClick={() => setTab(key)}
              className={
                'px-0 rounded-none border-b-2 -mb-px font-mono text-xs uppercase tracking-widest ' +
                (tab === key ? 'border-ink' : 'border-transparent text-ink/50 hover:text-ink')
              }
            >
              {label}
            </Button>
          ))}
        </nav>

        {directory.error && <p className="text-rust">{(directory.error as Error).message}</p>}

        {tab === 'log' && <RaidLog tags={directory.data?.tags ?? []} />}
        {tab === 'channels' && <RaidChannels directory={directory.data} />}
        {tab === 'pick' && <RaidPicker tags={directory.data?.tags ?? []} />}
      </main>
    </div>
  );
}
