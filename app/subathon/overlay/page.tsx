import EventOverlayPage from '@/app/events/overlay/page';

export const metadata = {
  title: 'Event overlay — The Broadside',
  robots: { index: false, follow: false },
};
export const dynamic = 'force-dynamic';

// The overlay's first address. Links already in OBS use it, so it has to stay.
export default EventOverlayPage;
