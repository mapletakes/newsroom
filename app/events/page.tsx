import { eventsPage } from './access';
import { EventsView } from './EventsView';

export const dynamic = 'force-dynamic';

export const metadata = {
  title: 'Events — The Broadside',
  robots: { index: false, follow: false },
};

export default function EventsPage() {
  return eventsPage((channel) => <EventsView channel={channel} />);
}
