// Browser-side calls to the events API, which keeps its first name, subathon.

import type { SubathonDesign } from '@/lib/subathon-design';
import type { SubathonGoal, SubathonState, SubathonSummary } from '@/lib/subathon-shared';

export const BAD_GOALS = 'Each goal needs a label and its own whole number of subs.';

const ERRORS: Record<string, string> = {
  'too-many-events': 'You have 100 events. Delete one you don’t need first.',
  'wrong-state': 'The event changed in the meantime. Check its status and try again.',
  'too-many-channels': 'An event can have up to 20 channels.',
  duplicate: 'That channel is already in the event.',
  twitch: 'Couldn’t reach Twitch. Try again in a moment.',
  'bad-request': 'That didn’t look right. Check it and try again.',
  'bad-goals': BAD_GOALS,
  'bad-image': 'That picture couldn’t be used. Try another one.',
  'not-found': 'That’s been deleted. Reload the page.',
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

export const fetchEvents = () => call<SubathonSummary[]>('/api/subathon/list', 'GET');
export const fetchEvent = (id: string) => call<SubathonState>(`/api/subathon?id=${encodeURIComponent(id)}`, 'GET');
export const createEvent = (input: { title: string; goals: SubathonGoal[]; channels: string[] }) =>
  call<{ id: string }>('/api/subathon', 'POST', input);
export const updateEvent = (
  eventId: string,
  change: { action?: 'start' | 'stop' | 'reopen'; title?: string; goals?: SubathonGoal[] },
) => call('/api/subathon', 'PATCH', { eventId, ...change });
export const saveDesign = (eventId: string, design: SubathonDesign | null) =>
  call('/api/subathon/design', 'PUT', { eventId, design });
export const deleteEvent = (id: string) => call(`/api/subathon?id=${encodeURIComponent(id)}`, 'DELETE');
export const addChannel = (eventId: string, login: string) =>
  call('/api/subathon/channels', 'POST', { eventId, login });
export const removeChannel = (eventId: string, id: string) =>
  call(`/api/subathon/channels?eventId=${encodeURIComponent(eventId)}&id=${encodeURIComponent(id)}`, 'DELETE');
export const adjust = (eventId: string, channelId: string | null, amount: number) =>
  call('/api/subathon/adjust', 'POST', { eventId, channelId, amount });
