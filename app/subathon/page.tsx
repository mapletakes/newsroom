import Link from 'next/link';
import { redirect } from 'next/navigation';
import { AppHeader } from '@/components/AppHeader';
import { StreamTheme } from '@/components/StreamTheme';
import { getSession } from '@/lib/session';
import { canRunSubathon } from '@/lib/subathon';
import { supabaseAdmin } from '@/lib/supabase';
import { SubathonView } from './SubathonView';

export const dynamic = 'force-dynamic';

export const metadata = {
  title: 'Subathon — The Broadside',
  robots: { index: false, follow: false },
};

// One sub count across several channels. The streamer's page only.
export default async function SubathonPage() {
  const session = await getSession();
  if (!session) redirect('/login');

  const sb = supabaseAdmin();
  const { data: stream } = await sb
    .from('streams')
    .select('approved, twitch_login')
    .eq('id', session.streamId)
    .maybeSingle();
  if (stream?.approved === false) redirect('/blocked');

  if (!(await canRunSubathon(sb, session))) {
    const isMod = session.role === 'mod';
    return (
      <div className="min-h-screen flex flex-col">
        <StreamTheme />
        <AppHeader className="border-b-2 border-ink px-6 py-3 gap-6" section="subathon" />
        <main className="flex-1 flex items-center justify-center px-6">
          <div className="max-w-md text-center">
            <h1 className="font-display text-3xl font-bold mb-2">
              {isMod ? 'Only the streamer runs the subathon' : 'The subathon counter isn’t on for this account'}
            </h1>
            <p className="text-ink/60 leading-relaxed mb-6">
              It counts subs and gift subs across several channels at once.
              {!isMod && ' It’s enabled per account by a Broadside admin.'}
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
      <SubathonView channel={stream?.twitch_login ?? null} />
    </>
  );
}
