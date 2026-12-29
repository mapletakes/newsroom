// A shelf as the browser holds it: shared by the shelf page and its Watch page,
// which use the same cache entry.

import type { ShelfMember } from '@/lib/shelf-access';
import type { ShelfItem } from './SortableItemRow';

export type ShelfSegment = { id: string; name: string; position: number };
export type ShelfMeta = { id: string; name: string; share_token: string | null; ungrouped_position: number };
export type ShelfData = {
  list: ShelfMeta;
  items: ShelfItem[];
  segments: ShelfSegment[];
  access?: { role: 'owner' | 'member'; canEdit: boolean; canInvite: boolean; sharing: boolean };
  owner?: string | null;
  members?: ShelfMember[];
  inviteToken?: string | null;
};

/** Marks the edits that show on screen before the server has them. */
export const SHELF_WRITE = ['shelf-write'];

/** Sends an edit, throwing if it wasn't saved so it can't fail unnoticed. */
export async function save(url: string, init: RequestInit) {
  const r = await fetch(url, init);
  if (!r.ok) throw new Error(`Save failed: ${r.status}`);
}

export class ShelfGone extends Error {}

export async function fetchShelf(shelfId: string): Promise<ShelfData> {
  const r = await fetch(`/api/lists/${shelfId}`);
  if (r.status === 404) throw new ShelfGone();
  if (!r.ok) throw new Error('Failed to load shelf');
  const data = await r.json();
  return { ...data, items: data.items || [], segments: data.segments || [] };
}
