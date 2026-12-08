import type { Segment } from '@/app/deck/SegmentBlock';

// The one shape cached under queryKeys.segments(streamId). The deck, the mod
// view and the shelf detail page all read that key, and React Query shares
// the cache between them across client-side navigation — so every one of them
// must store exactly this, and derive anything narrower with `select`. When
// each wrote its own shape, a mod who opened the deck and then the mod view
// got the deck's object where the mod view expected an array, and
// `segments.map` threw.
export type SegmentsData = { segments: Segment[]; ungroupedPosition: number };

export const EMPTY_SEGMENTS: SegmentsData = { segments: [], ungroupedPosition: 0 };

export async function fetchSegmentsData(): Promise<SegmentsData> {
  const r = await fetch('/api/segments');
  if (!r.ok) return EMPTY_SEGMENTS;
  const data = await r.json();
  return {
    segments: data.segments || [],
    ungroupedPosition: typeof data.ungroupedPosition === 'number' ? data.ungroupedPosition : 0,
  };
}
