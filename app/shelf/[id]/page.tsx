import { redirect } from 'next/navigation';
import { getSession } from '@/lib/session';
import { supabaseAdmin } from '@/lib/supabase';
import { isAdmin } from '@/lib/admin';
import { getShelfAccess } from '@/lib/shelf-access';
import { StreamTheme } from '@/components/StreamTheme';
import { ShelfDetailView } from './ShelfDetailView';

export const dynamic = 'force-dynamic';

export default async function ShelfDetailPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const session = await getSession();
  if (!session) redirect('/login');

  const sb = supabaseAdmin();
  const { data: stream } = await sb.from('streams').select('approved, twitch_user_id').eq('id', session.streamId).maybeSingle();
  if (stream?.approved === false) redirect('/blocked');

  const access = await getShelfAccess(sb, session, id);
  if (!access) redirect('/shelf');

  return (
    <>
      <StreamTheme />
      <ShelfDetailView
        shelfId={id}
        streamId={session.streamId}
        displayName={session.displayName}
        isAdmin={isAdmin(session.twitchUserId)}
        chatEnabled={!!stream?.twitch_user_id}
        isMod={session.role === 'mod'}
        canCurate={access.canEdit}
        sharedWithMe={access.role === 'member'}
      />
    </>
  );
}
