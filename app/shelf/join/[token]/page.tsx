import Link from 'next/link';
import { redirect } from 'next/navigation';
import { Wordmark } from '@/components/ui/wordmark';
import { buttonVariants } from '@/components/ui/button';
import { getSession } from '@/lib/session';
import { findInvite, getShelfAccess } from '@/lib/shelf-access';
import { supabaseAdmin } from '@/lib/supabase';
import { JoinButton } from './JoinButton';

export const dynamic = 'force-dynamic';
// The link is the invitation, so keep it out of search engines and referrers.
export const metadata = { title: 'Shelf invite — The Broadside', robots: { index: false }, referrer: 'no-referrer' as const };

export default async function JoinShelfPage({ params }: { params: Promise<{ token: string }> }) {
  const { token } = await params;
  const sb = supabaseAdmin();
  const [invite, session] = await Promise.all([findInvite(sb, token), getSession()]);
  // Already on it (or it's theirs): nothing to accept.
  if (invite && session && (await getShelfAccess(sb, session, invite.listId))) redirect(`/shelf/${invite.listId}`);

  return (
    <main className="min-h-screen px-6 py-10 max-w-xl mx-auto">
      <header className="mb-8">
        <Wordmark />
      </header>
      {!invite ? (
        <>
          <h1 className="font-display text-3xl font-bold mb-3">This invite doesn&rsquo;t work anymore</h1>
          <p className="text-ink/70">Ask whoever sent it for a new link.</p>
        </>
      ) : (
        <>
          <h1 className="font-display text-3xl font-bold mb-3">
            {invite.owner} invited you to &ldquo;{invite.name}&rdquo;
          </h1>
          <p className="text-ink/70 mb-6">
            It&rsquo;s a shared shelf: everyone on it can add, remove and reorder links, and sees each other&rsquo;s
            changes and notes.
          </p>
          {!session ? (
            <>
              <a href="/login" target="_blank" rel="noreferrer" className={buttonVariants()}>
                Sign in ↗
              </a>
              <p className="text-sm text-ink/60 mt-3">Sign-in opens in a new tab. Come back here and reload when you&rsquo;re done.</p>
            </>
          ) : session.role !== 'streamer' ? (
            <>
              <p className="mb-4">You&rsquo;re working as a mod right now. Switch to your own channel, then open this link again.</p>
              <Link href="/choose" className={buttonVariants()}>
                Switch channel
              </Link>
            </>
          ) : (
            <JoinButton token={token} name={session.displayName} />
          )}
        </>
      )}
    </main>
  );
}
