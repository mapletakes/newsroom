import { notFound } from 'next/navigation';
import { UUID } from '@/lib/subathon-shared';
import { eventsPage } from '../access';
import { EventView } from '../EventView';

export const dynamic = 'force-dynamic';

export const metadata = {
  title: 'Event — The Broadside',
  robots: { index: false, follow: false },
};

export default async function EventPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  if (!UUID.test(id)) notFound();
  return eventsPage((channel) => <EventView key={id} id={id} channel={channel} />);
}
