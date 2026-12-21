import { describe, expect, it } from 'vitest';
import { cleanGoals, cleanReportedSub, goalProgress, nextGoal, parseChatLine, parseSub, subathonStatus } from './subathon-shared';

const notice = (tags: Record<string, string>) =>
  parseChatLine(
    `@${Object.entries({ id: 'n1', 'room-id': '100', login: 'ann', 'display-name': 'Ann', 'tmi-sent-ts': '1700000000000', ...tags })
      .map(([k, v]) => `${k}=${v}`)
      .join(';')} :tmi.twitch.tv USERNOTICE #chan`,
  )!;

describe('parseChatLine', () => {
  it('unescapes tags and splits the command', () => {
    expect(parseChatLine('@a=x\\sy\\:z\\\\;b= :tmi.twitch.tv ROOMSTATE #chan')).toMatchObject({
      tags: { a: 'x y;z\\', b: '' },
      command: 'ROOMSTATE',
      params: '#chan',
    });
    expect(parseChatLine('PING :tmi.twitch.tv')).toMatchObject({ command: 'PING', params: ':tmi.twitch.tv' });
  });

  it('is not fooled by a message that contains a command', () => {
    const line = parseChatLine('@id=1;room-id=100;msg-id=sub :a!a@a PRIVMSG #chan :x USERNOTICE #chan')!;
    expect(line.command).toBe('PRIVMSG');
    expect(parseSub(line)).toBeNull();
  });
});

describe('parseSub', () => {
  it('reads subs and resubs', () => {
    expect(parseSub(notice({ 'msg-id': 'resub', 'msg-param-sub-plan': 'Prime' }))).toEqual({
      key: 'n1', channelId: '100', kind: 'resub', tier: 'prime', amount: 1, giftId: null,
      userLogin: 'ann', userName: 'Ann', at: 1700000000000,
    });
  });

  it('ties a gift bomb to its recipients', () => {
    const gift = { 'msg-param-community-gift-id': 'g1', 'msg-param-sub-plan': '1000' };
    expect(parseSub(notice({ ...gift, 'msg-id': 'submysterygift', 'msg-param-mass-gift-count': '50' }))).toMatchObject({
      kind: 'gift_bomb', amount: 50, giftId: 'g1',
    });
    expect(parseSub(notice({ ...gift, 'msg-id': 'subgift' }))).toMatchObject({ kind: 'gift', amount: 1, giftId: 'g1' });
  });

  it('ignores other notices, and copies from Shared Chat', () => {
    expect(parseSub(notice({ 'msg-id': 'raid' }))).toBeNull();
    expect(parseSub(notice({ 'msg-id': 'giftpaidupgrade' }))).toBeNull();
    expect(parseSub(notice({ 'msg-id': 'sharedchatnotice', 'source-msg-id': 'sub', 'source-room-id': '200' }))).toBeNull();
    expect(parseSub(notice({ 'msg-id': 'sub', 'source-room-id': '200' }))).toBeNull();
    expect(parseSub(notice({ 'msg-id': 'sub', 'source-room-id': '100' }))).not.toBeNull();
  });
});

describe('cleanReportedSub', () => {
  const good = { key: 'k', channelId: '1', kind: 'sub', tier: '1000', amount: 1, giftId: null, userLogin: 'a', userName: 'A', at: 1 };
  it('accepts a real report and refuses inflated or malformed ones', () => {
    expect(cleanReportedSub(good)).toEqual(good);
    expect(cleanReportedSub({ ...good, amount: 500 })).toBeNull();
    expect(cleanReportedSub({ ...good, amount: -1 })).toBeNull();
    expect(cleanReportedSub({ ...good, kind: 'manual' })).toBeNull();
    expect(cleanReportedSub({ ...good, kind: 'gift_bomb', amount: 50 })).toBeNull();
    expect(cleanReportedSub({ ...good, at: 'soon' })).toBeNull();
    expect(cleanReportedSub({ ...good, tier: 'constructor' })?.tier).toBeNull();
    expect(cleanReportedSub(null)).toBeNull();
  });
});

it('subathonStatus', () => {
  expect(subathonStatus({ started_at: null, ended_at: null })).toBe('ready');
  expect(subathonStatus({ started_at: 'x', ended_at: null })).toBe('live');
  expect(subathonStatus({ started_at: 'x', ended_at: 'y' })).toBe('ended');
});

describe('goals', () => {
  it('sorts and tidies, and refuses duplicates, blanks and bad totals', () => {
    expect(cleanGoals([{ label: 'B', total: '200' }, { label: ' A ', total: 50 }])).toEqual([
      { label: 'A', total: 50 },
      { label: 'B', total: 200 },
    ]);
    expect(cleanGoals([])).toEqual([]);
    for (const bad of [
      'x',
      [null],
      [{ label: '', total: 5 }],
      [{ label: 'A', total: 0 }],
      [{ label: 'A', total: 1.5 }],
      [{ label: 'A', total: '' }],
      [{ label: 'x'.repeat(31), total: 5 }],
      [{ label: 'A', total: 5 }, { label: 'B', total: 5 }],
      Array.from({ length: 11 }, (_, i) => ({ label: 'A', total: i + 1 })),
    ]) {
      expect(cleanGoals(bad)).toBeNull();
    }
  });

  it('fills one stretch at a time and points at the next goal', () => {
    const goals = [{ label: 'A', total: 50 }, { label: 'B', total: 200 }];
    expect(goalProgress(goals, -3)).toEqual([0, 0]);
    expect(goalProgress(goals, 25)).toEqual([50, 0]);
    expect(goalProgress(goals, 125)).toEqual([100, 50]);
    expect(goalProgress(goals, 999)).toEqual([100, 100]);
    expect(nextGoal(goals, 49)?.label).toBe('A');
    expect(nextGoal(goals, 50)?.label).toBe('B');
    expect(nextGoal(goals, 999)?.label).toBe('B');
    expect(nextGoal([], 5)).toBeNull();
  });
});
