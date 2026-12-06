import { describe, expect, it } from 'vitest';
import { cleanTagName, cleanTwitchLogin, viewChannels, type RaidChannel } from './raids-shared';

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
