import { SubathonOverlay } from './SubathonOverlay';

export const metadata = {
  title: 'Subathon overlay — The Broadside',
  robots: { index: false, follow: false },
};
export const dynamic = 'force-dynamic';

// OBS browser source for the combined sub count, 500px wide or more
// with many goals. The control page suggests a size: the height grows with the
// per-channel lines, which split=0 hides. The token decides whether this copy also reads chat and counts, or
// only displays.
export default async function SubathonOverlayPage({
  searchParams,
}: {
  searchParams: Promise<{ token?: string; split?: string }>;
}) {
  const sp = await searchParams;
  return (
    <>
      <style>{'html, body { background: transparent !important; }'}</style>
      <SubathonOverlay token={sp.token || ''} showSplit={sp.split !== '0'} />
    </>
  );
}
