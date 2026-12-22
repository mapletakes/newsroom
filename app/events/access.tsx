import Link from 'next/link';
import { redirect } from 'next/navigation';
import { AppHeader } from '@/components/AppHeader';
import { StreamTheme } from '@/components/StreamTheme';
import { getSession } from '@/lib/session';
import { canRunSubathon } from '@/lib/subathon';
import { supabaseAdmin } from '@/lib/supabase';

/** Shows an events page to the streamer only, and says why to anyone else. */
export async function eventsPage(view: (channel: string | null) => React.ReactNode) {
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
        <AppHeader className="border-b-2 border-ink px-6 py-3 gap-6" section="events" />
        <main className="flex-1 flex items-center justify-center px-6">
          <div className="max-w-md text-center">
            <h1 className="font-display text-3xl font-bold mb-2">
              {isMod ? 'Only the streamer runs events' : 'Events aren’t on for this account'}
            </h1>
            <p className="text-ink/60 leading-relaxed mb-6">
              They count subs and gift subs across several channels at once.
              {!isMod && ' They’re enabled per account by a Broadside admin.'}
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
      {view(stream?.twitch_login ?? null)}
    </>
  );
}
