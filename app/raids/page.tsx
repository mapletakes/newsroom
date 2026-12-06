import Link from 'next/link';
import { redirect } from 'next/navigation';
import { AppHeader } from '@/components/AppHeader';
import { StreamTheme } from '@/components/StreamTheme';
import { getRaidsAccess } from '@/lib/raids';
import { getSession } from '@/lib/session';
import { supabaseAdmin } from '@/lib/supabase';
import { RaidsView } from './RaidsView';

export const dynamic = 'force-dynamic';

export const metadata = {
  title: 'Raids — The Broadside',
  robots: { index: false, follow: false },
};

// Raids into and out of the channel, for the streamer and their mods.
export default async function RaidsPage() {
  const session = await getSession();
  if (!session) redirect('/login');

  const sb = supabaseAdmin();
  const { data: stream } = await sb
    .from('streams')
    .select('approved, twitch_login')
    .eq('id', session.streamId)
    .maybeSingle();
  if (stream?.approved === false) redirect('/blocked');

  const isMod = session.role === 'mod';
  const access = await getRaidsAccess(sb, session);
  if (!access.ok) {
    return (
      <div className="min-h-screen flex flex-col">
        <StreamTheme />
        <AppHeader className="border-b-2 border-ink px-6 py-3 gap-6" section="raids" />
        <main className="flex-1 flex items-center justify-center px-6">
          <div className="max-w-md text-center">
            <h1 className="font-display text-3xl font-bold mb-2">Raid tracking isn&apos;t on for this account</h1>
            <p className="text-ink/60 leading-relaxed mb-6">
              {access.reason === 'no-twitch'
                ? 'Raid tracking needs a linked Twitch account.'
                : 'Raid tracking logs raids into and out of the channel. It’s enabled per account by a Broadside admin.'}
            </p>
            <Link href={isMod ? '/mod' : '/deck'} className="underline hover:text-rust font-mono text-sm">
              ← Back
            </Link>
          </div>
        </main>
      </div>
    );
  }

  return (
    <>
      <StreamTheme />
      <RaidsView
        streamId={session.streamId}
        channel={stream?.twitch_login ?? null}
        isMod={isMod}
        status={access.status}
      />
    </>
  );
}
