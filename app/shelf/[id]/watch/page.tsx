import { redirect } from 'next/navigation';
import { StreamTheme } from '@/components/StreamTheme';
import { getSession } from '@/lib/session';
import { getShelfAccess } from '@/lib/shelf-access';
import { supabaseAdmin } from '@/lib/supabase';
import { WatchView } from './WatchView';

export const dynamic = 'force-dynamic';

export default async function ShelfWatchPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const session = await getSession();
  if (!session) redirect('/login');

  const sb = supabaseAdmin();
  const { data: stream } = await sb.from('streams').select('approved').eq('id', session.streamId).maybeSingle();
  if (stream?.approved === false) redirect('/blocked');

  const access = await getShelfAccess(sb, session, id);
  if (!access) redirect('/shelf');
  if (!access.sharing || !access.canEdit) redirect(`/shelf/${id}`);

  return (
    <>
      <StreamTheme />
      <WatchView shelfId={id} displayName={session.displayName} />
    </>
  );
}
