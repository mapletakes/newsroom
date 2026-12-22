'use client';

import Link from 'next/link';
import { AppHeader } from '@/components/AppHeader';

export function EventsShell({ channel, children }: { channel: string | null; children: React.ReactNode }) {
  return (
    <div className="min-h-screen flex flex-col">
      <AppHeader
        className="border-b-2 border-ink px-6 py-3 gap-6"
        section="events"
        right={
          <>
            {channel && <span className="uppercase tracking-widest">#{channel}</span>}
            <Link href="/deck" className="underline hover:text-rust">
              Deck
            </Link>
          </>
        }
      />
      <main className="px-6 py-6 max-w-3xl w-full mx-auto space-y-8">{children}</main>
    </div>
  );
}
