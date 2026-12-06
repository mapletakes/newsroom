// Browser-side calls to the raids API.

import type { PickerResult, RaidChannel, RaidDirectory, RaidTag, TagColor } from '@/lib/raids-shared';

const ERRORS: Record<string, string> = {
  duplicate: 'There’s already a tag with that name.',
  'has-raids': 'Channels with raids stay in the directory.',
  'no-such-user': 'No Twitch channel by that name.',
  twitch: 'Couldn’t reach Twitch. Try again in a moment.',
  'rate-limited': 'Slow down a little. Try again in a few seconds.',
  'bad-request': 'That didn’t look right. Check it and try again.',
  'not-found': 'That’s gone. Someone may have just removed it.',
};

async function call<T>(url: string, method: string, body?: unknown): Promise<T> {
  const r = await fetch(url, {
    method,
    headers: body === undefined ? undefined : { 'Content-Type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
    cache: 'no-store',
  });
  if (!r.ok) {
    const e = await r.json().catch(() => ({}));
    throw new Error(ERRORS[e.error] || `Request failed (${r.status})`);
  }
  return r.json();
}

export const fetchDirectory = () => call<RaidDirectory>('/api/raids/channels', 'GET');

export const addChannel = (login: string) => call<RaidChannel>('/api/raids/channels', 'POST', { login });

export const updateChannel = (
  id: string,
  patch: { notes?: string; noSuggest?: boolean; tagIds?: string[] },
) => call<RaidChannel>(`/api/raids/channels/${encodeURIComponent(id)}`, 'PATCH', patch);

export const removeChannel = (id: string) => call<{ ok: true }>(`/api/raids/channels/${encodeURIComponent(id)}`, 'DELETE');

export const createTag = (name: string, color: TagColor | null) =>
  call<RaidTag>('/api/raids/tags', 'POST', { name, color });

export const updateTag = (id: string, patch: { name?: string; color?: TagColor | null }) =>
  call<RaidTag>(`/api/raids/tags/${encodeURIComponent(id)}`, 'PATCH', patch);

export const deleteTag = (id: string) => call<{ ok: true }>(`/api/raids/tags/${encodeURIComponent(id)}`, 'DELETE');

export const fetchPicker = (tagIds: string[], cooldownDays: number) => {
  const u = new URLSearchParams({ cooldown: String(cooldownDays) });
  if (tagIds.length > 0) u.set('tags', tagIds.join(','));
  return call<PickerResult>(`/api/raids/pick?${u}`, 'GET');
};
