import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('./realtime', () => ({
  broadcastStreamControlChange: vi.fn(async () => {}),
  broadcastStreamControlCommand: vi.fn(async () => {}),
}));
vi.mock('./twitch-eventsub', () => ({
  createHypeTrainSubscriptions: vi.fn(async () => 'active'),
  deleteHypeTrainSubscriptions: vi.fn(async () => true),
}));

import { broadcastStreamControlCommand } from './realtime';
import {
  handleHypeTrainEvent,
  parseHypeTrainEvent,
  rulesToFire,
  RULE_ACTOR_LOGIN,
  type HypeTrainEvent,
  type StoredRule,
} from './stream-control-rules';
import { parseRuleInput } from './stream-control-shared';

const rule = (id: string, over: Partial<StoredRule> = {}): StoredRule => ({
  id,
  trigger: 'level',
  level: 5,
  kind: 'set_visibility',
  args: { sceneId: 'live', itemId: id, visible: true },
  target_name: `Source ${id}`,
  author_role: 'mod',
  created_at: '2026-12-01T00:00:00Z',
  ...over,
});

const event = (over: Partial<HypeTrainEvent> = {}): HypeTrainEvent => ({
  trainId: 'train-1',
  broadcasterUserId: '100',
  level: 5,
  ended: false,
  ...over,
});

describe('parseHypeTrainEvent', () => {
  it('reads the train id, channel and level', () => {
    expect(
      parseHypeTrainEvent('channel.hype_train.progress', { id: 't', broadcaster_user_id: '100', level: 3, total: 9 }),
    ).toEqual({ trainId: 't', broadcasterUserId: '100', level: 3, ended: false });
    expect(parseHypeTrainEvent('channel.hype_train.end', { id: 't', broadcaster_user_id: '100', level: 7 })?.ended).toBe(true);
  });

  it('rejects an event without a train id or channel', () => {
    expect(parseHypeTrainEvent('channel.hype_train.begin', { broadcaster_user_id: '100', level: 1 })).toBeNull();
    expect(parseHypeTrainEvent('channel.hype_train.begin', { id: 't', level: 1 })).toBeNull();
    expect(parseHypeTrainEvent('channel.hype_train.begin', null)).toBeNull();
  });
});

describe('rulesToFire', () => {
  const rules = [
    rule('l10', { level: 10 }),
    rule('l5'),
    rule('l2', { level: 2 }),
    rule('end', { trigger: 'end', level: null }),
  ];

  it('fires every level rule at or below the level, lowest first', () => {
    expect(rulesToFire(rules, event({ level: 10 })).map((r) => r.id)).toEqual(['l2', 'l5', 'l10']);
    expect(rulesToFire(rules, event({ level: 4 })).map((r) => r.id)).toEqual(['l2']);
  });

  it('fires only end rules when the train ends', () => {
    expect(rulesToFire(rules, event({ level: 10, ended: true })).map((r) => r.id)).toEqual(['end']);
  });
});

describe('parseRuleInput', () => {
  const command = { kind: 'switch_scene', args: { sceneId: 's' } };

  it('accepts a level rule and an end rule', () => {
    expect(parseRuleInput({ trigger: 'level', level: 5, command })).toMatchObject({ trigger: 'level', level: 5, enabled: true, note: null });
    expect(parseRuleInput({ trigger: 'end', level: 3, command, note: 'thanks' })).toMatchObject({ trigger: 'end', level: null, note: 'thanks' });
  });

  it.each([
    ['no command', { trigger: 'level', level: 5 }],
    ['an action the relay does not have', { trigger: 'level', level: 5, command: { kind: 'remove_scene', args: { sceneId: 's' } } }],
    ['level 0', { trigger: 'level', level: 0, command }],
    ['a fractional level', { trigger: 'level', level: 2.5, command }],
    ['an unknown trigger', { trigger: 'start', command }],
    ['a long note', { trigger: 'end', command, note: 'x'.repeat(201) }],
  ])('rejects %s', (_, raw) => {
    expect(parseRuleInput(raw)).toBeNull();
  });
});

// A fake Supabase: each table answers from `db`, and writes are recorded.
type Db = {
  stream: Record<string, unknown> | null;
  state: Record<string, unknown> | null;
  rules: StoredRule[];
  /** rule ids already claimed for train-1 */
  fired: Set<string>;
  inserted: Record<string, unknown>[];
  insertError: { message: string } | null;
  released: string[];
};
let db: Db;

function fakeSb() {
  return {
    from(table: string) {
      const filters: Record<string, unknown> = {};
      const chain: Record<string, unknown> = {
        select: () => chain,
        eq: (col: string, val: unknown) => {
          filters[col] = val;
          return chain;
        },
        in: () => chain,
        maybeSingle: async () => ({ data: table === 'streams' ? db.stream : db.state, error: null }),
        then: (resolve: (v: unknown) => void) => resolve({ data: db.rules.filter((r) => r.id), error: null }),
        upsert: (rows: { rule_id: string }[]) => ({
          select: async () => {
            const won = rows.filter((r) => !db.fired.has(r.rule_id));
            won.forEach((r) => db.fired.add(r.rule_id));
            return { data: won, error: null };
          },
        }),
        insert: async (rows: Record<string, unknown>[]) => {
          if (db.insertError) return { error: db.insertError };
          db.inserted.push(...rows);
          return { error: null };
        },
        delete: () => {
          db.released.push(table);
          return chain;
        },
      };
      return chain;
    },
  } as never;
}

const online = () => ({ streamlabs_connected: true, relay_seen_at: new Date().toISOString() });

beforeEach(() => {
  vi.clearAllMocks();
  db = {
    stream: { id: 's1', stream_control_enabled: true, stream_control_rules_paused: false },
    state: online(),
    rules: [rule('l5'), rule('l10', { level: 10 }), rule('mine', { level: 3, author_role: 'streamer' })],
    fired: new Set(),
    inserted: [],
    insertError: null,
    released: [],
  };
});

describe('handleHypeTrainEvent', () => {
  it('queues each rule the level reached, in order, as the hype train', async () => {
    expect(await handleHypeTrainEvent(fakeSb(), event({ level: 6 }))).toBe('queued');
    expect(db.inserted.map((r) => (r.args as { itemId: string }).itemId)).toEqual(['mine', 'l5']);
    expect(db.inserted[0]).toMatchObject({ stream_id: 's1', actor_login: RULE_ACTOR_LOGIN, actor_account_id: 'rule:mine' });
    expect(Date.parse(db.inserted[1].created_at as string)).toBeGreaterThan(Date.parse(db.inserted[0].created_at as string));
    expect(broadcastStreamControlCommand).toHaveBeenCalledWith('s1');
  });

  it('fires each rule once per train', async () => {
    await handleHypeTrainEvent(fakeSb(), event({ level: 6 }));
    db.inserted = [];
    expect(await handleHypeTrainEvent(fakeSb(), event({ level: 6 }))).toBe('ignored');
    expect(await handleHypeTrainEvent(fakeSb(), event({ level: 10 }))).toBe('queued');
    expect(db.inserted.map((r) => r.actor_account_id)).toEqual(['rule:l10']);
  });

  it('pausing stops mod rules but not the streamer’s own', async () => {
    db.stream = { ...db.stream, stream_control_rules_paused: true };
    await handleHypeTrainEvent(fakeSb(), event({ level: 10 }));
    expect(db.inserted.map((r) => r.actor_account_id)).toEqual(['rule:mine']);
  });

  it('leaves rules unclaimed while the relay is offline, so a later level-up still fires them', async () => {
    db.state = { streamlabs_connected: true, relay_seen_at: '2026-01-01T00:00:00Z' };
    expect(await handleHypeTrainEvent(fakeSb(), event({ level: 10 }))).toBe('ignored');
    expect(db.fired.size).toBe(0);
    db.state = online();
    expect(await handleHypeTrainEvent(fakeSb(), event({ level: 10 }))).toBe('queued');
    expect(db.inserted).toHaveLength(3);
  });

  it('ignores a channel with the module off', async () => {
    db.stream = { ...db.stream, stream_control_enabled: false };
    expect(await handleHypeTrainEvent(fakeSb(), event({ level: 10 }))).toBe('ignored');
    expect(db.inserted).toHaveLength(0);
  });

  it('gives the claims back when the commands cannot be stored, so a retry fires them', async () => {
    db.insertError = { message: 'boom' };
    expect(await handleHypeTrainEvent(fakeSb(), event({ level: 6 }))).toBe('failed');
    expect(db.released).toContain('stream_control_rule_firings');
  });
});
