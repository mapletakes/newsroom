import { describe, expect, it } from 'vitest';
import {
  cleanTagName,
  cleanTwitchLogin,
  eligibleChannels,
  pickWeight,
  viewChannels,
  weightedPick,
  type RaidChannel,
} from './raids-shared';

describe('cleanTagName', () => {
  it('trims and collapses spaces', () => {
    expect(cleanTagName('  just   chatting ')).toBe('just chatting');
  });
  it('refuses empty, too long, or not a string', () => {
    expect(cleanTagName('   ')).toBeNull();
    expect(cleanTagName('x'.repeat(33))).toBeNull();
    expect(cleanTagName(5)).toBeNull();
  });
});

describe('cleanTwitchLogin', () => {
  it('accepts a username, an @name or a channel link', () => {
    expect(cleanTwitchLogin('SomeStreamer')).toBe('somestreamer');
    expect(cleanTwitchLogin('@some_streamer')).toBe('some_streamer');
    expect(cleanTwitchLogin('https://www.twitch.tv/SomeStreamer?sr=a')).toBe('somestreamer');
    expect(cleanTwitchLogin('twitch.tv/abc123')).toBe('abc123');
  });
  it('refuses anything that cannot be a login', () => {
    expect(cleanTwitchLogin('two words')).toBeNull();
    expect(cleanTwitchLogin('a'.repeat(26))).toBeNull();
    expect(cleanTwitchLogin('https://example.com/x')).toBeNull();
    expect(cleanTwitchLogin('')).toBeNull();
  });
});

const channel = (over: Partial<RaidChannel>): RaidChannel => ({
  id: over.login ?? 'x',
  login: 'x',
  displayName: over.login ?? 'X',
  profileImageUrl: null,
  notes: '',
  noSuggest: false,
  lastCategory: null,
  addedBy: 'raid',
  timesOut: 0,
  lastOutAt: null,
  timesIn: 0,
  lastInAt: null,
  tagIds: [],
  ...over,
});

const channels = [
  channel({ login: 'cats', displayName: 'Cats', tagIds: ['animals'], timesOut: 3, lastOutAt: '2026-12-01T00:00:00.000Z', lastCategory: 'Animals & Nature' }),
  channel({ login: 'beats', displayName: 'Beats', tagIds: ['music'], timesOut: 5, lastOutAt: '2026-11-01T00:00:00.000Z', timesIn: 1, lastInAt: '2026-12-05T00:00:00.000Z' }),
  channel({ login: 'newfriend', displayName: 'NewFriend', notes: 'streams birds on sundays' }),
];

const names = (cs: RaidChannel[]) => cs.map((c) => c.login);

describe('viewChannels', () => {
  it('filters by tag, and by having no tags', () => {
    expect(names(viewChannels(channels, { tag: 'animals', query: '', sort: 'name' }))).toEqual(['cats']);
    expect(names(viewChannels(channels, { tag: 'untagged', query: '', sort: 'name' }))).toEqual(['newfriend']);
  });

  it('searches names, categories and notes', () => {
    expect(names(viewChannels(channels, { tag: null, query: 'nature', sort: 'name' }))).toEqual(['cats']);
    expect(names(viewChannels(channels, { tag: null, query: 'BIRDS', sort: 'name' }))).toEqual(['newfriend']);
  });

  it('sorts by recency or count, with never-raided channels last', () => {
    expect(names(viewChannels(channels, { tag: null, query: '', sort: 'last-out' }))).toEqual(['cats', 'beats', 'newfriend']);
    expect(names(viewChannels(channels, { tag: null, query: '', sort: 'most-out' }))).toEqual(['beats', 'cats', 'newfriend']);
    expect(names(viewChannels(channels, { tag: null, query: '', sort: 'last-in' }))).toEqual(['beats', 'cats', 'newfriend']);
  });

  it('does not reorder the array it was given', () => {
    const copy = [...channels];
    viewChannels(channels, { tag: null, query: '', sort: 'most-out' });
    expect(channels).toEqual(copy);
  });
});

describe('eligibleChannels', () => {
  const now = Date.parse('2026-12-10T00:00:00.000Z');
  const cs = [
    channel({ login: 'cats', tagIds: ['animals'], lastOutAt: '2026-12-08T00:00:00.000Z' }), // 2 days ago
    channel({ login: 'dogs', tagIds: ['animals'], lastOutAt: '2026-11-20T00:00:00.000Z' }), // 20 days ago
    channel({ login: 'birds', tagIds: ['animals'], noSuggest: true }),
    channel({ login: 'fresh', tagIds: ['animals', 'music'] }),
    channel({ login: 'beats', tagIds: ['music'] }),
  ];

  it('keeps tag matches that are suggestable and past the cooldown', () => {
    const r = eligibleChannels(cs, { tagIds: ['animals'], cooldownDays: 7, now });
    expect(names(r.eligible)).toEqual(['dogs', 'fresh']);
    expect(r.matched).toBe(4);
    expect(r.skipped).toEqual({ noSuggest: 1, cooldown: 1 });
  });

  it('matches any of several tags, or everyone with none', () => {
    expect(eligibleChannels(cs, { tagIds: ['music'], cooldownDays: 7, now }).matched).toBe(2);
    expect(eligibleChannels(cs, { tagIds: [], cooldownDays: 7, now }).matched).toBe(5);
  });

  it('lets a zero cooldown through everything but do-not-suggest', () => {
    expect(names(eligibleChannels(cs, { tagIds: [], cooldownDays: 0, now }).eligible)).toEqual([
      'cats',
      'dogs',
      'fresh',
      'beats',
    ]);
  });
});

describe('pickWeight and weightedPick', () => {
  const now = Date.parse('2026-12-10T00:00:00.000Z');

  it('weighs by days since our last raid, capped, with never-raided as a month', () => {
    expect(pickWeight(null, now)).toBe(30);
    expect(pickWeight('2026-12-09T00:00:00.000Z', now)).toBe(1);
    expect(pickWeight('2026-11-30T00:00:00.000Z', now)).toBe(10);
    expect(pickWeight('2025-01-01T00:00:00.000Z', now)).toBe(90);
    expect(pickWeight('2026-12-09T23:00:00.000Z', now)).toBe(1);
  });

  it('chooses in proportion to weight', () => {
    const items = [
      { id: 'a', weight: 1 },
      { id: 'b', weight: 3 },
    ];
    expect(weightedPick(items, 0)?.id).toBe('a');
    expect(weightedPick(items, 0.24)?.id).toBe('a');
    expect(weightedPick(items, 0.26)?.id).toBe('b');
    expect(weightedPick(items, 0.9999)?.id).toBe('b');
    expect(weightedPick([], 0.5)).toBeNull();
  });
});
