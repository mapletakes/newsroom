// Browser-side calls to the subathon API.

import type { SubathonState } from '@/lib/subathon-shared';

const ERRORS: Record<string, string> = {
  'event-open': 'There’s already an event open. End it first.',
  'wrong-state': 'The event changed in the meantime. Check its status and try again.',
  'too-many-channels': 'An event can have up to 20 channels.',
  duplicate: 'That channel is already in the event.',
  twitch: 'Couldn’t reach Twitch. Try again in a moment.',
  'bad-request': 'That didn’t look right. Check it and try again.',
  'not-found': 'That’s gone. Reload the page.',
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
    if (e.error === 'no-such-user') throw new Error(`No Twitch channel called “${e.detail}”.`);
    throw new Error(ERRORS[e.error] || `Request failed (${r.status})`);
  }
  return r.json();
}

export const fetchState = () => call<SubathonState>('/api/subathon', 'GET');
export const createEvent = (input: { title: string; goal: number | null; channels: string[] }) =>
  call('/api/subathon', 'POST', input);
export const updateEvent = (change: {
  action?: 'start' | 'stop' | 'reopen';
  title?: string;
  goal?: number | null;
}) => call('/api/subathon', 'PATCH', change);
export const deleteEvent = (id: string) => call(`/api/subathon?id=${encodeURIComponent(id)}`, 'DELETE');
export const addChannel = (login: string) => call('/api/subathon/channels', 'POST', { login });
export const removeChannel = (id: string) =>
  call(`/api/subathon/channels?id=${encodeURIComponent(id)}`, 'DELETE');
export const adjust = (channelId: string | null, amount: number) =>
  call('/api/subathon/adjust', 'POST', { channelId, amount });
